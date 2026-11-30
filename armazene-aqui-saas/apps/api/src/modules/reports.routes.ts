import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { withTenant, type Tx } from '../lib/db.js';
import { cached } from '../lib/redis.js';
import { tenantOf } from '../plugins/auth.js';
import { CONDITIONS } from '../lib/pricing.js';
import { PAYMENT_LABEL } from '../services/contract.service.js';
import { maskCpf } from '../lib/cpf.js';

const DAY = 86_400_000;

async function monthly(tx: Tx, tid: string, months: number, userId?: string) {
  const from = new Date();
  from.setUTCDate(1);
  from.setUTCHours(0, 0, 0, 0);
  from.setUTCMonth(from.getUTCMonth() - (months - 1));
  const userFilter = userId ? Prisma.sql`AND "userId" = ${userId}::uuid` : Prisma.empty;
  const rows = await tx.$queryRaw<Array<{ m: Date; n: number; v: number }>>`
    SELECT date_trunc('month', "createdAt") AS m, count(*)::int AS n, coalesce(sum(price), 0)::float AS v
    FROM purchases
    WHERE tenant_id = ${tid}::uuid AND status <> 'CANCELED' AND "createdAt" >= ${from} ${userFilter}
    GROUP BY 1 ORDER BY 1`;
  const out: Array<{ month: string; count: number; value: number }> = [];
  for (let i = 0; i < months; i++) {
    const d = new Date(from);
    d.setUTCMonth(from.getUTCMonth() + i);
    const r = rows.find((x) => x.m.getUTCFullYear() === d.getUTCFullYear() && x.m.getUTCMonth() === d.getUTCMonth());
    out.push({ month: d.toISOString().slice(0, 7), count: r?.n ?? 0, value: r?.v ?? 0 });
  }
  return out;
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  /** Painel inicial. Cache de 60s por loja (invalidado a cada compra/assinatura). */
  app.get('/dashboard', async (req) => {
    const tid = tenantOf(req);
    return cached(`report:${tid}:dashboard`, 60, () =>
      withTenant(tid, async (tx) => {
        const now = new Date();
        const m0 = new Date(now.getFullYear(), now.getMonth(), 1);
        const m1 = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const live = { tenantId: tid, status: { not: 'CANCELED' as const } };
        const [cur, prev, pending, pendingList, blockedCur, blockedPrev, top, checks, recent, series] = await Promise.all([
          tx.purchase.aggregate({ where: { ...live, createdAt: { gte: m0 } }, _count: { _all: true }, _sum: { price: true } }),
          tx.purchase.aggregate({ where: { ...live, createdAt: { gte: m1, lt: m0 } }, _count: { _all: true }, _sum: { price: true } }),
          tx.contract.count({ where: { tenantId: tid, status: 'PENDING' } }),
          tx.contract.findMany({
            where: { tenantId: tid, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 5,
            select: { id: true, number: true, createdAt: true, purchase: { select: { model: true, price: true, seller: { select: { name: true } } } } },
          }),
          tx.imeiCheck.count({ where: { tenantId: tid, status: 'BLOCKED', createdAt: { gte: m0 } } }),
          tx.imeiCheck.count({ where: { tenantId: tid, status: 'BLOCKED', createdAt: { gte: m1, lt: m0 } } }),
          tx.purchase.groupBy({ by: ['model'], where: { ...live, createdAt: { gte: new Date(Date.now() - 90 * DAY) } }, _count: { _all: true }, orderBy: { _count: { model: 'desc' } }, take: 6 }),
          tx.imeiCheck.groupBy({ by: ['status'], where: { tenantId: tid, createdAt: { gte: new Date(Date.now() - 90 * DAY) } }, _count: { _all: true } }),
          tx.purchase.findMany({
            where: { tenantId: tid }, orderBy: { createdAt: 'desc' }, take: 6,
            select: { id: true, code: true, model: true, storageGb: true, color: true, imei: true, price: true, status: true, createdAt: true, seller: { select: { name: true, cpfHint: true } } },
          }),
          monthly(tx, tid, 6),
        ]);
        return {
          month: { count: cur._count._all, value: Number(cur._sum.price ?? 0) },
          prevMonth: { count: prev._count._all, value: Number(prev._sum.price ?? 0) },
          pendingContracts: pending,
          pendingList: pendingList.map((c) => ({ id: c.id, number: c.number, createdAt: c.createdAt, model: c.purchase.model, price: Number(c.purchase.price), sellerName: c.purchase.seller.name })),
          blocked: { month: blockedCur, prevMonth: blockedPrev },
          topModels: top.map((t) => ({ label: t.model, value: t._count._all })),
          imeiChecks: Object.fromEntries(checks.map((c) => [c.status, c._count._all])),
          recent: recent.map((p) => ({ ...p, price: Number(p.price), seller: { name: p.seller.name, cpfMasked: maskCpf(p.seller.cpfHint) } })),
          series,
        };
      }),
    );
  });

  /** Relatórios de BI com filtros. */
  app.get(
    '/bi',
    { schema: { querystring: z.object({ days: z.coerce.number().int().min(0).max(3650).default(90), userId: z.string().uuid().optional() }) } },
    async (req) => {
      const tid = tenantOf(req);
      const { days, userId } = req.query;
      return cached(`report:${tid}:bi:${days}:${userId ?? 'all'}`, 60, () =>
        withTenant(tid, async (tx) => {
          const from = days ? new Date(Date.now() - days * DAY) : new Date(0);
          const where: Prisma.PurchaseWhereInput = { tenantId: tid, status: { not: 'CANCELED' }, createdAt: { gte: from }, ...(userId ? { userId } : {}) };
          const cWhere: Prisma.ContractWhereInput = { tenantId: tid, createdAt: { gte: from }, ...(userId ? { createdById: userId } : {}) };
          const userFilter = userId ? Prisma.sql`AND p."userId" = ${userId}::uuid` : Prisma.empty;
          const [tot, byModel, byCond, byPay, byUser, byStatus, contracts, signTime, battery, users, series] = await Promise.all([
            tx.purchase.aggregate({ where, _count: { _all: true }, _sum: { price: true }, _avg: { price: true } }),
            tx.purchase.groupBy({ by: ['model'], where, _count: { _all: true }, _sum: { price: true }, _avg: { batteryHealth: true }, orderBy: { _sum: { price: 'desc' } } }),
            tx.purchase.groupBy({ by: ['condition'], where, _count: { _all: true } }),
            tx.purchase.groupBy({ by: ['paymentMethod'], where, _count: { _all: true } }),
            tx.purchase.groupBy({ by: ['userId'], where, _sum: { price: true }, _count: { _all: true } }),
            tx.purchase.groupBy({ by: ['status'], where, _count: { _all: true } }),
            tx.contract.groupBy({ by: ['status'], where: cWhere, _count: { _all: true } }),
            tx.$queryRaw<Array<{ avg: number | null }>>`
              SELECT avg(extract(epoch from (c."signedAt" - c."createdAt")) / 60)::float AS avg
              FROM contracts c JOIN purchases p ON p.id = c."purchaseId"
              WHERE c.tenant_id = ${tid}::uuid AND c.status = 'SIGNED' AND c."createdAt" >= ${from} ${userFilter}`,
            tx.$queryRaw<Array<{ b: string; n: number }>>`
              SELECT CASE WHEN "batteryHealth" >= 95 THEN '95–100%' WHEN "batteryHealth" >= 85 THEN '85–94%'
                          WHEN "batteryHealth" >= 80 THEN '80–84%' ELSE 'Abaixo de 80%' END AS b, count(*)::int AS n
              FROM purchases p
              WHERE p.tenant_id = ${tid}::uuid AND p.status <> 'CANCELED' AND p."createdAt" >= ${from} ${userFilter}
              GROUP BY 1`,
            tx.user.findMany({ where: { tenantId: tid }, select: { id: true, name: true } }),
            monthly(tx, tid, days && days <= 90 ? 3 : 6, userId),
          ]);
          const uname = new Map(users.map((u) => [u.id, u.name]));
          const count = tot._count._all;
          const total = Number(tot._sum.price ?? 0);
          const cTotal = contracts.reduce((a, c) => a + c._count._all, 0);
          const signed = contracts.find((c) => c.status === 'SIGNED')?._count._all ?? 0;
          const sold = byStatus.find((s) => s.status === 'SOLD')?._count._all ?? 0;
          const order = ['95–100%', '85–94%', '80–84%', 'Abaixo de 80%'];
          return {
            kpis: {
              count, total, avgTicket: Number(tot._avg.price ?? 0),
              potentialMargin: total * 0.22,
              signRate: cTotal ? signed / cTotal : 0,
              avgMinutesToSign: signTime[0]?.avg ?? 0,
              sellThrough: count ? sold / count : 0,
            },
            series,
            byModel: byModel.map((m) => ({ model: m.model, count: m._count._all, value: Number(m._sum.price ?? 0), avgBattery: Number(m._avg.batteryHealth ?? 0) })),
            byCondition: byCond.map((c) => ({ label: CONDITIONS[c.condition].label, value: c._count._all })).sort((a, b) => b.value - a.value),
            byPayment: byPay.map((p) => ({ label: PAYMENT_LABEL[p.paymentMethod], value: p._count._all })).sort((a, b) => b.value - a.value),
            byUser: byUser.map((u) => ({ label: uname.get(u.userId) ?? '—', value: Number(u._sum.price ?? 0), count: u._count._all })).sort((a, b) => b.value - a.value),
            byStatus: byStatus.map((s) => ({ label: s.status, value: s._count._all })),
            battery: order.map((b) => ({ label: b, value: battery.find((x) => x.b === b)?.n ?? 0 })),
            users,
          };
        }),
      );
    },
  );
};

export default routes;
