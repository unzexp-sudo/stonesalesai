import { now, jsonParse, json } from '../util/ids.js';
import { logger } from '../util/logger.js';
import { config } from '../config.js';
import { getSetting, getSystemState, addAlert } from '../db/index.js';
import { enqueueJob, claimNextJob, completeJob, failJob, claimNextOutbox, completeOutbox, failOutbox } from './queue.js';
import { runAgent } from '../agents/orchestrator.js';
import { extractDocument } from '../domain/knowledge.js';

const ROUTES = {
  'company.discovered': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    const auto = getSetting(db, 'research.auto_enabled', false);
    enqueueJob(db, 'agent.run', { agentKey: 'lead_scoring', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:score`, priority: 50 });
    if (auto) {
      enqueueJob(db, 'agent.run', { agentKey: 'company_verification', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:verify`, priority: 40 });
    }
    return true;
  },
  'company.verified': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    if (!getSetting(db, 'research.auto_enabled', false)) return true;
    enqueueJob(db, 'agent.run', { agentKey: 'import_intelligence', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:imports`, priority: 55 });
    enqueueJob(db, 'agent.run', { agentKey: 'decision_maker_discovery', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:dm`, priority: 55 });
    enqueueJob(db, 'agent.run', { agentKey: 'buyer_qualification', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:qualify`, priority: 60 });
    return true;
  },
  'lead.qualified': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    if (!getSetting(db, 'research.auto_enabled', false)) return true;
    enqueueJob(db, 'agent.run', { agentKey: 'sales_strategy', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:strategy`, priority: 65 });
    return true;
  },
  'document.uploaded': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    enqueueJob(db, 'document.extract', { documentId: payload.documentId }, { idempotencyKey: `evt:${event.id}:extract`, priority: 20 });
    return true;
  },
  'message.received': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    if (!payload.conversationId) return true;
    enqueueJob(db, 'agent.run', { agentKey: 'conversation_intelligence', input: { conversationId: payload.conversationId, messageId: payload.messageId } }, { idempotencyKey: `evt:${event.id}:reply`, priority: 10 });
    return true;
  },
  'contact.opted_out': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    db.run(
      "UPDATE outreach SET status = 'cancelled', last_error = 'recipient_opted_out', updated_at = ? WHERE contact_id = ? AND status IN ('draft','pending_approval','queued','scheduled')",
      now(), payload.contactId,
    );
    db.run(
      "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE status IN ('queued','running') AND idempotency_key LIKE ?",
      now(), `%${payload.contactId}%`,
    );
    return true;
  },
  'outreach.approved': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    if (!getSetting(db, 'outreach.auto_send_after_approval', false)) return true;
    const outreach = db.get('SELECT * FROM outreach WHERE id = ?', payload.outreachId);
    if (!outreach || !['queued', 'scheduled'].includes(outreach.status)) return true;
    enqueueJob(db, 'outreach.send', { outreachId: outreach.id }, { idempotencyKey: `evt:${event.id}:send`, priority: 5, maxAttempts: 1 });
    return true;
  },
  'message.sent': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    if (payload.companyId) {
      db.run("UPDATE companies SET updated_at = ? WHERE id = ? AND qualification_status = 'qualified'", now(), payload.companyId);
    }
    return true;
  },
  'company.merged': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    enqueueJob(db, 'agent.run', { agentKey: 'lead_scoring', input: { companyId: payload.targetId } }, { idempotencyKey: `evt:${event.id}:rescore`, priority: 50 });
    return true;
  },
  'import.recorded': (db, event) => {
    const payload = jsonParse(event.payload_json, {});
    enqueueJob(db, 'agent.run', { agentKey: 'lead_scoring', input: { companyId: payload.companyId } }, { idempotencyKey: `evt:${event.id}:rescore`, priority: 50 });
    return true;
  },
};

function processOutboxBatch(db, limit = 20) {
  let processed = 0;
  for (let i = 0; i < limit; i += 1) {
    const event = claimNextOutbox(db);
    if (!event) break;
    try {
      const handler = ROUTES[event.type];
      if (handler) handler(db, event);
      completeOutbox(db, event.id);
      processed += 1;
    } catch (error) {
      logger.error('Outbox processing failed', { eventId: event.id, type: event.type, error });
      failOutbox(db, event, error);
    }
  }
  return processed;
}

