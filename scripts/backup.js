import { openDatabase } from '../src/db/index.js';
import { createBackup, verifyBackup } from '../src/domain/backup.js';
import { config } from '../src/config.js';

const db = openDatabase();
try {
  const result = await createBackup(db, { reason: 'cli' });
  const verification = verifyBackup(result.path);
  console.log(JSON.stringify({ result, verification }, null, 2));
  if (!verification.ok) process.exitCode = 1;
} finally {
  db.close();
}
