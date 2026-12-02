import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Role } from '@prisma/client';
import { env, isProd } from '../config/env.js';
import { withSystem } from '../lib/db.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';
import { badRequest, tooMany, unauthorized } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { LEGAL_VERSION } from '../lib/legal.js';
import { accountLockedFor, bump, clearAccountFailures, cutSessions, recordLoginFailure, SEC } from '../lib/security.js';

const normEmail = (e?: string) => String(e ?? '').trim().toLowerCase();
/** "ana.souza@loja.com" → "an***@loja.com": identifica o alvo no painel sem gravar o e-mail inteiro. */
const maskEmail = (e: string) => {
  const [u = '', d = ''] = e.split('@');
  return `${u.slice(0, 2)}***@${d}`;
};

const COOKIE = 'aq_rt';
export const ARGON = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;
// Hash fixo para gastar o mesmo tempo quando o e-mail não existe (evita descobrir e-mails pelo tempo de resposta).
const DUMMY_HASH = await argon2.hash('aq-dummy-password-for-timing', ARGON);

export const passwordSchema = z
  .string()
  .min(10, 'Mínimo de 10 caracteres')
  .max(128)
  .refine((p) => /[a-zA-Z]/.test(p) && /\d/.test(p), 'Use letras e números');

interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  tenantId: string | null;
  mustChangePassword: boolean;
  termsVersion?: string | null;
}

async function issueSession(req: FastifyRequest, reply: FastifyReply, user: SessionUser, familyId: string = randomUUID()) {
  const refresh = randomToken(48);
  const created = await withSystem((tx) =>
    tx.refreshToken.create({
      select: { id: true },
      data: {
        userId: user.id,
        tokenHash: sha256Hex(refresh),
        familyId,
        expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
        ip: req.ip,
        userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
      },
    }),
  );
  reply.setCookie(COOKIE, refresh, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400,
  });
  const accessToken = await reply.jwtSign({ sub: user.id, tid: user.tenantId, role: user.role, name: user.name });
  return {
    refreshId: created.id,
    accessToken,
    user: { id: user.id, name: user.name, email: user.email, role: user.role, tenantId: user.tenantId, mustChangePassword: user.mustChangePassword, termsVersion: user.termsVersion ?? null },
  };
}

