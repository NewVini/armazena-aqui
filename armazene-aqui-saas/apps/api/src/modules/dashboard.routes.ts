/**
 * Painel 3D da plataforma (só PLATFORM_ADMIN com 2FA; herda os hooks de admin.routes).
 * Só números agregados e nome/cidade das lojas: nenhum dado pessoal de vendedor passa por aqui.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { withSystem } from '../lib/db.js';
import { cached } from '../lib/redis.js';
import { getIntegrations } from '../lib/platform.js';

/** Situação comercial da loja. "cortesia" = ativada pelo admin, sem assinatura paga. */
export type Situation = 'pagante' | 'teste' | 'atraso' | 'suspensa' | 'cortesia';
export function situationOf(t: { status: string; subscriptionStatus: string | null }): Situation {
  if (t.status === 'SUSPENDED') return 'suspensa';
  if (t.status === 'PAST_DUE') return 'atraso';
  if (t.subscriptionStatus === 'authorized') return 'pagante';
  return t.status === 'TRIAL' ? 'teste' : 'cortesia';
}

/** Últimos n meses (AAAA-MM) no horário de Brasília, do mais antigo ao atual. */
export function monthKeys(n: number, now = new Date()): string[] {
  const d = new Date(now.getTime() - 3 * 3_600_000);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (n - 1 - i), 1)).toISOString().slice(0, 7));
}

const FEED: Record<string, string> = {
  'tenant.signup': 'Nova loja pelo site',
  'tenant.created': 'Loja criada pelo admin',
  'billing.checkout_started': 'Abriu o pagamento da assinatura',
  'billing.subscription_updated': 'Assinatura atualizada',
  'contract.signed': 'Contrato assinado',
  'imei.blocked_detected': 'IMEI bloqueado detectado',
};

const DEMO_SLUG = 'demo-aldeota';

