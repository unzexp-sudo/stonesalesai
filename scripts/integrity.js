import { openDatabase } from '../src/db/index.js';

const db = openDatabase();
try {
  const integrity = db.all('PRAGMA integrity_check');
  const foreignKeys = db.all('PRAGMA foreign_key_check');
  const counts = {
    companies: db.get('SELECT COUNT(*) AS c FROM companies').c,
    contacts: db.get('SELECT COUNT(*) AS c FROM contacts').c,
    conversations: db.get('SELECT COUNT(*) AS c FROM conversations').c,
    opportunities: db.get('SELECT COUNT(*) AS c FROM opportunities').c,
  };
  console.log(JSON.stringify({ integrity, foreignKeyViolations: foreignKeys.length, counts }, null, 2));
  if (foreignKeys.length || integrity.some((r) => Object.values(r)[0] !== 'ok')) process.exitCode = 1;
} finally {
  db.close();
}
