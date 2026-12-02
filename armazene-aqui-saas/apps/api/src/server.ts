import { buildApp } from './app.js';
import { env } from './config/env.js';
import { disconnectDb, withSystem } from './lib/db.js';
import { DEFAULT_TEMPLATE_BODY, PREVIOUS_DEFAULT_TEMPLATE_BODIES } from './lib/default-template.js';
import { encryptLegacyContacts } from './services/tenant.service.js';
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

// Lojas que nunca editaram o modelo padrão recebem a versão nova (com cláusula para iPhone e Android).
// Contratos já gerados não mudam: o texto de cada um fica gravado e com hash.
withSystem((tx) =>
  tx.contractTemplate.updateMany({ where: { body: { in: PREVIOUS_DEFAULT_TEMPLATE_BODIES } }, data: { body: DEFAULT_TEMPLATE_BODY, version: { increment: 1 } } }),
)
  .then((r) => r.count && app.log.info({ count: r.count }, 'modelo de contrato padrão atualizado'))
  .catch((err) => app.log.warn({ err }, 'não foi possível atualizar o modelo padrão'));

withSystem((tx) => encryptLegacyContacts(tx), 60_000)
  .then((n) => n && app.log.info({ count: n }, 'telefones de contato das lojas cifrados'))
  .catch((err) => app.log.warn({ err }, 'não foi possível cifrar telefones de contato'));
