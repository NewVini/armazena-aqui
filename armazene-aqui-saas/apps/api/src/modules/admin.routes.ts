/** Painel da plataforma (somente PLATFORM_ADMIN). Opera entre lojas via cliente de sistema. */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import argon2 from 'argon2';
import { withSystem } from '../lib/db.js';
import { env } from '../config/env.js';
import { conflict } from '../lib/errors.js';
import { requireRole } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { invalidate } from '../lib/redis.js';
import { getSite, planPrice, saveSite, siteSchema } from '../lib/site.js';
import { getSecret, integrationsSchema, integrationsView, saveIntegrations, SECRET_KEYS } from '../lib/platform.js';
import { createTenantWithOwner, decContact } from '../services/tenant.service.js';
import { storeDocument } from '../lib/document.js';
import { ARGON } from './auth.routes.js';
import { tempPassword } from './users.routes.js';
import securityRoutes from './security.routes.js';
import defenseRoutes from './defense.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import platformTemplateRoutes from './platform-templates.routes.js';

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);
  app.addHook('preHandler', requireRole('PLATFORM_ADMIN'));
  await app.register(securityRoutes, { prefix: '/security' });
  await app.register(defenseRoutes, { prefix: '/defense' });
  await app.register(dashboardRoutes, { prefix: '/dashboard' });
  await app.register(platformTemplateRoutes, { prefix: '/templates' });

  /* ---------- Página pública e cadastro ---------- */
  app.get('/site', async () => {
    const [site, signups] = await Promise.all([
      getSite(),
      withSystem((tx) => tx.tenant.count({ where: { source: 'site', createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } } })),
    ]);
    return { site, signups30d: signups };
  });

  app.put('/site', { schema: { body: siteSchema } }, async (req) => {
    await saveSite(req.body);
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'platform.site_updated', entity: 'platform', entityId: 'site', ip: req.ip, meta: { showPricing: req.body.showPricing, signupEnabled: req.body.signupEnabled } }));
    return { ok: true };
  });

  /* ---------- Integrações (IMEI, CPF, Mercado Pago) ---------- */
  app.get('/integrations', async () => {
    const v = await integrationsView();
    return { ...v, webhookUrl: `${env.PUBLIC_APP_URL}/api/public/billing/mercadopago` };
  });

  app.put(
    '/integrations',
    { schema: { body: z.object({ config: integrationsSchema, secrets: z.object(Object.fromEntries(SECRET_KEYS.map((k) => [k, z.string().trim().max(500).optional()]))).partial() }) } },
    async (req) => {
      await saveIntegrations(req.body.config, req.body.secrets as Partial<Record<(typeof SECRET_KEYS)[number], string>>);
      await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'platform.integrations_updated', entity: 'platform', entityId: 'integrations', ip: req.ip, meta: { imei: req.body.config.imei.mode, cpf: req.body.config.cpf.enabled, mercadoPago: req.body.config.mercadoPago.enabled, secretsChanged: Object.keys(req.body.secrets).filter((k) => (req.body.secrets as Record<string, unknown>)[k] !== undefined) } }));
      return integrationsView();
    },
  );

  /** Confere o token do Mercado Pago consultando a conta dona dele. */
  app.post('/integrations/test-mercadopago', async () => {
    const token = await getSecret('mpAccessToken');
    if (!token) return { ok: false, message: 'Token não definido' };
    try {
      const r = await fetch('https://api.mercadopago.com/users/me', { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
      if (!r.ok) return { ok: false, message: r.status === 401 ? 'Token recusado pelo Mercado Pago' : `Mercado Pago respondeu ${r.status}` };
      const j = (await r.json()) as { nickname?: string; email?: string; site_id?: string };
      return { ok: true, message: `Conectado à conta ${j.nickname ?? j.email ?? ''}`.trim(), test: token.startsWith('TEST-') };
    } catch {
      return { ok: false, message: 'Sem resposta do Mercado Pago' };
    }
  });

  app.get('/tenants', async () => {
    const site = await getSite();
    return withSystem(async (tx) => {
      const m0 = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
      const [tenants, users, purchases, people] = await Promise.all([
        tx.tenant.findMany({ orderBy: { createdAt: 'desc' } }),
        tx.user.groupBy({ by: ['tenantId'], where: { active: true }, _count: { _all: true } }),
        tx.purchase.groupBy({ by: ['tenantId'], where: { createdAt: { gte: m0 }, status: { not: 'CANCELED' } }, _count: { _all: true } }),
        // E-mails da equipe de cada loja (proprietário primeiro): o admin fala com o cliente por aqui.
        tx.user.findMany({ where: { tenantId: { not: null } }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }], select: { id: true, tenantId: true, name: true, email: true, role: true, active: true, lastLoginAt: true } }),
      ]);
      const um = new Map(users.map((u) => [u.tenantId, u._count._all]));
      const pm = new Map(purchases.map((p) => [p.tenantId, p._count._all]));
      const team = new Map<string, Array<Omit<(typeof people)[number], 'tenantId'>>>();
      for (const { tenantId, ...p } of people) team.set(tenantId!, [...(team.get(tenantId!) ?? []), p]);
      const items = tenants.map((t) => ({ ...t, contactPhone: decContact(t.contactPhone), people: team.get(t.id) ?? [], users: um.get(t.id) ?? 0, purchasesThisMonth: pm.get(t.id) ?? 0, monthlyPrice: planPrice(site, t.plan) }));
      return {
        items,
        metrics: {
          active: items.filter((t) => t.status === 'ACTIVE').length,
          trial: items.filter((t) => t.status === 'TRIAL').length,
          pastDue: items.filter((t) => t.status === 'PAST_DUE').length,
          mrr: items.filter((t) => t.status === 'ACTIVE').reduce((a, t) => a + t.monthlyPrice, 0),
        },
      };
    });
  });

  app.post(
    '/tenants',
    {
      schema: {
        body: z.object({
          name: z.string().trim().min(3).max(120),
          slug: z.string().regex(/^[a-z0-9-]{3,40}$/),
          legalName: z.string().trim().min(3).max(160),
          cnpj: storeDocument,
          address: z.string().trim().min(5).max(200),
          city: z.string().trim().min(2).max(80),
          plan: z.enum(['ESSENCIAL', 'PRO', 'REDE']),
          owner: z.object({ name: z.string().trim().min(3).max(120), email: z.string().email().max(160) }),
        }),
      },
    },
    async (req) => {
      const b = req.body;
      const email = b.owner.email.toLowerCase();
      const password = tempPassword();
      const passwordHash = await argon2.hash(password, ARGON);
      const { trialDays } = await getSite();
      const tenant = await withSystem(async (tx) => {
        if (await tx.user.findUnique({ where: { email } })) throw conflict('E-mail do responsável já cadastrado');
        if (await tx.tenant.findUnique({ where: { slug: b.slug } })) throw conflict('Identificador já em uso');
        const t = await createTenantWithOwner(tx, {
          name: b.name, slug: b.slug, legalName: b.legalName, cnpj: b.cnpj, address: b.address, city: b.city, plan: b.plan,
          status: 'TRIAL', trialEndsAt: trialDays ? new Date(Date.now() + trialDays * 86_400_000) : null, source: 'admin',
          owner: { name: b.owner.name, email, passwordHash, mustChangePassword: true },
        });
        await audit(tx, { tenantId: t.id, actorType: 'USER', actorId: req.user.sub, action: 'tenant.created', entity: 'tenant', entityId: t.id, ip: req.ip, meta: { plan: b.plan } });
        return t;
      }, 30_000);
      return { tenant, owner: { email, temporaryPassword: password } };
    },
  );

  app.patch(
    '/tenants/:id',
    { schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ plan: z.enum(['ESSENCIAL', 'PRO', 'REDE']).optional(), status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED']).optional() }) } },
    async (req) => {
      const t = await withSystem(async (tx) => {
        const r = await tx.tenant.update({ where: { id: req.params.id }, data: req.body });
        await audit(tx, { tenantId: r.id, actorType: 'USER', actorId: req.user.sub, action: 'tenant.updated', entity: 'tenant', entityId: r.id, ip: req.ip, meta: req.body });
        return r;
      });
      await invalidate(`tenant:status:${t.id}`);
      return t;
    },
  );
};

export default routes;
