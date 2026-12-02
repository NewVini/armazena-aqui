import fp from 'fastify-plugin';
import jwt from '@fastify/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Role } from '@prisma/client';
import { env } from '../config/env.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { cached, redis } from '../lib/redis.js';
import { withSystem } from '../lib/db.js';
import { sessionCutKey } from '../lib/security.js';
import { checkAccount } from '../security/engine.js';

export interface AuthUser {
  sub: string;
  tid: string | null;
  role: Role;
  name: string;
  /** Sessão aberta com 2FA (conta com app autenticador ativo). */
  mfa?: boolean;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: AuthUser;
    user: AuthUser;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

/** Hierarquia: quem pode o mais pode o menos. */
const RANK: Record<Role, number> = { ATTENDANT: 1, MANAGER: 2, OWNER: 3, PLATFORM_ADMIN: 4 };
export const rankOf = (r: Role) => RANK[r];

export const revokedUserKey = (userId: string) => `revoked:user:${userId}`;

export default fp(async (app) => {
  await app.register(jwt, {
    secret: env.JWT_SECRET,
    sign: { expiresIn: env.ACCESS_TOKEN_TTL, algorithm: 'HS256', iss: 'armazene-aqui', aud: 'aq-web' },
    verify: { algorithms: ['HS256'], allowedIss: 'armazene-aqui', allowedAud: 'aq-web' },
  });

  app.decorate('authenticate', async (req: FastifyRequest) => {
    try {
      await req.jwtVerify();
    } catch {
      throw unauthorized('Sessão expirada. Entre novamente.');
    }
    // Usuário desativado perde acesso imediatamente (sem esperar o token expirar).
    // Sessões cortadas pelo painel de segurança ou por roubo de token: vale só para tokens emitidos antes do corte.
    const [revoked, cut] = await redis.mget(revokedUserKey(req.user.sub), sessionCutKey(req.user.sub)).catch(() => [null, null]);
    if (revoked) throw unauthorized('Acesso revogado');
    const iat = (req.user as AuthUser & { iat?: number }).iat ?? 0;
    // "<=": o iat do JWT é em segundos; um token emitido no mesmo segundo do corte também cai.
    if (cut && iat <= Number(cut)) throw unauthorized('Sessão encerrada por segurança. Entre novamente.');
    if (req.user.tid) {
      const status = await cached(`tenant:status:${req.user.tid}`, 60, () =>
        withSystem((tx) => tx.tenant.findUnique({ where: { id: req.user.tid! }, select: { status: true } })).then((t) => t?.status ?? null),
      );
      if (!status) throw unauthorized();
      if (status === 'SUSPENDED') throw forbidden('Loja suspensa. Fale com o suporte.');
    }
    checkAccount(req);
  });
});

/** preHandler: exige perfil mínimo. */
export function requireRole(min: Role) {
  return async (req: FastifyRequest) => {
    if (rankOf(req.user.role) < rankOf(min)) throw forbidden();
    // Painel da plataforma vê dados de todas as lojas: sem 2FA não entra, mesmo com a senha certa.
    if (min === 'PLATFORM_ADMIN' && env.MFA_ADMIN_REQUIRED && !req.user.mfa) {
      throw new AppError(403, 'MFA_REQUIRED', 'Ative a verificação em duas etapas para usar o painel da plataforma.');
    }
  };
}

/** Tenant obrigatório para rotas de loja. */
export function tenantOf(req: FastifyRequest): string {
  if (!req.user?.tid) throw forbidden('Esta ação exige uma loja');
  return req.user.tid;
}
