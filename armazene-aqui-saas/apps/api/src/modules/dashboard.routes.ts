/**
 * Painel da plataforma (só PLATFORM_ADMIN com 2FA; herda os hooks de admin.routes).
 * Só números agregados e nome/cidade das lojas: nenhum dado pessoal de vendedor passa por aqui.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { withSystem } from '../lib/db.js';
import { cached } from '../lib/redis.js';
import { getIntegrations } from '../lib/platform.js';
import { env } from '../config/env.js';

/** Situação comercial da loja. "cortesia" = ativada pelo admin, sem assinatura paga. */
export type Situation = 'pagante' | 'teste' | 'atraso' | 'suspensa' | 'cortesia';
export function situationOf(t: { status: string; subscriptionStatus: string | null }): Situation {
  if (t.status === 'SUSPENDED') return 'suspensa';
  if (t.status === 'PAST_DUE') return 'atraso';
  if (t.subscriptionStatus === 'authorized') return 'pagante';
  return t.status === 'TRIAL' ? 'teste' : 'cortesia';
}

const BR = 3 * 3_600_000;
const DAY = 86_400_000;
/**
 * Janela do período no horário de Brasília. A comparação usa o mesmo tanto de tempo decorrido
 * (hoje até agora × ontem até esta hora), para um dia pela metade não parecer queda.
 */
export function windowOf(days: number, now = Date.now()) {
  const midnight = Math.floor((now - BR) / DAY) * DAY + BR;
  const start = midnight - (days - 1) * DAY;
  const hourly = days === 1;
  const keys = hourly ? Array.from({ length: Math.floor((now - midnight) / 3_600_000) + 1 }, (_, i) => `${new Date(midnight - BR).toISOString().slice(0, 10)} ${String(i).padStart(2, '0')}`) : Array.from({ length: days }, (_, i) => new Date(start - BR + i * DAY).toISOString().slice(0, 10));
  return { start: new Date(start), end: new Date(now), prevStart: new Date(start - days * DAY), prevEnd: new Date(now - days * DAY), hourly, keys };
}
/** Variação em %, ou nulo quando não há base para comparar. */
export const change = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

const FEED: Record<string, string> = {
  'tenant.signup': 'Nova loja pelo site',
  'tenant.created': 'Loja criada pelo admin',
  'billing.checkout_started': 'Abriu o pagamento',
  'billing.subscription_updated': 'Assinatura atualizada',
  'contract.signed': 'Contrato assinado',
  'imei.blocked_detected': 'IMEI bloqueado detectado',
};
const DEMO_SLUG = 'demo-aldeota';

