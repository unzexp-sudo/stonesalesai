import { execFileSync } from 'node:child_process';
import { getIntegrationRuntime, setIntegrationStatus, markOperational } from './registry.js';
import { testSearch } from './search.js';
import { testAi } from '../ai/gateway.js';
import { verifySmtp } from './channels/smtp.js';
import { verifyImap } from './channels/imap.js';
import { verifyWhatsApp, verifyInstagram } from './channels/meta.js';
import { audit } from '../db/index.js';
import { now } from '../util/ids.js';

export async function testIntegration(db, key, actor = null) {
  const runtime = getIntegrationRuntime(db, key);
  if (!runtime) return { ok: false, status: 'not_found', message: 'Integration not found' };
  if (!runtime.enabled && key !== 'linkedin') {
    return { ok: false, status: runtime.status, message: 'Integration is not enabled. Save credentials and enable it first.' };
  }
  let result;
  try {
    if (key === 'search') result = await testSearch(db);
    else if (key === 'ai_gateway') result = await testAi(db);
    else if (key === 'smtp') result = await verifySmtp(runtime.config, runtime.credentials);
    else if (key === 'imap') result = await verifyImap(runtime);
    else if (key === 'whatsapp') result = await verifyWhatsApp(runtime);
    else if (key === 'instagram') result = await verifyInstagram(runtime);
    else if (key === 'linkedin') result = { ok: true, mode: 'human_assisted', note: 'No automated messaging. Workflow is available.' };
    else if (key === 'trade_data') {
      return { ok: false, status: 'awaiting_subscription', message: 'No licensed trade-data provider is connected. Upload licensed CSV data or configure a provider; the platform cannot self-provision this subscription.' };
    } else if (key === 'malware_scan') {
      try {
        execFileSync('clamscan', ['--version'], { timeout: 5000, stdio: 'ignore' });
        result = { ok: true, scanner: 'clamav' };
      } catch {
        return { ok: false, status: 'awaiting_credentials', message: 'ClamAV is not installed on the host. Uploads are validated and remain quarantined for review when scanning is unavailable.' };
      }
    } else result = { ok: false, message: 'No test is implemented for this integration' };
    const ts = now();
    if (result.ok) {
      const status = key === 'linkedin' ? 'connected' : 'tested';
      db.run('UPDATE integrations SET status = ?, last_test_ok = 1, last_tested_at = ?, last_error = NULL, updated_at = ? WHERE key = ?', status, ts, ts, key);
      if (key === 'linkedin') markOperational(db, key);
    } else {
      setIntegrationStatus(db, key, 'error', { error: result.message || 'Integration test failed', testOk: false });
    }
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'integration.test', entityType: 'integration', entityId: key, after: { ...result, testedAt: ts } });
    return { ...result, testedAt: ts };
  } catch (error) {
    setIntegrationStatus(db, key, 'error', { error: error.message, testOk: false });
    audit(db, { actorType: 'user', actorId: actor?.id, actorName: actor?.name, action: 'integration.test_failed', entityType: 'integration', entityId: key, after: { error: error.message } });
    return { ok: false, status: 'error', message: error.message };
  }
}