/** O refresh usa cookie: exige cabeçalho customizado (navegadores não enviam em requisições cross-site simples). */
function requireXhr(req: FastifyRequest) {
  if (req.headers['x-requested-with'] !== 'aq-web') throw unauthorized();
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/login',
    {
      config: {
        rateLimit: {
          // preHandler: aqui o corpo já foi lido, então o limite é por IP + conta. No onRequest (padrão)
          // o e-mail ainda não existe e o limite virava só por IP, travando todos os usuários da mesma rede.
          hook: 'preHandler',
          max: 8,
          timeWindow: '15 minutes',
          keyGenerator: (req: FastifyRequest) => `login:${req.ip}:${sha256Hex(normEmail((req.body as { email?: string })?.email)).slice(0, 32)}`,
        },
      },
      schema: { body: z.object({ email: z.string().email().max(160), password: z.string().min(1).max(128) }) },
    },
    async (req, reply) => {
      const email = normEmail(req.body.email);
      // Conta travada por falhas seguidas (de qualquer IP). Vale para e-mail inexistente também,
      // então a resposta não revela se a conta existe.
      const lockedFor = await accountLockedFor(email);
      if (lockedFor) {
        await bump('account_locked_hit', req.ip);
        throw tooMany(`Muitas tentativas para esta conta. Tente de novo em ${Math.ceil(lockedFor / 60)} min.`);
      }
      const user = await withSystem((tx) =>
        tx.user.findUnique({ where: { email }, include: { tenant: { select: { status: true } } } }),
      );
      const ok = await argon2.verify(user?.passwordHash ?? DUMMY_HASH, req.body.password);
      if (!user || !ok || !user.active || user.tenant?.status === 'SUSPENDED') {
        const hit = await recordLoginFailure(email, req.ip);
        await withSystem(async (tx) => {
          await audit(tx, {
            tenantId: user?.tenantId ?? null, actorType: 'USER', actorId: user?.id, action: 'auth.login_failed', entity: 'user', entityId: user?.id, ip: req.ip,
            meta: { reason: !user ? 'unknown_email' : !ok ? 'bad_password' : 'inactive', email: maskEmail(email), ua: req.headers['user-agent']?.slice(0, 160) ?? null },
          });
          if (hit.accountLocked) {
            await audit(tx, { tenantId: user?.tenantId ?? null, actorType: 'SYSTEM', action: 'auth.account_locked', entity: 'user', entityId: user?.id, ip: req.ip, meta: { email: maskEmail(email), minutes: SEC.accountLockSec / 60 } });
          }
          if (hit.ipBlocked) {
            await audit(tx, { tenantId: null, actorType: 'SYSTEM', action: 'security.ip_auto_blocked', entity: 'ip', entityId: req.ip, ip: req.ip, meta: { reason: `${SEC.ipMaxFails} falhas de login em até 1 h`, minutes: SEC.ipAutoBlockSec / 60 } });
          }
        });
        throw unauthorized('E-mail ou senha incorretos');
      }
      await clearAccountFailures(email);
      if (argon2.needsRehash(user.passwordHash, ARGON)) {
        const passwordHash = await argon2.hash(req.body.password, ARGON);
        await withSystem((tx) => tx.user.update({ where: { id: user.id }, data: { passwordHash } }));
      }
      await withSystem(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
        await audit(tx, { tenantId: user.tenantId, actorType: 'USER', actorId: user.id, action: 'auth.login', entity: 'user', entityId: user.id, ip: req.ip });
      });
      const { refreshId: _id, ...session } = await issueSession(req, reply, user);
      return session;
    },
  );

  app.post('/refresh', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    requireXhr(req);
    const raw = req.cookies[COOKIE];
    // Visitante sem sessão (ex.: página pública): responde "sem sessão" sem erro no console do navegador.
    if (!raw) return reply.status(204).send();
    const hash = sha256Hex(raw);
    const token = await withSystem((tx) => tx.refreshToken.findUnique({ where: { tokenHash: hash }, include: { user: { include: { tenant: { select: { status: true } } } } } }));
    if (!token) throw unauthorized();
    if (token.revokedAt) {
      // Token já TROCADO por um novo (rotação) sendo reapresentado: sinal de roubo. Revoga a família
      // inteira e corta na hora os tokens de acesso já emitidos (sem esperar os 15 min de validade).
      // Token encerrado por logout, troca de senha ou pelo admin (sem sucessor) só recebe 401.
      if (token.replacedById) {
        await withSystem(async (tx) => {
          await tx.refreshToken.updateMany({ where: { familyId: token.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
          await audit(tx, { tenantId: token.user.tenantId, actorType: 'SYSTEM', action: 'auth.refresh_reuse_detected', entity: 'user', entityId: token.userId, ip: req.ip, meta: { ua: req.headers['user-agent']?.slice(0, 160) ?? null } });
        });
        await cutSessions(token.userId).catch(() => undefined);
      }
      reply.clearCookie(COOKIE, { path: '/api/auth' });
      throw unauthorized();
    }
    if (token.expiresAt < new Date() || !token.user.active || token.user.tenant?.status === 'SUSPENDED') throw unauthorized();
    const { refreshId, ...session } = await issueSession(req, reply, token.user, token.familyId);
    await withSystem((tx) => tx.refreshToken.update({ where: { id: token.id }, data: { revokedAt: new Date(), replacedById: refreshId } }));
    return session;
  });

  app.post('/logout', async (req, reply) => {
    const raw = req.cookies[COOKIE];
    if (raw) {
      await withSystem((tx) => tx.refreshToken.updateMany({ where: { tokenHash: sha256Hex(raw), revokedAt: null }, data: { revokedAt: new Date() } }));
    }
    reply.clearCookie(COOKIE, { path: '/api/auth' });
    return { ok: true };
  });

  app.get('/me', { preHandler: app.authenticate }, async (req) => {
    const u = await withSystem((tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: req.user.sub },
        select: { id: true, name: true, email: true, role: true, tenantId: true, mustChangePassword: true, termsVersion: true, tenant: { select: { name: true, plan: true, status: true } } },
      }),
    );
    return u;
  });

  /** Aceite dos Termos de Uso e da Política de Privacidade (versão vigente), com data e IP na auditoria. */
  app.post('/accept-terms', { preHandler: app.authenticate, schema: { body: z.object({ version: z.string().max(20) }) } }, async (req) => {
    if (req.body.version !== LEGAL_VERSION) throw badRequest('Versão dos termos desatualizada. Recarregue a página.');
    await withSystem(async (tx) => {
      const u = await tx.user.update({ where: { id: req.user.sub }, data: { termsVersion: LEGAL_VERSION, termsAcceptedAt: new Date() }, select: { tenantId: true } });
      await audit(tx, { tenantId: u.tenantId, actorType: 'USER', actorId: req.user.sub, action: 'legal.terms_accepted', entity: 'user', entityId: req.user.sub, ip: req.ip, meta: { version: LEGAL_VERSION, via: 'login', ua: req.headers['user-agent']?.slice(0, 160) ?? null } });
    });
    return { ok: true, termsVersion: LEGAL_VERSION };
  });

  app.post(
    '/change-password',
    {
      preHandler: app.authenticate,
      config: { rateLimit: { max: 5, timeWindow: '15 minutes' } },
      schema: { body: z.object({ current: z.string().min(1).max(128), next: passwordSchema }) },
    },
    async (req) => {
      const user = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub } }));
      if (!(await argon2.verify(user.passwordHash, req.body.current))) throw badRequest('Senha atual incorreta');
      if (req.body.current === req.body.next) throw badRequest('A nova senha deve ser diferente');
      const passwordHash = await argon2.hash(req.body.next, ARGON);
      await withSystem(async (tx) => {
        await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
        // Encerra as outras sessões.
        await tx.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await audit(tx, { tenantId: user.tenantId, actorType: 'USER', actorId: user.id, action: 'auth.password_changed', entity: 'user', entityId: user.id, ip: req.ip });
      });
      return { ok: true };
    },
  );
};

export default routes;
