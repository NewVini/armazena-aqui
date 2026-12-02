/**
 * Assinatura da loja (Mercado Pago). Rotas da loja (proprietário) e o webhook público do Mercado Pago.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { env } from '../config/env.js';
import { withSystem } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { invalidate } from '../lib/redis.js';
import { badRequest, conflict, unauthorized } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { getIntegrations, getSecret } from '../lib/platform.js';
import { createSubscription, getAuthorizedPayment, getSubscription, tenantStatusFor, validSignature } from '../lib/mercadopago.js';

/** Aplica o estado da assinatura (lido direto do Mercado Pago) na loja. */
async function applySubscription(token: string, preapprovalId: string, ip: string | null) {
  const sub = await getSubscription(token, preapprovalId);
  const tenantId = sub.external_reference;
  if (!tenantId || !/^[0-9a-f-]{36}$/i.test(tenantId)) return;
  await withSystem(async (tx) => {
    const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true, status: true } });
    if (!t) return;
    const next = tenantStatusFor(sub.status, t.status);
    await tx.tenant.update({ where: { id: t.id }, data: { subscriptionId: sub.id, subscriptionStatus: sub.status, subscriptionAt: new Date(), ...(next && t.status !== 'SUSPENDED' ? { status: next } : {}) } });
    await audit(tx, { tenantId: t.id, actorType: 'SYSTEM', action: 'billing.subscription_updated', entity: 'tenant', entityId: t.id, ip, meta: { subscription: sub.status, tenantStatus: next ?? t.status } });
  });
  await invalidate(`tenant:status:${tenantId}`);
}

/** Registra a cobrança (valor e situação vêm da API do Mercado Pago, nunca do corpo do webhook). */
async function recordPayment(pay: Awaited<ReturnType<typeof getAuthorizedPayment>>) {
  const amount = Number(pay.transaction_amount);
  if (!pay.preapproval_id || !Number.isFinite(amount) || amount <= 0) return;
  const paidAt = pay.debit_date && !Number.isNaN(Date.parse(pay.debit_date)) ? new Date(pay.debit_date) : new Date();
  const status = (pay.payment?.status ?? pay.status).slice(0, 30);
  await withSystem(async (tx) => {
    const t = await tx.tenant.findFirst({ where: { subscriptionId: pay.preapproval_id }, select: { id: true } });
    if (t) await tx.subscriptionPayment.upsert({ where: { id: String(pay.id) }, create: { id: String(pay.id), tenantId: t.id, amount, status, paidAt }, update: { status, amount } });
  });
}

/** Rotas da loja: /api/billing */
export const billingRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  app.get('/status', async (req) => {
    const tid = tenantOf(req);
    const [cfg, t] = await Promise.all([
      getIntegrations(),
      withSystem((tx) => tx.tenant.findUniqueOrThrow({ where: { id: tid }, select: { status: true, trialEndsAt: true, subscriptionStatus: true, subscriptionAt: true } })),
    ]);
    const ready = cfg.mercadoPago.enabled && !!(await getSecret('mpAccessToken'));
    return { enabled: ready, price: cfg.mercadoPago.price, reason: cfg.mercadoPago.reason, ...t };
  });

  app.post('/subscribe', { preHandler: requireRole('OWNER'), config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const tid = tenantOf(req);
    const cfg = (await getIntegrations()).mercadoPago;
    const token = await getSecret('mpAccessToken');
    if (!cfg.enabled || !token) throw badRequest('A cobrança ainda não está ativa. Fale com o suporte.');
    const owner = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub }, select: { email: true, tenant: { select: { subscriptionStatus: true } } } }));
    if (owner.tenant?.subscriptionStatus === 'authorized') throw conflict('A assinatura já está ativa');
    try {
      const sub = await createSubscription(token, {
        reason: cfg.reason,
        amount: cfg.price,
        payerEmail: owner.email,
        externalReference: tid,
        backUrl: `${env.PUBLIC_APP_URL}/config/assinatura`,
      });
      await withSystem(async (tx) => {
        await tx.tenant.update({ where: { id: tid }, data: { subscriptionId: sub.id, subscriptionStatus: sub.status, subscriptionAt: new Date() } });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'billing.checkout_started', entity: 'tenant', entityId: tid, ip: req.ip, meta: { price: cfg.price } });
      });
      if (!sub.init_point) throw new Error('sem link de pagamento');
      return { url: sub.init_point };
    } catch (err) {
      req.log.warn({ err }, 'falha ao criar assinatura no Mercado Pago');
      throw badRequest('Não foi possível abrir o pagamento agora. Tente de novo em alguns minutos.');
    }
  });
};

/** Webhook público: /api/public/billing/mercadopago */
export const billingWebhook: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/billing/mercadopago',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } }, schema: { body: z.object({ type: z.string().max(60).optional(), action: z.string().max(60).optional(), data: z.object({ id: z.union([z.string(), z.number()]) }).passthrough().optional() }).passthrough() } },
    async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const type = req.body.type ?? q.type ?? q.topic ?? '';
      const id = String(req.body.data?.id ?? q['data.id'] ?? q.id ?? '');
      if (!id || !/^[\w-]{1,64}$/.test(id)) return reply.status(200).send({ ok: true });
      const secret = await getSecret('mpWebhookSecret');
      if (secret && !validSignature(secret, req.headers['x-signature'] as string | undefined, req.headers['x-request-id'] as string | undefined, id)) throw unauthorized('Assinatura inválida');
      const token = await getSecret('mpAccessToken');
      if (!token) return reply.status(200).send({ ok: true });
      try {
        if (type === 'subscription_preapproval') await applySubscription(token, id, req.ip);
        else if (type === 'subscription_authorized_payment') {
          const pay = await getAuthorizedPayment(token, id);
          if (pay.preapproval_id) await applySubscription(token, pay.preapproval_id, req.ip);
          await recordPayment(pay);
        }
      } catch (err) {
        req.log.warn({ err, type }, 'webhook do Mercado Pago não processado');
        return reply.status(500).send({ ok: false }); // o Mercado Pago tenta de novo
      }
      return { ok: true };
    },
  );
};
