import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withTenant } from '../lib/db.js';
import { CATALOG, CONDITIONS, STORAGE_FACTORS, findModel, suggestPrice } from '../lib/pricing.js';
import { badRequest } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  /** Catálogo com o valor base da loja (ou o padrão). */
  app.get('/models', async (req, reply) => {
    const tid = tenantOf(req);
    const prices = await withTenant(tid, (tx) => tx.priceEntry.findMany({ where: { tenantId: tid } }));
    const map = new Map(prices.map((p) => [p.model, Number(p.basePrice)]));
    // Sem cache HTTP: depois de salvar um preço, o navegador reaproveitava a resposta antiga por até 60 s.
    reply.header('cache-control', 'private, no-cache');
    return {
      models: CATALOG.map((m) => ({ ...m, basePrice: map.get(m.name) ?? m.basePrice, defaultBasePrice: m.basePrice })),
      storageFactors: STORAGE_FACTORS,
      conditions: CONDITIONS,
    };
  });

  app.put(
    '/prices',
    {
      preHandler: requireRole('MANAGER'),
      schema: { body: z.object({ prices: z.array(z.object({ model: z.string().max(60), basePrice: z.number().min(0).max(100_000) })).min(1).max(100) }) },
    },
    async (req) => {
      const tid = tenantOf(req);
      for (const p of req.body.prices) if (!findModel(p.model)) throw badRequest(`Modelo desconhecido: ${p.model}`);
      await withTenant(tid, async (tx) => {
        for (const p of req.body.prices) {
          await tx.priceEntry.upsert({
            where: { tenantId_model: { tenantId: tid, model: p.model } },
            create: { tenantId: tid, model: p.model, basePrice: p.basePrice },
            update: { basePrice: p.basePrice },
          });
        }
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'pricing.updated', entity: 'price_entry', ip: req.ip, meta: { count: req.body.prices.length } });
      });
      return { ok: true };
    },
  );

  app.post(
    '/suggest',
    { schema: { body: z.object({ model: z.string(), storageGb: z.number().int(), condition: z.enum(['A', 'B', 'C', 'D']), batteryHealth: z.number().int().min(0).max(100) }) } },
    async (req) => {
      const tid = tenantOf(req);
      const m = findModel(req.body.model);
      if (!m) throw badRequest('Modelo desconhecido');
      const entry = await withTenant(tid, (tx) => tx.priceEntry.findUnique({ where: { tenantId_model: { tenantId: tid, model: m.name } } }));
      return { price: suggestPrice(m, req.body.storageGb, req.body.condition, req.body.batteryHealth, entry ? Number(entry.basePrice) : undefined) };
    },
  );
};

export default routes;
