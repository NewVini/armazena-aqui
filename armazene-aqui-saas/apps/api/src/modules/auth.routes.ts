import type { FastifyReply, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Role } from '@prisma/client';
import { env, isProd } from '../config/env.js';
import { withSystem } from '../lib/db.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';
import { badRequest, forbidden, tooMany, unauthorized } from '../lib/errors.js';
import { redis } from '../lib/redis.js';
import { vault } from '../lib/vault.js';
import { newRecoveryCodes, newTotpSecret, normRecovery, otpauthUri, verifyTotp } from '../lib/totp.js';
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
  totpEnabledAt?: Date | null;
}

/* ---------- Verificação em duas etapas (2FA) ---------- */
const MFA_TICKET_SEC = 5 * 60; // tempo para digitar o código depois da senha
const MFA_MAX_TRIES = 5; // códigos errados por senha digitada
const ticketKey = (t: string) => `mfa:ticket:${sha256Hex(t)}`;
const setupKey = (uid: string) => `mfa:setup:${uid}`;
const totpAad = (u: { id: string; tenantId: string | null }) => [u.tenantId ?? 'platform', `user.totp:${u.id}`] as const;
const rcHash = (uid: string, code: string) => vault.secretIndex(`rc:${uid}`, normRecovery(code));
const mfaRequiredFor = (role: Role) => role === 'PLATFORM_ADMIN' && env.MFA_ADMIN_REQUIRED;

type MfaUser = { id: string; tenantId: string | null; totpSecret: string | null; recoveryCodes: string[] };

