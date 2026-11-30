import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withTenant } from '../lib/db.js';
import { cached } from '../lib/redis.js';
import { isValidImei, onlyDigits } from '../lib/imei.js';
import { tenantOf } from '../plugins/auth.js';
import { imeiProvider, type ImeiResult } from '../providers/imei.js';
import { audit } from '../lib/audit.js';

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  app.post(
    '/check',
    {
      // preHandler: roda depois do authenticate, então o limite é por usuário (no onRequest req.user ainda não existe).
      config: { rateLimit: { hook: 'preHandler', max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `imei:${req.user?.sub ?? req.ip}` } },
      schema: { body: z.object({ imei: z.string().min(15).max(20) }) },
    },
    async (req) => {
      const tid = tenantOf(req);
      const imei = onlyDigits(req.body.imei);
      let result: ImeiResult;
      if (!isValidImei(imei)) {
        result = { status: 'INVALID', reason: 'IMEI inválido: confira os 15 dígitos (*#06#)', protocol: null, model: null, provider: 'local' };
      } else {
        // Resultado conclusivo fica 10 min em cache (evita custo e latência de consultas repetidas).
        result = await cached(`imei:${imeiProvider.name}:${imei}`, 600, () => imeiProvider.check(imei));
        if (result.status === 'UNAVAILABLE') result = await imeiProvider.check(imei);
      }
      const row = await withTenant(tid, async (tx) => {
        const r = await tx.imeiCheck.create({
          data: { tenantId: tid, imei, model: result.model, status: result.status, reason: result.reason, protocol: result.protocol, provider: result.provider, userId: req.user.sub },
        });
        if (result.status === 'BLOCKED') {
          await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'imei.blocked_detected', entity: 'imei_check', entityId: r.id, ip: req.ip, meta: { reason: result.reason } });
        }
        return r;
      });
      return { id: row.id, imei, status: row.status, reason: row.reason, protocol: row.protocol, model: row.model, checkedAt: row.createdAt };
    },
  );

  app.get(
    '/checks',
    { schema: { querystring: z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(30), status: z.enum(['REGULAR', 'BLOCKED', 'INVALID', 'UNAVAILABLE']).optional() }) } },
    async (req) => {
      const tid = tenantOf(req);
      const { page, pageSize, status } = req.query;
      return withTenant(tid, async (tx) => {
        const where = { tenantId: tid, ...(status ? { status } : {}) };
        const [items, total, byStatus] = await Promise.all([
          tx.imeiCheck.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { user: { select: { name: true } } } }),
          tx.imeiCheck.count({ where }),
          tx.imeiCheck.groupBy({ by: ['status'], where: { tenantId: tid }, _count: { _all: true } }),
        ]);
        return {
          items: items.map((k) => ({ id: k.id, imei: k.imei, model: k.model, status: k.status, reason: k.reason, protocol: k.protocol, userName: k.user.name, createdAt: k.createdAt })),
          total,
          summary: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])),
        };
      });
    },
  );
};

export default routes;
