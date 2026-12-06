import { id, now, json } from '../util/ids.js';
import { errors, str, optionalStr } from '../util/validate.js';

export function createTask(db, input) {
  const taskId = id('tsk');
  const ts = now();
  db.insert('tasks', {
    id: taskId, type: String(input.type || 'general').slice(0, 50),
    title: str(input.title, { name: 'Task title', max: 300 }),
    detail: optionalStr(input.detail, { max: 5000 }),
    company_id: input.companyId || null, contact_id: input.contactId || null, opportunity_id: input.opportunityId || null,
    assigned_to: input.assignedTo || null, status: 'open', priority: Math.min(100, Math.max(0, Number(input.priority) || 50)),
    due_at: input.dueAt || null, payload_json: json(input.payload || {}), created_at: ts, updated_at: ts, completed_at: null,
  });
  return db.get('SELECT * FROM tasks WHERE id = ?', taskId);
}

export function listTasks(db, query = {}) {
  const where = ["t.status IN ('open','in_progress')"];
  const params = [];
  if (query.companyId) { where.push('t.company_id = ?'); params.push(query.companyId); }
  if (query.assignedTo) { where.push('t.assigned_to = ?'); params.push(query.assignedTo); }
  if (query.status) { where.length = 0; where.push('t.status = ?'); params.push(query.status); }
  return db.all(
    `SELECT t.*, c.name AS company_name, ct.name AS contact_name FROM tasks t
     LEFT JOIN companies c ON c.id = t.company_id LEFT JOIN contacts ct ON ct.id = t.contact_id
     WHERE ${where.join(' AND ')} ORDER BY t.priority DESC, COALESCE(t.due_at, t.created_at) LIMIT 300`, ...params,
  );
}

export function updateTask(db, taskId, patch, actor = null) {
  const task = db.get('SELECT * FROM tasks WHERE id = ?', taskId);
  if (!task) throw errors.notFound('Task not found');
  const data = {};
  if (patch.status !== undefined) {
    if (!['open', 'in_progress', 'completed', 'cancelled'].includes(patch.status)) throw errors.badRequest('Invalid task status');
    data.status = patch.status;
    if (patch.status === 'completed') data.completed_at = now();
  }
  if (patch.assignedTo !== undefined) data.assigned_to = patch.assignedTo || null;
  if (patch.priority !== undefined) data.priority = Math.min(100, Math.max(0, Number(patch.priority)));
  if (patch.dueAt !== undefined) data.due_at = patch.dueAt || null;
  if (patch.title !== undefined) data.title = str(patch.title, { name: 'Task title', max: 300 });
  if (!Object.keys(data).length) return task;
  data.updated_at = now();
  db.update('tasks', taskId, data);
  return db.get('SELECT * FROM tasks WHERE id = ?', taskId);
}