/** Confere o 2º fator: código do app (uma vez só por janela de 30 s) ou código de recuperação (uso único). */
async function checkSecondFactor(user: MfaUser, raw: string): Promise<'totp' | 'recovery' | null> {
  if (!user.totpSecret) return null;
  const code = raw.replace(/\s/g, '');
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(vault.dec(...totpAad(user), user.totpSecret), code);
    if (step === null) return null;
    // Mesmo código (ou outro da mesma janela) não serve duas vezes: barra quem o viu por cima do ombro.
    const fresh = await redis.set(`mfa:used:${user.id}:${step}`, '1', 'EX', 120, 'NX');
    return fresh ? 'totp' : null;
  }
  if (normRecovery(code).length !== 8) return null;
  const h = rcHash(user.id, code);
  if (!user.recoveryCodes.includes(h)) return null;
  // Remove de forma atômica: duas requisições simultâneas com o mesmo código não passam as duas.
  const n = await withSystem((tx) => tx.$executeRaw`UPDATE users SET "recoveryCodes" = array_remove("recoveryCodes", ${h}) WHERE id = ${user.id}::uuid AND ${h} = ANY("recoveryCodes")`);
  return n === 1 ? 'recovery' : null;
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
  const mfa = !!user.totpEnabledAt;
  const accessToken = await reply.jwtSign({ sub: user.id, tid: user.tenantId, role: user.role, name: user.name, mfa });
  return {
    refreshId: created.id,
    accessToken,
    user: { id: user.id, name: user.name, email: user.email, role: user.role, tenantId: user.tenantId, mustChangePassword: user.mustChangePassword, termsVersion: user.termsVersion ?? null, mfa, mfaRequired: mfaRequiredFor(user.role) },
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
      if (argon2.needsRehash(user.passwordHash, ARGON)) {
        const passwordHash = await argon2.hash(req.body.password, ARGON);
        await withSystem((tx) => tx.user.update({ where: { id: user.id }, data: { passwordHash } }));
      }
      if (user.totpEnabledAt && user.totpSecret) {
        // Senha certa ainda não abre sessão: pede o código do app. O contador de falhas da conta
        // só zera depois do 2º fator (quem tem só a senha continua sujeito à trava).
        const ticket = randomToken(32);
        await redis.set(ticketKey(ticket), JSON.stringify({ uid: user.id, email }), 'EX', MFA_TICKET_SEC);
        return { mfaRequired: true as const, ticket };
      }
      await clearAccountFailures(email);
      return finishLogin(req, reply, user, 'password');
    },
  );

  async function finishLogin(req: FastifyRequest, reply: FastifyReply, user: SessionUser, via: 'password' | 'totp' | 'recovery') {
    await withSystem(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await audit(tx, { tenantId: user.tenantId, actorType: 'USER', actorId: user.id, action: 'auth.login', entity: 'user', entityId: user.id, ip: req.ip, meta: { via } });
      if (via === 'recovery') {
        await audit(tx, { tenantId: user.tenantId, actorType: 'USER', actorId: user.id, action: 'auth.mfa_recovery_used', entity: 'user', entityId: user.id, ip: req.ip });
      }
    });
    const { refreshId: _id, ...session } = await issueSession(req, reply, user);
    return session;
  }

  /** 2ª etapa do login: código do app autenticador ou de recuperação. */
  app.post(
    '/login/2fa',
    {
      config: { rateLimit: { max: 15, timeWindow: '15 minutes' } },
      schema: { body: z.object({ ticket: z.string().min(20).max(100), code: z.string().min(6).max(20) }) },
    },
    async (req, reply) => {
      const key = ticketKey(req.body.ticket);
      const raw = await redis.get(key);
      if (!raw) throw unauthorized('A verificação expirou. Entre com a senha de novo.');
      const t = JSON.parse(raw) as { uid: string; email: string };
      const lockedFor = await accountLockedFor(t.email);
      if (lockedFor) {
        await redis.del(key);
        throw tooMany(`Muitas tentativas para esta conta. Tente de novo em ${Math.ceil(lockedFor / 60)} min.`);
      }
      const user = await withSystem((tx) => tx.user.findUnique({ where: { id: t.uid }, include: { tenant: { select: { status: true } } } }));
      if (!user || !user.active || user.tenant?.status === 'SUSPENDED' || !user.totpEnabledAt) {
        await redis.del(key);
        throw unauthorized('A verificação expirou. Entre com a senha de novo.');
      }
      const via = await checkSecondFactor(user, req.body.code);
      if (!via) {
        const tries = await redis.multi().incr(`${key}:n`).expire(`${key}:n`, MFA_TICKET_SEC).exec().then((r) => Number(r?.[0]?.[1] ?? MFA_MAX_TRIES));
        if (tries >= MFA_MAX_TRIES) await redis.del(key, `${key}:n`);
        const hit = await recordLoginFailure(t.email, req.ip);
        await withSystem(async (tx) => {
          await audit(tx, { tenantId: user.tenantId, actorType: 'USER', actorId: user.id, action: 'auth.mfa_failed', entity: 'user', entityId: user.id, ip: req.ip, meta: { email: maskEmail(t.email), tries, ua: req.headers['user-agent']?.slice(0, 160) ?? null } });
          if (hit.accountLocked) await audit(tx, { tenantId: user.tenantId, actorType: 'SYSTEM', action: 'auth.account_locked', entity: 'user', entityId: user.id, ip: req.ip, meta: { email: maskEmail(t.email), minutes: SEC.accountLockSec / 60 } });
          if (hit.ipBlocked) await audit(tx, { tenantId: null, actorType: 'SYSTEM', action: 'security.ip_auto_blocked', entity: 'ip', entityId: req.ip, ip: req.ip, meta: { reason: `${SEC.ipMaxFails} falhas de login em até 1 h`, minutes: SEC.ipAutoBlockSec / 60 } });
        });
        throw unauthorized(tries >= MFA_MAX_TRIES ? 'Muitos códigos errados. Entre com a senha de novo.' : 'Código inválido ou já usado.');
      }
      await redis.del(key, `${key}:n`);
      await clearAccountFailures(t.email);
      return finishLogin(req, reply, user, via);
    },
  );

  /* ----- Gerenciar a própria verificação em duas etapas ----- */
  app.get('/2fa', { preHandler: app.authenticate }, async (req) => {
    const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub }, select: { role: true, totpEnabledAt: true, recoveryCodes: true } }));
    return { enabled: !!u.totpEnabledAt, enabledAt: u.totpEnabledAt, recoveryLeft: u.totpEnabledAt ? u.recoveryCodes.length : 0, required: mfaRequiredFor(u.role) };
  });

  app.post('/2fa/setup', { preHandler: app.authenticate, config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (req) => {
    const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub }, select: { id: true, email: true, tenantId: true, totpEnabledAt: true } }));
    if (u.totpEnabledAt) throw badRequest('A verificação em duas etapas já está ativa.');
    const secret = newTotpSecret();
    // Segredo pendente fica cifrado no Redis por 10 min, até a pessoa provar que o app gera os códigos.
    await redis.set(setupKey(u.id), vault.enc(...totpAad(u), secret), 'EX', 600);
    return { secret, uri: otpauthUri(u.email, secret) };
  });

  app.post(
    '/2fa/enable',
    { preHandler: app.authenticate, config: { rateLimit: { max: 10, timeWindow: '15 minutes' } }, schema: { body: z.object({ code: z.string().regex(/^\d{6}$/, 'Digite os 6 números do app') }) } },
    async (req, reply) => {
      const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub } }));
      if (u.totpEnabledAt) throw badRequest('A verificação em duas etapas já está ativa.');
      const pending = await redis.get(setupKey(u.id));
      if (!pending) throw badRequest('O QR code expirou. Gere outro.');
      const step = verifyTotp(vault.dec(...totpAad(u), pending), req.body.code);
      if (step === null) throw badRequest('Código não confere. Veja se o horário do celular está automático e tente o código atual.');
      await redis.set(`mfa:used:${u.id}:${step}`, '1', 'EX', 120);
      const codes = newRecoveryCodes();
      const updated = await withSystem(async (tx) => {
        const r = await tx.user.update({ where: { id: u.id }, data: { totpSecret: pending, totpEnabledAt: new Date(), recoveryCodes: codes.map((c) => rcHash(u.id, c)) } });
        // Sessões abertas antes (só com senha) são encerradas; esta continua com uma sessão nova.
        await tx.refreshToken.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await audit(tx, { tenantId: u.tenantId, actorType: 'USER', actorId: u.id, action: 'auth.mfa_enabled', entity: 'user', entityId: u.id, ip: req.ip });
        return r;
      });
      await redis.del(setupKey(u.id));
      const { refreshId: _id, ...session } = await issueSession(req, reply, updated);
      return { ...session, recoveryCodes: codes };
    },
  );

  app.post(
    '/2fa/disable',
    { preHandler: app.authenticate, config: { rateLimit: { max: 5, timeWindow: '15 minutes' } }, schema: { body: z.object({ password: z.string().min(1).max(128), code: z.string().min(6).max(20) }) } },
    async (req, reply) => {
      const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub } }));
      if (mfaRequiredFor(u.role)) throw forbidden('Para administradores da plataforma a verificação em duas etapas é obrigatória.');
      if (!u.totpEnabledAt) throw badRequest('A verificação em duas etapas não está ativa.');
      if (!(await argon2.verify(u.passwordHash, req.body.password))) throw badRequest('Senha incorreta');
      if (!(await checkSecondFactor(u, req.body.code))) throw badRequest('Código inválido ou já usado.');
      const updated = await withSystem(async (tx) => {
        const r = await tx.user.update({ where: { id: u.id }, data: { totpSecret: null, totpEnabledAt: null, recoveryCodes: [] } });
        await tx.refreshToken.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
        await audit(tx, { tenantId: u.tenantId, actorType: 'USER', actorId: u.id, action: 'auth.mfa_disabled', entity: 'user', entityId: u.id, ip: req.ip });
        return r;
      });
      const { refreshId: _id, ...session } = await issueSession(req, reply, updated);
      return session;
    },
  );

  app.post(
    '/2fa/recovery-codes',
    { preHandler: app.authenticate, config: { rateLimit: { max: 5, timeWindow: '15 minutes' } }, schema: { body: z.object({ code: z.string().regex(/^\d{6}$/, 'Digite os 6 números do app') }) } },
    async (req) => {
      const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub } }));
      if (!u.totpEnabledAt || (await checkSecondFactor(u, req.body.code)) !== 'totp') throw badRequest('Código inválido ou já usado.');
      const codes = newRecoveryCodes();
      await withSystem(async (tx) => {
        await tx.user.update({ where: { id: u.id }, data: { recoveryCodes: codes.map((c) => rcHash(u.id, c)) } });
        await audit(tx, { tenantId: u.tenantId, actorType: 'USER', actorId: u.id, action: 'auth.mfa_recovery_regenerated', entity: 'user', entityId: u.id, ip: req.ip });
      });
      return { recoveryCodes: codes };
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
        select: { id: true, name: true, email: true, role: true, tenantId: true, mustChangePassword: true, termsVersion: true, totpEnabledAt: true, tenant: { select: { name: true, plan: true, status: true } } },
      }),
    );
    const { totpEnabledAt, ...rest } = u;
    return { ...rest, mfa: !!totpEnabledAt, mfaRequired: mfaRequiredFor(u.role) };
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
