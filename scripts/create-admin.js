import { openDatabase } from '../src/db/index.js';
import { createUser } from '../src/auth.js';

const [email, password, name = 'Administrator', role = 'admin'] = process.argv.slice(2);
if (!email || !password) {
  console.error('Usage: node scripts/create-admin.js <email> <password> [name] [role]');
  process.exit(1);
}
if (password.length < 12) { console.error('Password must be at least 12 characters'); process.exit(1); }
const db = openDatabase();
try {
  const user = createUser(db, { email, password, name, role, mustChangePassword: false });
  console.log(JSON.stringify({ id: user.id, email: user.email, role: user.role }, null, 2));
} finally { db.close(); }
