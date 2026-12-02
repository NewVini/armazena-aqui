/**
 * Página pública: configuração (cores, textos, planos) e cadastro de loja pelo site.
 * Cadastro protegido por limite por IP, campo-isca para robôs, tempo mínimo de preenchimento e
 * validação de CNPJ. A senha é escolhida pela pessoa (Argon2id) e a loja começa em período de teste.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import argon2 from 'argon2';
import { withSystem } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden } from '../lib/errors.js';
import { getSite, PLAN_IDS } from '../lib/site.js';
import { parseStoreDocument } from '../lib/document.js';
import { LEGAL_VERSION } from '../lib/legal.js';
import { ARGON, passwordSchema } from './auth.routes.js';
import { createTenantWithOwner, uniqueSlug } from '../services/tenant.service.js';

const routes: FastifyPluginAsyncZod = async (app) => {
  app.get('/site', async (_req, reply) => {
    const s = await getSite();
    reply.header('cache-control', 'public, max-age=60');
    return { ...s, legalVersion: LEGAL_VERSION, plans: s.showPricing ? s.plans.filter((p) => p.enabled) : [] };
  });

  app.post(
    '/signup',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
      schema: {
        body: z.object({
          storeName: z.string().trim().min(3, 'Informe o nome da loja').max(80),
          cnpj: z.string().trim().max(18),
          city: z.string().trim().min(2, 'Informe a cidade').max(80),
          name: z.string().trim().min(3, 'Informe seu nome').max(120),
          phone: z.string().trim().max(20),
          email: z.string().trim().email('E-mail inválido').max(160),
          password: passwordSchema,
          acceptTerms: z.literal(true, { errorMap: () => ({ message: 'Aceite os Termos de Uso e a Política de Privacidade' }) }),
          plan: z.enum(PLAN_IDS).optional(),
          website: z.string().max(200).optional(), // campo-isca: invisível para pessoas
          elapsedMs: z.number().int().min(0).max(86_400_000).optional(),
        }),
      },
    },
    async (req, reply) => {
      const site = await getSite();
      if (!site.signupEnabled) throw forbidden('O cadastro pelo site está fechado no momento. Tente novamente mais tarde.');
      const b = req.body;
      // Robô: preencheu o campo invisível ou enviou rápido demais. Responde como sucesso e não cria nada.
      if (b.website || (b.elapsedMs ?? 0) < 1200) {
        await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'SYSTEM', action: 'security.signup_bot_blocked', entity: 'signup', ip: req.ip, meta: { honeypot: !!b.website, elapsedMs: b.elapsedMs ?? null } }));
        return reply.status(202).send({ ok: true });
      }
      const doc = parseStoreDocument(b.cnpj);
      if (!doc) throw badRequest('CPF ou CNPJ inválido. Confira os números.');
      const phone = b.phone.replace(/\D/g, '');
      if (phone.length < 10 || phone.length > 13) throw badRequest('WhatsApp inválido. Use DDD e número.');
      const email = b.email.toLowerCase();
      const plan = site.showPricing && b.plan && site.plans.find((p) => p.id === b.plan)?.enabled ? b.plan : site.defaultPlan;
      const passwordHash = await argon2.hash(b.password, ARGON);

      await withSystem(async (tx) => {
        if (await tx.user.findUnique({ where: { email }, select: { id: true } })) throw conflict('Este e-mail já tem conta. Entre com ele ou use outro e-mail.');
        const t = await createTenantWithOwner(tx, {
          name: b.storeName,
          slug: await uniqueSlug(tx, b.storeName),
          legalName: b.storeName,
          cnpj: doc.value,
          address: '',
          city: b.city,
          plan,
          status: 'TRIAL',
          trialEndsAt: site.trialDays ? new Date(Date.now() + site.trialDays * 86_400_000) : null,
          contactPhone: phone,
          source: 'site',
          owner: { name: b.name, email, passwordHash, mustChangePassword: false, termsVersion: LEGAL_VERSION },
        });
        await audit(tx, { tenantId: t.id, actorType: 'SYSTEM', action: 'tenant.signup', entity: 'tenant', entityId: t.id, ip: req.ip, meta: { plan, trialDays: site.trialDays } });
        await audit(tx, { tenantId: t.id, actorType: 'SYSTEM', action: 'legal.terms_accepted', entity: 'user', ip: req.ip, meta: { version: LEGAL_VERSION, via: 'signup', email: email.replace(/^(.{2}).*@/, '$1***@') } });
      }, 30_000);
      return { ok: true, trialDays: site.trialDays };
    },
  );
};

export default routes;