async function dispatchJob(db, job) {
  const payload = job.payload || {};
  switch (job.type) {
    case 'document.extract': {
      const doc = extractDocument(db, payload.documentId);
      return { documentId: doc.id, status: doc.status };
    }
    case 'agent.run': {
      if (!payload.agentKey) throw new Error('agent.run job requires agentKey');
      return runAgent(db, payload.agentKey, payload.input || {}, { trigger: `job:${job.id}` });
    }
    case 'outreach.send': {
      const { sendOutreachById } = await import('../domain/outreach.js');
      return sendOutreachById(db, payload.outreachId, { approvedBy: payload.approvedBy || null });
    }
    case 'followup.sweep': {
      if (!getSetting(db, 'followup.enabled', false)) return { skipped: 'followup_disabled' };
      return runAgent(db, 'followup_intelligence', { limit: payload.limit || 10 }, { trigger: 'scheduled' });
    }
    case 'discovery.sweep': {
      if (!getSetting(db, 'research.auto_enabled', false)) return { skipped: 'research_auto_disabled' };
      const campaigns = db.all("SELECT * FROM campaigns WHERE status = 'active' LIMIT 20");
      const results = [];
      for (const campaign of campaigns) {
        const countries = jsonParse(campaign.countries_json, []);
        for (const countryCode of countries.slice(0, 5)) {
          try {
            results.push(await runAgent(db, 'company_discovery', { countryCode, campaignId: campaign.id, limit: 10 }, { trigger: 'scheduled' }));
          } catch (error) {
            results.push({ countryCode, error: error.message });
          }
        }
      }
      return { campaigns: campaigns.length, results };
    }
    case 'imap.poll': {
      const { pollImapMailbox } = await import('../integrations/channels/imap.js');
      return pollImapMailbox(db);
    }
    case 'maintenance.cleanup': {
      const retentionDays = Number(getSetting(db, 'privacy.retention_days', 730));
      const cutoff = new Date(Date.now() - retentionDays * 86400_000).toISOString();
      db.run('DELETE FROM sessions WHERE expires_at < ?', cutoff);
      db.run('DELETE FROM ai_calls WHERE created_at < ?', cutoff);
      db.run('DELETE FROM webhook_events WHERE received_at < ? AND status IN (\'processed\',\'ignored\')', cutoff);
      db.run('DELETE FROM jobs WHERE created_at < ? AND status IN (\'completed\',\'cancelled\')', cutoff);
      db.run('DELETE FROM outbox_events WHERE created_at < ? AND status = \'processed\'', cutoff);
      db.run('DELETE FROM suppressions WHERE active = 1 AND expires_at IS NOT NULL AND expires_at < ?', now());
      return { cutoff };
    }
    case 'learning.refresh': {
      const { refreshLearning } = await import('../domain/learning.js');
      return refreshLearning(db);
    }
    case 'backup.run': {
      const { createBackup } = await import('../domain/backup.js');
      return createBackup(db, { reason: 'scheduled' });
    }
    default:
      throw new Error(`Unknown job type: ${job.type}`);
  }
}

export class Worker {
  constructor(db, { intervalMs = config.workerIntervalMs } = {}) {
    this.db = db;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.running = false;
    this.workerId = `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    this.stopped = false;
  }

  start() {
    if (this.timer) return this;
    const tick = async () => {
      if (this.running || this.stopped) return;
      this.running = true;
      try {
        processOutboxBatch(this.db);
        for (let i = 0; i < 3; i += 1) {
          const job = claimNextJob(this.db, this.workerId);
          if (!job) break;
          try {
            const result = await dispatchJob(this.db, job);
            completeJob(this.db, job.id);
            logger.info('Job completed', { jobId: job.id, type: job.type });
            void result;
          } catch (error) {
            logger.error('Job failed', { jobId: job.id, type: job.type, error });
            failJob(this.db, job, error);
          }
        }
        this.scheduleRecurring();
      } catch (error) {
        logger.error('Worker tick failed', { error });
      } finally {
        this.running = false;
      }
    };
    this.timer = setInterval(tick, this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    setTimeout(tick, 100).unref?.();
    return this;
  }

  scheduleRecurring() {
    const nowMs = Date.now();
    const ensure = (type, everyMs, payload = {}) => {
      const existing = this.db.get(
        "SELECT id, created_at, status FROM jobs WHERE type = ? ORDER BY created_at DESC LIMIT 1", type,
      );
      if (existing && nowMs - new Date(existing.created_at).getTime() < everyMs) return;
      enqueueJob(this.db, type, payload, { priority: 90, maxAttempts: 1 });
    };
    ensure('followup.sweep', 30 * 60_000, { limit: 10 });
    ensure('discovery.sweep', 6 * 3600_000);
    ensure('maintenance.cleanup', 24 * 3600_000);
    ensure('learning.refresh', 24 * 3600_000);
    if (getSetting(this.db, 'backup.enabled', true)) ensure('backup.run', 24 * 3600_000);
    const imap = this.db.get("SELECT * FROM integrations WHERE key = 'imap' AND enabled = 1 AND status IN ('tested','operational')");
    if (imap) ensure('imap.poll', 5 * 60_000);
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    while (this.running) await new Promise((r) => setTimeout(r, 50));
  }
}

export { processOutboxBatch, dispatchJob };
