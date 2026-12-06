import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
let availability = null;

async function clamAvailable() {
  if (availability !== null) return availability;
  try { await execFileAsync('clamscan', ['--version'], { timeout: 4000 }); availability = true; } catch { availability = false; }
  return availability;
}

export async function scanBuffer(buffer, filename = 'upload') {
  if (!(await clamAvailable())) {
    return { status: 'unavailable', note: 'Malware scanner (ClamAV) is not installed on the host. The file was signature-validated and quarantined for review.', scanner: null };
  }
  const temp = path.join(os.tmpdir(), `stone-scan-${process.pid}-${crypto.randomUUID()}-${path.basename(filename).replace(/[^\w.-]/g, '_')}`);
  fs.writeFileSync(temp, buffer, { mode: 0o600 });
  try {
    const { stdout } = await execFileAsync('clamscan', ['--no-summary', '--infected', temp], { timeout: 60000 });
    return { status: 'clean', note: stdout.trim().slice(0, 500) || 'No malware detected.', scanner: 'clamav' };
  } catch (error) {
    const output = `${error.stdout || ''}\n${error.stderr || ''}`;
    if (error.code === 1 || /FOUND/i.test(output)) return { status: 'infected', note: output.slice(0, 1000), scanner: 'clamav' };
    return { status: 'unavailable', note: `Scanner failed: ${error.message}`, scanner: 'clamav' };
  } finally {
    try { fs.unlinkSync(temp); } catch { /* ignore */ }
  }
}
