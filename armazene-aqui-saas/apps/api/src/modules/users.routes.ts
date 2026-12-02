import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import argon2 from 'argon2';
import { withSystem, withTenant } from '../lib/db.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { rankOf, requireRole, revokedUserKey, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { randomToken } from '../lib/crypto.js';
import { redis } from '../lib/redis.js';
import { ARGON } from './auth.routes.js';

const tenantRole = z.enum(['OWNER', 'MANAGER', 'ATTENDANT']);

/** Senha temporária forte, exibida uma única vez; troca obrigatória no primeiro acesso. */
export const tempPassword = () => randomToken(9).replace(/[-_]/g, 'x') + '7a';

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);
  app.addHook('preHandler', requireRole('MANAGER'));

  app.get('/', async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const [users, counts] = await Promise.all([
        tx.user.findMany({ where: { tenantId: tid }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true, role: true, active: true, lastLoginAt: true, createdAt: true, totpEnabledAt: true } }),
        tx.purchase.groupBy({ by: ['userId'], where: { tenantId: tid }, _count: { _all: true } }),
      ]);
      const cm = new Map(counts.map((c) => [c.userId, c._count._all]));
      return users.map(({ totpEnabledAt, ...u }) => ({ ...u, mfa: !!totpEnabledAt, purchases: cm.get(u.id) ?? 0 }));
    });
  });

  app.post(
    '/',
    { schema: { body: z.object({ name: z.string().trim().min(3).max(120), email: z.string().email().max(160), role: tenantRole }) } },
    async (req) => {
      const tid = tenantOf(req);
      if (rankOf(req.body.role) > rankOf(req.user.role)) throw forbidden('Você não pode criar um perfil acima do seu');
      const email = req.body.email.trim().toLowerCase();
      const exists = await withSystem((tx) => tx.user.findUnique({ where: { email }, select: { id: true } }));
      if (exists) throw conflict('E-mail já cadastrado');
      const password = tempPassword();
      const user = await withTenant(tid, async (tx) => {
        const u = await tx.user.create({
          data: { tenantId: tid, name: req.body.name, email, role: req.body.role, passwordHash: await argon2.hash(password, ARGON), mustChangePassword: true },
          select: { id: true, name: true, email: true, role: true },
        });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'user.created', entity: 'user', entityId: u.id, ip: req.ip, meta: { role: u.role } });
        return u;
      });
      // Em produção, envie por e-mail (link de definição de senha) em vez de devolver na resposta.
      return { user, temporaryPassword: password };
    },
  );

  app.patch(
    '/:id',
    { schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ role: tenantRole.optional(), active: z.boolean().optional() }) } },
    async (req) => {
      const tid = tenantOf(req);
      if (req.params.id === req.user.sub) throw forbidden('Você não pode alterar o próprio acesso');
      const updated = await withTenant(tid, async (tx) => {
        const u = await tx.user.findFirst({ where: { id: req.params.id, tenantId: tid } });
        if (!u) throw notFound();
        if (rankOf(u.role) > rankOf(req.user.role)) throw forbidden();
        if (req.body.role && rankOf(req.body.role) > rankOf(req.user.role)) throw forbidden();
        const r = await tx.user.update({ where: { id: u.id }, data: req.body, select: { id: true, active: true, role: true } });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'user.updated', entity: 'user', entityId: u.id, ip: req.ip, meta: req.body });
        return r;
      });
      if (req.body.active === false || req.body.role) {
        // Corta o acesso na hora: bloqueia tokens de acesso vigentes e revoga sessões.
        await redis.set(revokedUserKey(updated.id), '1', 'EX', 60 * 60);
        await withSystem((tx) => tx.refreshToken.updateMany({ where: { userId: updated.id, revokedAt: null }, data: { revokedAt: new Date() } }));
      }
      if (req.body.active === true) await redis.del(revokedUserKey(updated.id));
      return updated;
    },
  );

  /** Celular perdido sem códigos de recuperação: o gestor desliga o 2FA da pessoa, que entra só com a senha e ativa de novo. */
  app.post('/:id/reset-2fa', { schema: { params: z.object({ id: z.string().uuid() }) } }, async (req) => {
    const tid = tenantOf(req);
    if (req.params.id === req.user.sub) throw forbidden('Use os seus códigos de recuperação ou peça a outro gestor.');
    await withTenant(tid, async (tx) => {
      const u = await tx.user.findFirst({ where: { id: req.params.id, tenantId: tid }, select: { id: true, role: true } });
      if (!u) throw notFound();
      if (rankOf(u.role) > rankOf(req.user.role)) throw forbidden();
      await tx.user.update({ where: { id: u.id }, data: { totpSecret: null, totpEnabledAt: null, recoveryCodes: [] } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'auth.mfa_reset', entity: 'user', entityId: u.id, ip: req.ip });
    });
    await withSystem((tx) => tx.refreshToken.updateMany({ where: { userId: req.params.id, revokedAt: null }, data: { revokedAt: new Date() } }));
    return { ok: true };
  });
};

export default routes;
