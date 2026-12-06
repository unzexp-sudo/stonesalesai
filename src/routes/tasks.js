import { listTasks, updateTask } from '../domain/tasks.js';
import { ok, body, requirePerm, actor } from './helpers.js';

export function register(router, { db }) {
  router.get('/api/tasks', async (ctx) => {
    requirePerm(ctx, 'conversation.read');
    return ok(ctx, { tasks: listTasks(db, ctx.query) });
  });

  router.patch('/api/tasks/:id', async (ctx) => {
    requirePerm(ctx, 'conversation.write');
    const task = updateTask(db, ctx.params.id, body(ctx), actor(ctx));
    return ok(ctx, { task });
  });
}
