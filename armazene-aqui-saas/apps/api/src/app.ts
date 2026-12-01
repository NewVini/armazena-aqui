import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { hasZodFastifySchemaValidationErrors, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { env, isProd } from './config/env.js';
import { AppError } from './lib/errors.js';
import { redis } from './lib/redis.js';
import { prisma } from './lib/db.js';
import { bump, isBlocked } from './lib/security.js';
import { scrubUrl } from './lib/scrub.js';
import authPlugin from './plugins/auth.js';
import authRoutes from './modules/auth.routes.js';
import imeiRoutes from './modules/imei.routes.js';
import catalogRoutes from './modules/catalog.routes.js';
import sellerRoutes from './modules/sellers.routes.js';
import purchaseRoutes from './modules/purchases.routes.js';
import contractRoutes from './modules/contracts.routes.js';
import templateRoutes from './modules/templates.routes.js';
import publicSignRoutes from './modules/public-sign.routes.js';
import publicSiteRoutes from './modules/public-site.routes.js';
import { billingRoutes, billingWebhook } from './modules/billing.routes.js';
import reportRoutes from './modules/reports.routes.js';
import brandingRoutes from './modules/branding.routes.js';
import userRoutes from './modules/users.routes.js';
import adminRoutes from './modules/admin.routes.js';



export async function buildApp() {
  const app = Fastify({
    // Número = quantos saltos de proxy são confiáveis (o tipo da overload não aceita número, então vira função).
    trustProxy: typeof env.TRUST_PROXY === 'number' ? ((hops: number) => (_addr: string, i: number) => i < hops)(env.TRUST_PROXY) : env.TRUST_PROXY,
    bodyLimit: 1_048_576,
    genReqId: () => randomUUID(),
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.cpf'],
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: scrubUrl(req.url), ip: req.ip }),
      },
      transport: isProd ? undefined : { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
  });
  await app.register(cors, {
    origin: env.CORS_ORIGINS.split(',').map((s) => s.trim()),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'x-requested-with'],
    maxAge: 600,
  });
  await app.register(cookie);
  await app.register(compress, { global: true, threshold: 1024, encodings: ['br', 'gzip'] });
  // IP bloqueado (manual no painel de segurança ou automático por força bruta) não passa daqui.
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/api/health') return;
    if (await isBlocked(req.ip)) {
      await bump('blocked_hit', req.ip);
      return reply.status(403).send({ code: 'IP_BLOCKED', message: 'Acesso bloqueado por segurança. Fale com o suporte.' });
    }
  });

  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    redis,
    nameSpace: 'aq-rl:',
    skipOnError: true,
    keyGenerator: (req) => req.ip,
    onExceeded: (req) => void bump('rate_limited', req.ip),
  });
  await app.register(multipart, { limits: { fileSize: 6 * 1024 * 1024, files: 1, fields: 6, fieldSize: 2048 } });
  await app.register(authPlugin);

  app.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.status(400).send({ code: 'VALIDATION', message: 'Dados inválidos', details: err.validation });
    }
    if (err instanceof ZodError) return reply.status(400).send({ code: 'VALIDATION', message: 'Dados inválidos', details: err.flatten() });
    if (err instanceof AppError) return reply.status(err.statusCode).send({ code: err.code, message: err.message, details: err.details });
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') return reply.status(409).send({ code: 'CONFLICT', message: 'Registro duplicado' });
      if (err.code === 'P2025') return reply.status(404).send({ code: 'NOT_FOUND', message: 'Registro não encontrado' });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429) return reply.status(429).send({ code: 'RATE_LIMIT', message: 'Muitas tentativas. Aguarde um pouco.' });
    if (status === 413) return reply.status(413).send({ code: 'TOO_LARGE', message: 'Arquivo grande demais' });
    // Mensagens genéricas: as do framework revelam a tecnologia e detalhes internos.
    if (status === 415) return reply.status(415).send({ code: 'UNSUPPORTED', message: 'Formato de envio não suportado' });
    if (status && status < 500) return reply.status(status).send({ code: 'BAD_REQUEST', message: 'Requisição inválida' });
    req.log.error({ err }, 'erro não tratado');
    return reply.status(500).send({ code: 'INTERNAL', message: 'Erro interno. Tente novamente.', requestId: req.id });
  });

  // Rota inexistente: resposta neutra (a padrão repetia o método e o caminho e identificava o framework).
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ code: 'NOT_FOUND', message: 'Não encontrado' }));

  app.get('/api/health', { config: { rateLimit: false } }, async () => {
    await prisma.$queryRaw`SELECT 1`;
    await redis.ping();
    return { ok: true };
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(publicSignRoutes, { prefix: '/public' });
      await api.register(publicSiteRoutes, { prefix: '/public' });
      await api.register(billingWebhook, { prefix: '/public' });
      await api.register(billingRoutes, { prefix: '/billing' });
      await api.register(imeiRoutes, { prefix: '/imei' });
      await api.register(catalogRoutes, { prefix: '/catalog' });
      await api.register(sellerRoutes, { prefix: '/sellers' });
      await api.register(purchaseRoutes, { prefix: '/purchases' });
      await api.register(contractRoutes, { prefix: '/contracts' });
      await api.register(templateRoutes, { prefix: '/templates' });
      await api.register(reportRoutes, { prefix: '/reports' });
      await api.register(brandingRoutes, { prefix: '/branding' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(adminRoutes, { prefix: '/admin' });
    },
    { prefix: '/api' },
  );

  return app;
}
