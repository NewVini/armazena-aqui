import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { PriceEntry } from '@prisma/client';
import { withTenant, type Tx } from '../lib/db.js';
import { BRANDS, CATALOG, COMMON_STORAGES, CONDITIONS, STORAGE_FACTORS, findModel, suggestPrice } from '../lib/pricing.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';

export interface TenantModel { name: string; brand: string; basePrice: number; defaultBasePrice: number | null; storages: number[]; colors: string[]; custom: boolean }

const order = new Map(CATALOG.map((m, i) => [m.name, i]));
const toModel = (r: PriceEntry): TenantModel => {
  const c = findModel(r.model);
  return {
    name: r.model,
    brand: r.brand,
    basePrice: Number(r.basePrice),
    defaultBasePrice: c?.basePrice ?? null,
    storages: (r.storages.length ? r.storages : (c?.storages ?? [])).slice().sort((a, b) => a - b),
    colors: r.colors.length ? r.colors : (c?.colors ?? []),
    custom: !c,
  };
};

/** Catálogo da loja: Apple primeiro na ordem de lançamento, depois as outras marcas em ordem alfabética. */
export async function tenantCatalog(tx: Tx, tid: string): Promise<TenantModel[]> {
  const rows = await tx.priceEntry.findMany({ where: { tenantId: tid } });
  return rows.map(toModel).sort((a, b) => {
    if (a.brand !== b.brand) return a.brand === 'Apple' ? -1 : b.brand === 'Apple' ? 1 : a.brand.localeCompare(b.brand);
    return (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999) || a.name.localeCompare(b.name);
  });
}

const name = z.string().trim().min(2, 'Informe o nome do modelo').max(80);
const brand = z.string().trim().min(2).max(30);
const storages = z.array(z.number().int().min(1).max(4096)).max(8);
const colors = z.array(z.string().trim().min(1).max(40)).max(20);
const price = z.number().min(0).max(100_000);

async function findRow(tx: Tx, tid: string, model: string) {
  return tx.priceEntry.findFirst({ where: { tenantId: tid, model: { equals: model, mode: 'insensitive' } } });
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  app.get('/models', async (req, reply) => {
    const tid = tenantOf(req);
    const models = await withTenant(tid, (tx) => tenantCatalog(tx, tid));
    // Sem cache HTTP: depois de salvar um preço, o navegador reaproveitava a resposta antiga por até 60 s.
    reply.header('cache-control', 'private, no-cache');
    return { models, brands: BRANDS, commonStorages: COMMON_STORAGES, storageFactors: STORAGE_FACTORS, conditions: CONDITIONS };
  });

  app.put(
    '/prices',
    { preHandler: requireRole('MANAGER'), schema: { body: z.object({ prices: z.array(z.object({ model: z.string().max(80), basePrice: price })).min(1).max(200) }) } },
    async (req) => {
      const tid = tenantOf(req);
      await withTenant(tid, async (tx) => {
        for (const p of req.body.prices) {
          const r = await tx.priceEntry.updateMany({ where: { tenantId: tid, model: p.model }, data: { basePrice: p.basePrice } });
          if (!r.count) throw badRequest(`Modelo não está na sua tabela: ${p.model}`);
        }
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'pricing.updated', entity: 'price_entry', ip: req.ip, meta: { count: req.body.prices.length } });
      });
      return { ok: true };
    },
  );

  /** Novo modelo na tabela da loja (qualquer marca). */
  app.post(
    '/models',
    { preHandler: requireRole('MANAGER'), schema: { body: z.object({ name, brand, storages, colors: colors.optional(), basePrice: price }) } },
    async (req) => {
      const tid = tenantOf(req);
      const b = req.body;
      return withTenant(tid, async (tx) => {
        if (await findRow(tx, tid, b.name)) throw conflict('Já existe um modelo com esse nome na sua tabela');
        const r = await tx.priceEntry.create({ data: { tenantId: tid, model: b.name, brand: b.brand, storages: [...new Set(b.storages)], colors: b.colors ?? [], basePrice: b.basePrice } });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'pricing.model_created', entity: 'price_entry', entityId: b.name, ip: req.ip, meta: { brand: b.brand } });
        return toModel(r);
      });
    },
  );

  /** Edita um modelo da tabela, inclusive o nome. Compras antigas mantêm o nome com que foram feitas. */
  app.patch(
    '/models',
    { preHandler: requireRole('MANAGER'), schema: { body: z.object({ model: z.string().max(80), name: name.optional(), brand: brand.optional(), storages: storages.optional(), colors: colors.optional(), basePrice: price.optional() }) } },
    async (req) => {
      const tid = tenantOf(req);
      const b = req.body;
      return withTenant(tid, async (tx) => {
        const cur = await tx.priceEntry.findUnique({ where: { tenantId_model: { tenantId: tid, model: b.model } } });
        if (!cur) throw notFound('Modelo não encontrado na sua tabela');
        const merged = toModel(cur);
        const data = {
          brand: b.brand ?? cur.brand,
          storages: b.storages ? [...new Set(b.storages)] : merged.storages,
          colors: b.colors ?? merged.colors,
          basePrice: b.basePrice ?? Number(cur.basePrice),
        };
        let row: PriceEntry;
        if (b.name && b.name !== cur.model) {
          const clash = await findRow(tx, tid, b.name);
          if (clash && clash.model !== cur.model) throw conflict('Já existe um modelo com esse nome na sua tabela');
          await tx.priceEntry.delete({ where: { tenantId_model: { tenantId: tid, model: cur.model } } });
          row = await tx.priceEntry.create({ data: { tenantId: tid, model: b.name, ...data } });
        } else {
          row = await tx.priceEntry.update({ where: { tenantId_model: { tenantId: tid, model: cur.model } }, data });
        }
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'pricing.model_updated', entity: 'price_entry', entityId: row.model, ip: req.ip, meta: { from: cur.model } });
        return toModel(row);
      });
    },
  );

  app.post(
    '/models/remove',
    { preHandler: requireRole('MANAGER'), schema: { body: z.object({ model: z.string().max(80) }) } },
    async (req) => {
      const tid = tenantOf(req);
      await withTenant(tid, async (tx) => {
        const r = await tx.priceEntry.deleteMany({ where: { tenantId: tid, model: req.body.model } });
        if (!r.count) throw notFound('Modelo não encontrado na sua tabela');
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'pricing.model_removed', entity: 'price_entry', entityId: req.body.model, ip: req.ip });
      });
      return { ok: true };
    },
  );

  app.post(
    '/suggest',
    { schema: { body: z.object({ model: z.string().max(80), storageGb: z.number().int(), condition: z.enum(['A', 'B', 'C', 'D']), batteryHealth: z.number().int().min(0).max(100) }) } },
    async (req) => {
      const tid = tenantOf(req);
      const row = await withTenant(tid, (tx) => findRow(tx, tid, req.body.model));
      if (!row) return { price: null };
      const m = toModel(row);
      return { price: suggestPrice(m, req.body.storageGb, req.body.condition, req.body.batteryHealth) };
    },
  );
};

export default routes;
