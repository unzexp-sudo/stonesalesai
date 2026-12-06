import { createApp } from './src/app.js';
import { config } from './src/config.js';
import { logger } from './src/util/logger.js';

let app;
let url;
try {
  app = await createApp();
  ({ url } = await app.start());
} catch (error) {
  logger.error('Startup failed', { error: error?.message || error });
  console.error(`\nFATAL: ${error?.message || error}\n`);
  process.exit(1);
}
console.log(`\nStone Intelligence AI is running at ${url}\n`);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down', { signal });
  const timer = setTimeout(() => process.exit(1), 15000);
  timer.unref();
  try {
    await app.stop();
    process.exit(0);
  } catch (error) {
    logger.error('Shutdown failed', { error });
    process.exit(1);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => { logger.error('Uncaught exception', { error }); shutdown('uncaughtException'); });
process.on('unhandledRejection', (error) => { logger.error('Unhandled rejection', { error }); });
