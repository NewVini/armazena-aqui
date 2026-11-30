import { buildApp } from './app.js';
import { env } from './config/env.js';
import { disconnectDb } from './lib/db.js';
import { redis } from './lib/redis.js';

const app = await buildApp();

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'encerrando');
  const timer = setTimeout(() => process.exit(1), 10_000).unref();
  try {
    await app.close();
    await disconnectDb();
    await redis.quit();
  } finally {
    clearTimeout(timer);
    process.exit(0);
  }
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: env.HOST, port: env.PORT });
