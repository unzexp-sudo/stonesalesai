import { id, now, json, jsonParse } from '../util/ids.js';
import { logger } from '../util/logger.js';
import { addAlert, activity } from '../db/index.js';

export function enqueueJob(db, type, payload = {}, { idempotencyKey = null, runAfter = null, priority = 50, maxAttempts = 3 } = {}) {
  const jobId = id('job');
  const ts = now();
  const result = db.run(
    `INSERT INTO jobs (id, type, payload_json, status, priority, run_after, attempts, max_attempts, locked_at, locked_by, last_error, idempotency_key, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', ?, ?, 0, ?, NULL, NULL, NULL, ?, ?, ?)
     ON CONFLICT(idempotency_key) DO NOTHING`,
    jobId, type, json(payload), priority, runAfter || ts, maxAttempts, idempotencyKey, ts, ts,
  );
  if (result.changes === 0 && idempotencyKey) {
    return db.get('SELECT * FROM jobs WHERE idempotency_key = ?', idempotencyKey);
  }
  return db.get('SELECT * FROM jobs WHERE id = ?', jobId);
}

export function claimNextJob(db, workerId) {
  const ts = now();
  const recoveryCutoff = new Date(Date.now() - 15 * 60_000).toISOString();
  db.run(
    `UPDATE jobs SET status = 'queued', locked_at = NULL, locked_by = NULL, updated_at = ?
     WHERE status = 'running' AND locked_at < ?`, ts, recoveryCutoff,
  );
  const job = db.get(
    `UPDATE jobs SET status = 'running', locked_at = ?, locked_by = ?, attempts = attempts + 1, updated_at = ?
     WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_after <= ? ORDER BY priority ASC, run_after ASC LIMIT 1)
     RETURNING *`,
    ts, workerId, ts, ts,
  );
  return job ? { ...job, payload: jsonParse(job.payload_json, {}) } : null;
}

export function completeJob(db, jobId) {
  db.run("UPDATE jobs SET status = 'completed', locked_at = NULL, updated_at = ? WHERE id = ?", now(), jobId);
}

export function failJob(db, job, error) {
  const attempts = Number(job.attempts) || 1;
  const max = Number(job.max_attempts) || 3;
  const message = String(error?.message || error).slice(0, 2000);
  if (attempts >= max) {
    db.run("UPDATE jobs SET status = 'dead', last_error = ?, locked_at = NULL, updated_at = ? WHERE id = ?", message, now(), job.id);
    addAlert(db, { severity: 'critical', type: 'job.dead', message: `Job ${job.type} exhausted retries: ${message}`, entityType: 'job', entityId: job.id });
    return { dead: true };
  }
  const delaySeconds = Math.min(3600, 2 ** attempts * 15);
  const runAfter = new Date(Date.now() + delaySeconds * 1000).toISOString();
  db.run("UPDATE jobs SET status = 'queued', last_error = ?, run_after = ?, locked_at = NULL, updated_at = ? WHERE id = ?", message, runAfter, now(), job.id);
  return { dead: false, retryAt: runAfter };
}

export function cancelJobsByIdempotencyPrefix(db, prefix) {
  db.run(
    `UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE status IN ('queued','running') AND idempotency_key LIKE ?`,
    now(), `${prefix}%`,
  );
}

export function listJobs(db, { status = null, limit = 100 } = {}) {
  const where = status ? 'WHERE status = ?' : '';
  return db.all(`SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT ?`, ...(status ? [status] : []), Math.min(limit, 300))
    .map((j) => ({ ...j, payload: jsonParse(j.payload_json, {}) }));
}

export function jobStats(db) {
  return db.all("SELECT status, COUNT(*) AS count FROM jobs GROUP BY status");
}

export function retryJob(db, jobId) {
  const job = db.get('SELECT * FROM jobs WHERE id = ?', jobId);
  if (!job) return null;
  if (!['failed', 'dead'].includes(job.status)) return job;
  db.run("UPDATE jobs SET status = 'queued', attempts = 0, run_after = ?, last_error = NULL, updated_at = ? WHERE id = ?", now(), now(), jobId);
  return db.get('SELECT * FROM jobs WHERE id = ?', jobId);
}

// ---- Outbox ---------------------------------------------------------------

export function claimNextOutbox(db) {
  const ts = now();
  db.run("UPDATE outbox_events SET status = 'pending' WHERE status = 'processing' AND available_at < ?", new Date(Date.now() - 10 * 60_000).toISOString());
  return db.get(
    `UPDATE outbox_events SET status = 'processing', attempts = attempts + 1
     WHERE id = (SELECT id FROM outbox_events WHERE status = 'pending' AND available_at <= ? ORDER BY created_at LIMIT 1)
     RETURNING *`, ts,
  );
}

export function completeOutbox(db, eventId) {
  db.run("UPDATE outbox_events SET status = 'processed', processed_at = ?, updated_at = ? WHERE id = ?", now(), now(), eventId);
}

export function failOutbox(db, event, error) {
  const attempts = Number(event.attempts) || 1;
  const message = String(error?.message || error).slice(0, 2000);
  if (attempts >= 5) {
    db.run("UPDATE outbox_events SET status = 'dead', error = ?, updated_at = ? WHERE id = ?", message, now(), event.id);
    addAlert(db, { severity: 'warning', type: 'outbox.dead', message: `Event ${event.type} failed permanently: ${message}`, entityType: 'outbox', entityId: event.id });
  } else {
    db.run("UPDATE outbox_events SET status = 'pending', error = ?, available_at = ?, updated_at = ? WHERE id = ?",
      message, new Date(Date.now() + Math.min(300, 10 * 2 ** attempts) * 1000).toISOString(), now(), event.id);
  }
}
