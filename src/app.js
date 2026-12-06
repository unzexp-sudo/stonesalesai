import { config } from './config.js';
import { openDatabase } from './db/index.js';
import { seedDatabase } from './db/seed.js';
import { bootstrapAdmin } from './auth.js';
import { loadAgents } from './agents/orchestrator.js';
import { Worker } from './jobs/worker.js';
import { createHttpServer } from './http/server.js';
import { logger } from './util/logger.js';

export async function createApp({ dbPath = config.dbPath, startWorker = config.workerEnabled, bootstrap = true, seed = true } = {}) {
  const db = openDatabase(dbPath);
  if (seed) seedDatabase(db);
  if (bootstrap) bootstrapAdmin(db);
  await loadAgents();
  const worker = startWorker ? new Worker(db).start() : null;
  const server = createHttpServer({ db, worker });
  let closed = false;
  return {
    db,
    worker,
    server,
    async start(port = config.port, host = config.host) {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
      const address = server.address();
      logger.info('Stone Intelligence AI listening', { url: `http://${host}:${address.port}`, env: config.env });
      return { url: `http://${host}:${address.port}`, port: address.port };
    },
    async stop() {
      if (closed) return;
      closed = true;
      if (worker) await worker.stop();
      await new Promise((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}