async function load(days: number, demo: boolean) {
  const { mercadoPago, ...rest } = await getIntegrations();
  const w = windowOf(days);
  const fmt = w.hourly ? 'YYYY-MM-DD HH24' : 'YYYY-MM-DD';
  const bucket = (col: string) => Prisma.raw(`to_char(${col} - interval '3 hours', '${fmt}')`);
  return withSystem(async (tx) => {
    const skip = demo ? Prisma.empty : Prisma.sql`AND t.slug <> ${DEMO_SLUG}`;
    const tenants = await tx.tenant.findMany({ where: demo ? {} : { slug: { not: DEMO_SLUG } }, select: { id: true, name: true, city: true, status: true, trialEndsAt: true, subscriptionStatus: true, createdAt: true } });
    const ids = tenants.map((t) => t.id);
    const tenantId = { in: ids };
    type Row = { k: string; n: number; v: number };
    type Tot = { n: number; v: number };
    const one = (r: Tot[]) => r[0] ?? { n: 0, v: 0 };
    const purchasesIn = (a: Date, b: Date) => tx.$queryRaw<Tot[]>`SELECT count(*)::int n, coalesce(sum(p.price),0)::float v FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${a} AND p."createdAt" < ${b} ${skip}`;
    const contractsIn = (a: Date, b: Date) => tx.$queryRaw<Tot[]>`SELECT count(*)::int n, 0::float v FROM contracts c JOIN tenants t ON t.id = c.tenant_id WHERE c.status = 'SIGNED' AND c."signedAt" >= ${a} AND c."signedAt" < ${b} ${skip}`;
    const paidIn = (a: Date, b: Date) => tx.$queryRaw<Tot[]>`SELECT count(*)::int n, coalesce(sum(s.amount),0)::float v FROM subscription_payments s JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'approved' AND s."paidAt" >= ${a} AND s."paidAt" < ${b} ${skip}`;

    const [pCur, pPrev, cCur, cPrev, rCur, rPrev, pSer, cSer, rSer] = await Promise.all([
      purchasesIn(w.start, w.end).then(one), purchasesIn(w.prevStart, w.prevEnd).then(one),
      contractsIn(w.start, w.end).then(one), contractsIn(w.prevStart, w.prevEnd).then(one),
      paidIn(w.start, w.end).then(one), paidIn(w.prevStart, w.prevEnd).then(one),
      tx.$queryRaw<Row[]>`SELECT ${bucket('p."createdAt"')} k, count(*)::int n, sum(p.price)::float v FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${w.start} ${skip} GROUP BY 1`,
      tx.$queryRaw<Row[]>`SELECT ${bucket('c."signedAt"')} k, count(*)::int n, 0::float v FROM contracts c JOIN tenants t ON t.id = c.tenant_id WHERE c.status = 'SIGNED' AND c."signedAt" >= ${w.start} ${skip} GROUP BY 1`,
      tx.$queryRaw<Row[]>`SELECT ${bucket('s."paidAt"')} k, count(*)::int n, sum(s.amount)::float v FROM subscription_payments s JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'approved' AND s."paidAt" >= ${w.start} ${skip} GROUP BY 1`,
    ]);
    const [models, hours, pays, stock, activeIds, checkoutIds, topStores, users, users2fa, pending, created, imei, imeiBad, canceled, lastPay, feed, trialUse] = await Promise.all([
      tx.$queryRaw<Array<{ name: string; n: number }>>`SELECT p.model name, count(*)::int n FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${w.start} ${skip} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 6`,
      tx.$queryRaw<Array<{ h: number; n: number }>>`SELECT extract(hour FROM p."createdAt" - interval '3 hours')::int h, count(*)::int n FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${w.start} ${skip} GROUP BY 1`,
      tx.$queryRaw<Array<{ m: string; v: number }>>`SELECT coalesce(x->>'method', p."paymentMethod"::text) m, sum(coalesce((x->>'amount')::numeric, p.price))::float v FROM purchases p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.payments) = 'array' AND jsonb_array_length(p.payments) > 0 THEN p.payments END) x ON true WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${w.start} ${skip} GROUP BY 1 ORDER BY 2 DESC`,
      tx.purchase.aggregate({ where: { tenantId, status: 'IN_STOCK' }, _count: { _all: true }, _sum: { price: true } }),
      tx.purchase.findMany({ where: { tenantId, status: { not: 'CANCELED' } }, distinct: ['tenantId'], select: { tenantId: true } }),
      tx.auditLog.findMany({ where: { tenantId, action: 'billing.checkout_started' }, distinct: ['tenantId'], select: { tenantId: true } }),
      tx.$queryRaw<Array<{ id: string; n: number; v: number }>>`SELECT p.tenant_id::text id, count(*)::int n, sum(p.price)::float v FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${w.start} ${skip} GROUP BY 1 ORDER BY 3 DESC LIMIT 5`,
      tx.user.count({ where: { active: true, tenantId } }),
      tx.user.count({ where: { active: true, tenantId, totpEnabledAt: { not: null } } }),
      tx.contract.count({ where: { tenantId, status: 'PENDING' } }),
      tx.contract.count({ where: { tenantId, createdAt: { gte: w.start }, status: { not: 'CANCELED' } } }),
      tx.imeiCheck.count({ where: { tenantId, createdAt: { gte: w.start } } }),
      tx.auditLog.count({ where: { tenantId, action: 'imei.blocked_detected', createdAt: { gte: w.start } } }),
      tx.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT a.tenant_id)::int n FROM audit_logs a JOIN tenants t ON t.id = a.tenant_id WHERE a.action = 'billing.subscription_updated' AND a.meta->>'subscription' = 'cancelled' AND a."createdAt" >= ${w.start} ${skip}`,
      tx.subscriptionPayment.findMany({ where: { tenantId, status: 'approved' }, orderBy: { paidAt: 'desc' }, distinct: ['tenantId'], select: { tenantId: true, amount: true } }),
      tx.auditLog.findMany({ where: { action: { in: Object.keys(FEED) }, tenantId }, orderBy: { id: 'desc' }, take: 14, select: { id: true, action: true, tenantId: true, createdAt: true } }),
      tx.purchase.groupBy({ by: ['tenantId'], where: { tenantId, status: { not: 'CANCELED' } }, _count: { _all: true } }),
    ]);

    const now = Date.now();
    const at = (rows: Row[], f: 'n' | 'v') => w.keys.map((k) => rows.find((r) => r.k === k)?.[f] ?? 0);
    const nm = new Map(tenants.map((t) => [t.id, t]));
    const use = new Map(trialUse.map((u) => [u.tenantId, u._count._all]));
    const pm = new Map(lastPay.map((p) => [p.tenantId, Number(p.amount)]));
    const sit = tenants.map((t) => situationOf(t));
    const paying = tenants.filter((_, i) => sit[i] === 'pagante');
    const trials = tenants.filter((_, i) => sit[i] === 'teste');
    const inWin = (a: Date, b: Date) => tenants.filter((t) => t.createdAt >= a && t.createdAt < b).length;
    const key = (d: Date) => new Date(d.getTime() - BR).toISOString().slice(0, w.hourly ? 13 : 10).replace('T', ' ');
    const active = new Set(activeIds.map((x) => x.tenantId));
    const checkout = new Set([...checkoutIds.map((x) => x.tenantId!), ...paying.map((t) => t.id)]);
    const daysLeft = (d: Date) => Math.ceil((d.getTime() - now) / DAY);
    const ticket = (t: Tot) => (t.n ? t.v / t.n : 0);
    const stores = inWin(w.start, w.end);
    return {
      keys: w.keys,
      hourly: w.hourly,
      status: { mercadoPago: mercadoPago.enabled, imei: (rest as { imei?: { mode?: string } }).imei?.mode ?? env.IMEI_PROVIDER, face: env.FACE_PROVIDER },
      kpis: {
        received: rCur.v, receivedD: change(rCur.v, rPrev.v),
        stores, storesD: change(stores, inWin(w.prevStart, w.prevEnd)),
        volume: pCur.v, volumeD: change(pCur.v, pPrev.v),
        ticket: ticket(pCur), ticketD: change(ticket(pCur), ticket(pPrev)),
        purchases: pCur.n, purchasesD: change(pCur.n, pPrev.n),
        contracts: cCur.n, contractsD: change(cCur.n, cPrev.n),
        contractsCreated: created, pending,
        // Preço realmente cobrado: o da última cobrança aprovada da loja ou, sem cobrança ainda, o das integrações.
        mrr: paying.reduce((a, t) => a + (pm.get(t.id) ?? mercadoPago.price), 0),
        potential: trials.length * mercadoPago.price,
        totalStores: tenants.length, active: tenants.filter((t) => active.has(t.id)).length,
        paying: paying.length, trials: trials.length,
        trialsEnding: trials.filter((t) => t.trialEndsAt && daysLeft(t.trialEndsAt) >= 0 && daysLeft(t.trialEndsAt) <= 7).length,
        users, users2fa, imei, imeiBad, canceled: canceled[0]?.n ?? 0,
      },
      series: {
        received: at(rSer, 'v'), volume: at(pSer, 'v'), purchases: at(pSer, 'n'), contracts: at(cSer, 'n'),
        stores: w.keys.map((k) => tenants.filter((t) => key(t.createdAt) === k).length),
        ticket: w.keys.map((k) => { const r = pSer.find((x) => x.k === k); return r && r.n ? r.v / r.n : 0; }),
      },
      funnel: [
        { label: 'Cadastraram', n: tenants.length },
        { label: 'Fizeram a 1ª compra', n: tenants.filter((t) => active.has(t.id)).length },
        { label: 'Abriram o pagamento', n: tenants.filter((t) => checkout.has(t.id)).length },
        { label: 'Assinam', n: paying.length },
      ],
      models,
      hours: Array.from({ length: 24 }, (_, h) => hours.find((x) => x.h === h)?.n ?? 0),
      situations: (['pagante', 'teste', 'atraso', 'suspensa', 'cortesia'] as Situation[]).map((s) => ({ id: s, count: sit.filter((x) => x === s).length })),
      payments: pays.map((p) => ({ method: p.m, value: p.v })),
      stock: { units: stock._count._all, value: Number(stock._sum.price ?? 0) },
      topStores: topStores.map((s) => ({ id: s.id, name: nm.get(s.id)?.name ?? '—', purchases: s.n, value: s.v })),
      trials: trials
        .filter((t) => t.trialEndsAt)
        .sort((a, b) => a.trialEndsAt!.getTime() - b.trialEndsAt!.getTime())
        .slice(0, 7)
        .map((t) => ({ id: t.id, name: t.name, daysLeft: daysLeft(t.trialEndsAt!), total: Math.max(1, Math.round((t.trialEndsAt!.getTime() - t.createdAt.getTime()) / DAY)), purchases: use.get(t.id) ?? 0 })),
      feed: feed.map((f) => ({ id: f.id.toString(), at: f.createdAt.toISOString(), kind: f.action, label: FEED[f.action]!, store: nm.get(f.tenantId ?? '')?.name ?? '—' })),
      generatedAt: new Date().toISOString(),
    };
  }, 20_000);
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.get('/', { schema: { querystring: z.object({ days: z.coerce.number().int().refine((n) => [1, 7, 30].includes(n)).default(7), demo: z.enum(['0', '1']).default('0') }) } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { days, demo } = req.query;
    return cached(`dash2:${days}:${demo}`, 15, () => load(days, demo === '1'));
  });
};
export default routes;