async function load(months: number, demo: boolean) {
  // Preço realmente cobrado: o da última cobrança aprovada da loja ou, sem cobrança ainda, o das integrações.
  const fee = (await getIntegrations()).mercadoPago.price;
  const keys = monthKeys(months);
  const from = new Date(`${keys[0]}-01T03:00:00Z`);
  const month = (col: string) => Prisma.raw(`to_char(${col} - interval '3 hours', 'YYYY-MM')`);
  return withSystem(async (tx) => {
    const skip = demo ? Prisma.empty : Prisma.sql`AND t.slug <> ${DEMO_SLUG}`;
    const tenants = await tx.tenant.findMany({ where: demo ? {} : { slug: { not: DEMO_SLUG } }, select: { id: true, name: true, city: true, plan: true, status: true, source: true, trialEndsAt: true, subscriptionStatus: true, createdAt: true } });
    const ids = tenants.map((t) => t.id);
    type Row = { m: string; n: number };
    const [users, volume, purchases, contracts, pending, imei, firstPaid, received, canceled, feed, lastPay] = await Promise.all([
      tx.user.groupBy({ by: ['tenantId'], where: { active: true, tenantId: { in: ids } }, _count: { _all: true } }),
      tx.purchase.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, status: { not: 'CANCELED' } }, _count: { _all: true }, _sum: { price: true } }),
      tx.$queryRaw<Array<Row & { v: number }>>`SELECT ${month('p."createdAt"')} m, count(*)::int n, coalesce(sum(p.price),0)::float v FROM purchases p JOIN tenants t ON t.id = p.tenant_id WHERE p.status <> 'CANCELED' AND p."createdAt" >= ${from} ${skip} GROUP BY 1`,
      tx.$queryRaw<Row[]>`SELECT ${month('c."signedAt"')} m, count(*)::int n FROM contracts c JOIN tenants t ON t.id = c.tenant_id WHERE c.status = 'SIGNED' AND c."signedAt" >= ${from} ${skip} GROUP BY 1`,
      tx.contract.count({ where: { tenantId: { in: ids }, status: 'PENDING' } }),
      tx.$queryRaw<Row[]>`SELECT ${month('i."createdAt"')} m, count(*)::int n FROM imei_checks i JOIN tenants t ON t.id = i.tenant_id WHERE i."createdAt" >= ${from} ${skip} GROUP BY 1`,
      tx.$queryRaw<Row[]>`SELECT m, count(*)::int n FROM (SELECT ${month('min(a."createdAt")')} m FROM audit_logs a JOIN tenants t ON t.id = a.tenant_id WHERE a.action = 'billing.subscription_updated' AND a.meta->>'subscription' = 'authorized' ${skip} GROUP BY a.tenant_id) x GROUP BY 1`,
      tx.$queryRaw<Array<Row & { v: number }>>`SELECT ${month('s."paidAt"')} m, count(*)::int n, sum(s.amount)::float v FROM subscription_payments s JOIN tenants t ON t.id = s.tenant_id WHERE s.status = 'approved' AND s."paidAt" >= ${from} ${skip} GROUP BY 1`,
      tx.$queryRaw<Array<{ n: number }>>`SELECT count(DISTINCT a.tenant_id)::int n FROM audit_logs a JOIN tenants t ON t.id = a.tenant_id WHERE a.action = 'billing.subscription_updated' AND a.meta->>'subscription' = 'cancelled' AND a."createdAt" > now() - interval '30 days' ${skip}`,
      tx.auditLog.findMany({ where: { action: { in: Object.keys(FEED) }, tenantId: { in: ids } }, orderBy: { id: 'desc' }, take: 12, select: { id: true, action: true, tenantId: true, createdAt: true } }),
      tx.subscriptionPayment.findMany({ where: { tenantId: { in: ids }, status: 'approved' }, orderBy: { paidAt: 'desc' }, distinct: ['tenantId'], select: { tenantId: true, amount: true } }),
    ]);

    const now = Date.now();
    const pick = (rows: Row[]) => keys.map((k) => rows.find((r) => r.m === k)?.n ?? 0);
    const pickV = (rows: Array<Row & { v: number }>) => keys.map((k) => rows.find((r) => r.m === k)?.v ?? 0);
    const um = new Map(users.map((u) => [u.tenantId, u._count._all]));
    const vm = new Map(volume.map((v) => [v.tenantId, { n: v._count._all, v: Number(v._sum.price ?? 0) }]));
    const pm = new Map(lastPay.map((p) => [p.tenantId, Number(p.amount)]));
    const nm = new Map(tenants.map((t) => [t.id, t.name]));
    const stores = tenants.map((t) => ({ id: t.id, name: t.name, city: t.city, plan: t.plan, situation: situationOf(t), price: pm.get(t.id) ?? fee, createdAt: t.createdAt.toISOString(), trialEndsAt: t.trialEndsAt?.toISOString() ?? null, users: um.get(t.id) ?? 0, purchases: vm.get(t.id)?.n ?? 0, volume: vm.get(t.id)?.v ?? 0 }));
    const by = (s: Situation) => stores.filter((x) => x.situation === s);
    const paying = by('pagante');
    const trials = by('teste');
    const mrr = paying.reduce((a, s) => a + s.price, 0);
    const signups = keys.map((k) => tenants.filter((t) => new Date(t.createdAt.getTime() - 3 * 3_600_000).toISOString().startsWith(k)).length);
    // Só conta quem já teve de decidir: pagante, em atraso, suspensa ou com o teste vencido.
    const decided = paying.length + by('atraso').length + by('suspensa').length + trials.filter((t) => t.trialEndsAt && Date.parse(t.trialEndsAt) < now).length;
    const rec = pickV(received);
    const vol = pickV(purchases);
    return {
      months: keys,
      kpis: {
        mrr,
        arr: mrr * 12,
        receivedMonth: rec[rec.length - 1]!,
        receivedPrev: rec.length > 1 ? rec[rec.length - 2]! : 0,
        potential: trials.reduce((a, s) => a + s.price, 0),
        stores: stores.length,
        paying: paying.length,
        trials: trials.length,
        trialsEnding: trials.filter((t) => t.trialEndsAt && Date.parse(t.trialEndsAt) > now && Date.parse(t.trialEndsAt) < now + 7 * 86_400_000).length,
        conversion: decided ? paying.length / decided : null,
        canceled30: canceled[0]?.n ?? 0,
        users: stores.reduce((a, s) => a + s.users, 0),
        volumeMonth: vol[vol.length - 1]!,
        volumePrev: vol.length > 1 ? vol[vol.length - 2]! : 0,
        pendingContracts: pending,
      },
      series: { received: rec, signups, paid: pick(firstPaid), volume: vol, purchases: pick(purchases), contracts: pick(contracts), imei: pick(imei) },
      situations: (['pagante', 'teste', 'atraso', 'suspensa', 'cortesia'] as Situation[]).map((s) => ({ id: s, count: by(s).length })),
      stores: stores.sort((a, b) => b.volume - a.volume || b.purchases - a.purchases).slice(0, 150),
      feed: feed.map((f) => ({ id: f.id.toString(), at: f.createdAt.toISOString(), label: FEED[f.action]!, store: nm.get(f.tenantId ?? '') ?? '—' })),
      generatedAt: new Date().toISOString(),
    };
  }, 20_000);
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.get('/', { schema: { querystring: z.object({ months: z.coerce.number().int().refine((n) => [6, 12, 24].includes(n)).default(12), demo: z.enum(['0', '1']).default('0') }) } }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { months, demo } = req.query;
    return cached(`dash:${months}:${demo}`, 20, () => load(months, demo === '1'));
  });
};
export default routes;
