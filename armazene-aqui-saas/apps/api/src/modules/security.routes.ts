/**
 * Central de segurança (somente PLATFORM_ADMIN; herda os hooks de admin.routes).
 * Postura (verificações ao vivo do banco, da criptografia e da configuração), ataques detectados,
 * sessões ativas e ações de resposta a incidente (bloquear IP, encerrar sessões). Toda ação é auditada.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withSystem } from '../lib/db.js';
import { env, isProd } from '../config/env.js';
import { redis } from '../lib/redis.js';
import { vault } from '../lib/vault.js';
import { getObject } from '../lib/storage.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { isProtected } from '../security/engine.js';
import { blockIp, brDay, counters, cutSessions, listBlocked, SEC, topLimitedIps, unblockIp, validIp } from '../lib/security.js';

type Status = 'pass' | 'warn' | 'fail';
interface Check { id: string; group: string; label: string; status: Status; detail: string }

const TENANT_TABLES = ['branding', 'tenant_counters', 'users', 'sellers', 'price_entries', 'imei_checks', 'purchases', 'contract_templates', 'contracts', 'audit_logs', 'seller_documents', 'store_entities', 'tenants'];

const GROUPS = {
  auth: ['auth.login', 'auth.login_failed', 'auth.account_locked', 'auth.refresh_reuse_detected', 'auth.password_changed', 'auth.mfa_failed', 'auth.mfa_enabled', 'auth.mfa_disabled', 'auth.mfa_reset', 'auth.mfa_recovery_used', 'auth.mfa_recovery_regenerated', 'auth.password_reset_requested', 'auth.password_reset'],
  defense: ['security.ip_auto_blocked', 'security.ip_blocked', 'security.ip_unblocked', 'security.sessions_revoked', 'security.signup_bot_blocked', 'security.config_changed', 'security.config_confirmed'],
  data: ['contract.deleted', 'contract.edited', 'seller.pii_viewed', 'seller.document_viewed', 'contract.selfie_viewed', 'contract.pdf_downloaded', 'purchase.exported'],
  risk: ['contract.face_rejected', 'imei.blocked_detected'],
  admin: ['user.created', 'user.updated', 'tenant.created', 'tenant.updated', 'tenant.signup', 'platform.site_updated'],
} as const;
const HIGH = ['security.config_changed', 'auth.refresh_reuse_detected', 'auth.account_locked', 'auth.mfa_disabled', 'auth.mfa_reset', 'security.ip_auto_blocked', 'imei.blocked_detected'];
const MEDIUM = ['auth.login_failed', 'auth.password_reset', 'auth.mfa_failed', 'auth.mfa_recovery_used', 'contract.face_rejected', 'security.ip_blocked', 'security.sessions_revoked', 'security.signup_bot_blocked', 'purchase.exported', 'user.updated', 'tenant.updated', 'platform.site_updated'];
const ALL_ACTIONS = Object.values(GROUPS).flat();
const severity = (a: string) => (HIGH.includes(a) ? 'high' : MEDIUM.includes(a) ? 'medium' : 'low');

/** Formato do texto cifrado: versão.iv(96 bits).tag(128 bits).dados, em base64url. */
const CIPHER_RE = '^[A-Za-z0-9]{1,8}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]*$';
const IMAGE_MAGIC = [Buffer.from([0xff, 0xd8, 0xff]), Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('RIFF'), Buffer.from('%PDF')];

const routes: FastifyPluginAsyncZod = async (app) => {
  app.get('/overview', { schema: { querystring: z.object({ days: z.coerce.number().int().refine((d) => [1, 7, 30].includes(d)).default(7) }) } }, async (req) => {
    const days = req.query.days;
    const since = new Date(Date.now() - days * 86_400_000);
    const now = new Date();

    const db = await withSystem(async (tx) => {
      const [byAction, series, failIps, targeted, unknownEmail, sessionsAgg, sessionTop, rls, policies, roles, auditPriv, enc, hashes, tempPw, admins, unsealed, selfies, docs] = await Promise.all([
        tx.auditLog.groupBy({ by: ['action'], where: { createdAt: { gte: since }, action: { in: [...ALL_ACTIONS] } }, _count: { _all: true } }),
        tx.$queryRaw<Array<{ day: string; action: string; n: number }>>`
          SELECT to_char("createdAt" - interval '3 hours', 'YYYY-MM-DD') AS day, action, count(*)::int AS n
          FROM audit_logs WHERE "createdAt" >= ${since} AND action IN ('auth.login', 'auth.login_failed')
          GROUP BY 1, 2`,
        tx.auditLog.groupBy({ by: ['ip'], where: { action: 'auth.login_failed', createdAt: { gte: since }, ip: { not: null } }, _count: { _all: true }, _max: { createdAt: true }, orderBy: { _count: { ip: 'desc' } }, take: 10 }),
        tx.auditLog.groupBy({ by: ['entityId'], where: { action: 'auth.login_failed', createdAt: { gte: since }, entityId: { not: null } }, _count: { _all: true }, orderBy: { _count: { entityId: 'desc' } }, take: 8 }),
        tx.auditLog.count({ where: { action: 'auth.login_failed', createdAt: { gte: since }, entityId: null } }),
        tx.$queryRaw<Array<{ sessions: number; users: number }>>`
          SELECT count(*)::int AS sessions, count(DISTINCT "userId")::int AS users FROM refresh_tokens WHERE "revokedAt" IS NULL AND "expiresAt" > now()`,
        tx.refreshToken.groupBy({ by: ['userId'], where: { revokedAt: null, expiresAt: { gt: now } }, _count: { _all: true }, _max: { createdAt: true }, orderBy: { _count: { userId: 'desc' } }, take: 10 }),
        tx.$queryRaw<Array<{ relname: string; on: boolean; forced: boolean }>>`
          SELECT c.relname, c.relrowsecurity AS on, c.relforcerowsecurity AS forced FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname::text = ANY(${TENANT_TABLES})`,
        tx.$queryRaw<Array<{ tablename: string }>>`SELECT DISTINCT tablename FROM pg_policies WHERE schemaname = 'public'`,
        tx.$queryRaw<Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>>`
          SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('aq_app', 'aq_system')`,
        tx.$queryRaw<Array<{ mutable: boolean }>>`
          SELECT (has_table_privilege('aq_app', 'audit_logs', 'UPDATE') OR has_table_privilege('aq_app', 'audit_logs', 'DELETE')
               OR has_table_privilege('aq_system', 'audit_logs', 'UPDATE') OR has_table_privilege('aq_system', 'audit_logs', 'DELETE')) AS mutable`,
        tx.$queryRaw<Array<{ f: string; ver: string; n: number; bad: number }>>`
          SELECT f, split_part(v, '.', 1) AS ver, count(*)::int AS n, (count(*) FILTER (WHERE v !~ ${CIPHER_RE}))::int AS bad FROM (
            SELECT 'Vendedor · CPF' AS f, "cpfEnc" AS v FROM sellers
            UNION ALL SELECT 'Vendedor · RG', "rgEnc" FROM sellers WHERE "rgEnc" IS NOT NULL
            UNION ALL SELECT 'Vendedor · telefone', "phoneEnc" FROM sellers
            UNION ALL SELECT 'Vendedor · e-mail', "emailEnc" FROM sellers WHERE "emailEnc" IS NOT NULL
            UNION ALL SELECT 'Vendedor · endereço', "addressEnc" FROM sellers
            UNION ALL SELECT 'Contrato · texto', "textEnc" FROM contracts
            UNION ALL SELECT 'Loja · WhatsApp do responsável', "contactPhone" FROM tenants WHERE "contactPhone" IS NOT NULL
          ) x GROUP BY 1, 2 ORDER BY 1, 2`,
        tx.$queryRaw<Array<{ pw: number; cpf: number; rt: number; sign: number; sha: number }>>`
          SELECT
            (SELECT count(*) FROM users WHERE "passwordHash" NOT LIKE '$argon2id$%')::int AS pw,
            (SELECT count(*) FROM sellers WHERE "cpfHash" !~ '^[0-9a-f]{64}$')::int AS cpf,
            (SELECT count(*) FROM refresh_tokens WHERE "tokenHash" !~ '^[0-9a-f]{64}$')::int AS rt,
            (SELECT count(*) FROM contracts WHERE "signTokenHash" IS NOT NULL AND "signTokenHash" !~ '^[0-9a-f]{64}$')::int AS sign,
            (SELECT count(*) FROM contracts WHERE "textSha256" !~ '^[0-9a-f]{64}$')::int AS sha`,
        tx.user.count({ where: { mustChangePassword: true, active: true, createdAt: { lt: new Date(Date.now() - 7 * 86_400_000) } } }),
        tx.user.count({ where: { role: 'PLATFORM_ADMIN', active: true } }),
        tx.contract.count({ where: { status: 'SIGNED', evidenceSha256: null } }),
        tx.contract.findMany({ where: { selfieKey: { not: null } }, orderBy: { signedAt: 'desc' }, take: 3, select: { selfieKey: true } }),
        tx.sellerDocument.findMany({ orderBy: { createdAt: 'desc' }, take: 3, select: { storageKey: true } }),
      ]);
      const ids = [...new Set([...targeted.map((t) => t.entityId!), ...sessionTop.map((s) => s.userId)])];
      const users = ids.length
        ? await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, role: true, tenant: { select: { name: true } } } })
        : [];
      const lastSeen = sessionTop.length
        ? await tx.refreshToken.findMany({ where: { userId: { in: sessionTop.map((s) => s.userId) }, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, distinct: ['userId'], select: { userId: true, ip: true, userAgent: true, createdAt: true } })
        : [];
      return { byAction, series, failIps, targeted, unknownEmail, sessionsAgg: sessionsAgg[0] ?? { sessions: 0, users: 0 }, sessionTop, rls, policies, roles, auditPriv: auditPriv[0]?.mutable ?? true, enc, hashes: hashes[0]!, tempPw, admins, unsealed, selfies: [...selfies.map((x) => x.selfieKey!), ...docs.map((x) => x.storageKey)], users, lastSeen };
    });

    const [ctr, limitedIps, blocked, redisOk] = await Promise.all([
      counters(days),
      topLimitedIps(days),
      listBlocked(),
      redis.ping().then(() => true).catch(() => false),
    ]);

    // Selfies no storage: amostra das mais recentes. Precisam estar cifradas (nunca uma imagem legível).
    let selfieSampled = 0;
    let selfiePlain = 0;
    for (const s of db.selfies) {
      try {
        const buf = await getObject(s);
        selfieSampled++;
        const vlen = buf[0] ?? 0;
        const ver = buf.subarray(1, 1 + vlen).toString('utf8');
        const looksImage = IMAGE_MAGIC.some((m) => buf.subarray(0, m.length).equals(m));
        if (looksImage || !vault.keyVersions.includes(ver)) selfiePlain++;
      } catch {
        /* objeto ausente: não conta na amostra */
      }
    }

    const count = (a: string) => db.byAction.find((x) => x.action === a)?._count._all ?? 0;
    const userMap = new Map(db.users.map((u) => [u.id, u]));
    const blockedSet = new Set(blocked.map((b) => b.ip));

    /* ---------- Postura ---------- */
    const checks: Check[] = [];
    const add = (group: string, id: string, label: string, status: Status, detail: string) => checks.push({ id, group, label, status, detail });

    const rlsMap = new Map(db.rls.map((r) => [r.relname, r]));
    const policySet = new Set(db.policies.map((p) => p.tablename));
    const rlsMissing = TENANT_TABLES.filter((t) => !rlsMap.get(t)?.on || !rlsMap.get(t)?.forced || !policySet.has(t));
    add('Banco de dados', 'rls', 'Isolamento entre lojas (RLS forçada)', rlsMissing.length ? 'fail' : 'pass',
      rlsMissing.length ? `Sem RLS forçada ou sem política: ${rlsMissing.join(', ')}` : `${TENANT_TABLES.length} tabelas com Row Level Security forçada e política por loja`);
    const appRole = db.roles.find((r) => r.rolname === 'aq_app');
    add('Banco de dados', 'role', 'API usa papel sem privilégios de bypass', !appRole ? 'fail' : appRole.rolsuper || appRole.rolbypassrls ? 'fail' : 'pass',
      !appRole ? 'Papel aq_app não encontrado' : appRole.rolsuper || appRole.rolbypassrls ? 'aq_app é superusuário ou ignora RLS' : 'aq_app não é superusuário e não ignora RLS');
    add('Banco de dados', 'audit', 'Trilha de auditoria imutável', db.auditPriv ? 'fail' : 'pass',
      db.auditPriv ? 'A aplicação consegue alterar ou apagar registros de auditoria' : 'UPDATE, DELETE e TRUNCATE revogados para os papéis da aplicação');

    const encTotal = db.enc.reduce((a, r) => a + r.n, 0);
    const encBad = db.enc.reduce((a, r) => a + r.bad, 0);
    const encOld = db.enc.filter((r) => r.ver !== vault.activeKey).reduce((a, r) => a + r.n, 0);
    add('Criptografia', 'pii', 'Dados pessoais cifrados (AES-256-GCM)', encBad ? 'fail' : 'pass',
      encBad ? `${encBad} de ${encTotal} valores fora do formato cifrado` : `${encTotal} valores conferidos, todos no formato cifrado com IV e tag de autenticação`);
    add('Criptografia', 'rotation', 'Chave de dados atual', encOld ? 'warn' : 'pass',
      encOld ? `${encOld} valores ainda com chave antiga: rode a recifragem` : `Chave ativa ${vault.activeKey}; ${vault.keyVersions.length} versão(ões) carregada(s)`);
    add('Criptografia', 'selfie', 'Selfies e documentos cifrados no storage', selfiePlain ? 'fail' : selfieSampled ? 'pass' : 'warn',
      selfiePlain ? `${selfiePlain} de ${selfieSampled} selfies da amostra estão legíveis` : selfieSampled ? `${selfieSampled} arquivos mais recentes (selfies e documentos) conferidos: nenhum é legível` : 'Nenhuma selfie para conferir ainda');
    const h = db.hashes;
    add('Criptografia', 'hashes', 'Senhas, tokens e CPF só como hash', h.pw || h.cpf || h.rt || h.sign || h.sha ? 'fail' : 'pass',
      h.pw || h.cpf || h.rt || h.sign || h.sha
        ? `Fora do padrão: ${[h.pw && `${h.pw} senha(s) sem Argon2id`, h.cpf && `${h.cpf} índice(s) de CPF`, h.rt && `${h.rt} refresh token(s)`, h.sign && `${h.sign} link(s)`, h.sha && `${h.sha} hash(es) de contrato`].filter(Boolean).join(', ')}`
        : 'Senhas em Argon2id; refresh tokens, links e CPF guardados só como hash');
    add('Criptografia', 'evidence', 'Contratos assinados com evidência selada', db.unsealed ? 'fail' : 'pass',
      db.unsealed ? `${db.unsealed} contrato(s) assinado(s) sem hash de evidência` : 'Todo contrato assinado tem SHA-256 de texto, selfie, IP, horário e aparelho');

    add('Acesso', 'https', 'HTTPS no endereço público', env.PUBLIC_APP_URL.startsWith('https://') ? 'pass' : 'fail', env.PUBLIC_APP_URL);
    add('Acesso', 'proxy', 'IP do cliente não pode ser forjado', env.TRUST_PROXY === true ? 'fail' : 'pass',
      env.TRUST_PROXY === true ? 'TRUST_PROXY=true confia em qualquer X-Forwarded-For' : `API confia só no proxy interno (${String(env.TRUST_PROXY)} salto)`);
    add('Acesso', 'bruteforce', 'Defesa contra força bruta', redisOk ? 'pass' : 'fail',
      redisOk ? `Conta trava após ${SEC.accountMaxFails} erros; IP bloqueado após ${SEC.ipMaxFails} erros em 1 h` : 'Redis fora do ar: limites e bloqueios desligados');
    add('Acesso', 'mfa', 'Verificação em duas etapas (2FA) para administradores', 'warn', 'Ainda não disponível. Recomendado para Admin da plataforma e Proprietários.');
    add('Acesso', 'temp', 'Senhas temporárias pendentes', db.tempPw ? 'warn' : 'pass',
      db.tempPw ? `${db.tempPw} usuário(s) com senha temporária há mais de 7 dias` : 'Nenhuma senha temporária esquecida');
    add('Acesso', 'admins', 'Administradores da plataforma', db.admins > 3 ? 'warn' : 'pass', `${db.admins} conta(s) com acesso total`);

    add('Ambiente', 'env', 'Modo produção', isProd ? 'pass' : 'warn', isProd ? 'NODE_ENV=production' : `NODE_ENV=${env.NODE_ENV}`);
    const mock = [env.IMEI_PROVIDER === 'mock' && 'IMEI', env.FACE_PROVIDER === 'mock' && 'biometria'].filter(Boolean);
    add('Ambiente', 'providers', 'Provedores reais de IMEI e biometria', mock.length ? 'warn' : 'pass',
      mock.length ? `Simulação ativa: ${mock.join(' e ')}. A validação facial ainda não é real.` : 'Provedores HTTP configurados');

    const score = Math.round((checks.reduce((a, c) => a + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0) / checks.length) * 100);

    /* ---------- Séries e rankings ---------- */
    const series = ctr.byDay.map((d) => ({
      day: d.day,
      failed: db.series.find((s) => s.day === d.day && s.action === 'auth.login_failed')?.n ?? 0,
      ok: db.series.find((s) => s.day === d.day && s.action === 'auth.login')?.n ?? 0,
      limited: d.rate_limited + d.blocked_hit + d.account_locked_hit,
    }));

    const ipRows = new Map<string, { ip: string; failed: number; limited: number; lastAt: string | null }>();
    for (const r of db.failIps) ipRows.set(r.ip!, { ip: r.ip!, failed: r._count._all, limited: 0, lastAt: r._max.createdAt?.toISOString() ?? null });
    for (const r of limitedIps) {
      const row = ipRows.get(r.ip) ?? { ip: r.ip, failed: 0, limited: 0, lastAt: null };
      row.limited = r.count;
      ipRows.set(r.ip, row);
    }
    const topIps = [...ipRows.values()]
      .map((r) => ({ ...r, blocked: blockedSet.has(r.ip) }))
      .sort((a, b) => b.failed + b.limited - (a.failed + a.limited))
      .slice(0, 10);

    return {
      generatedAt: now.toISOString(),
      days,
      me: { ip: req.ip },
      posture: { score, checks },
      kpis: {
        failedLogins: count('auth.login_failed'),
        okLogins: count('auth.login'),
        lockedAccounts: count('auth.account_locked'),
        reuseDetected: count('auth.refresh_reuse_detected'),
        autoBlocked: count('security.ip_auto_blocked'),
        rateLimited: ctr.totals.rate_limited,
        blockedHits: ctr.totals.blocked_hit + ctr.totals.account_locked_hit,
        blockedNow: blocked.length,
        activeSessions: db.sessionsAgg.sessions,
        sessionUsers: db.sessionsAgg.users,
        piiAccess: GROUPS.data.reduce((a, x) => a + count(x), 0),
        faceRejected: count('contract.face_rejected'),
        imeiBlocked: count('imei.blocked_detected'),
        unknownEmail: db.unknownEmail,
      },
      series,
      topIps,
      targeted: db.targeted.map((t) => {
        const u = userMap.get(t.entityId!);
        return { userId: t.entityId!, name: u?.name ?? 'Usuário removido', email: u?.email ?? '', tenant: u?.tenant?.name ?? 'Plataforma', failed: t._count._all };
      }),
      blocked,
      sessions: db.sessionTop.map((s) => {
        const u = userMap.get(s.userId);
        const l = db.lastSeen.find((x) => x.userId === s.userId);
        return { userId: s.userId, name: u?.name ?? '—', email: u?.email ?? '', role: u?.role ?? null, tenant: u?.tenant?.name ?? 'Plataforma', count: s._count._all, lastIp: l?.ip ?? null, lastUa: l?.userAgent ?? null, lastAt: l?.createdAt.toISOString() ?? null };
      }),
      encryption: {
        activeKey: vault.activeKey,
        keyVersions: vault.keyVersions,
        fields: Object.values(
          db.enc.reduce<Record<string, { field: string; total: number; invalid: number; byVersion: Record<string, number> }>>((acc, r) => {
            const f = (acc[r.f] ??= { field: r.f, total: 0, invalid: 0, byVersion: {} });
            f.total += r.n;
            f.invalid += r.bad;
            f.byVersion[r.ver] = (f.byVersion[r.ver] ?? 0) + r.n;
            return acc;
          }, {}),
        ),
        selfies: { sampled: selfieSampled, plain: selfiePlain },
      },
      today: brDay(),
    };
  });

  app.get(
    '/events',
    {
      schema: {
        querystring: z.object({
          filter: z.enum(['alerts', 'auth', 'defense', 'data', 'risk', 'admin', 'all']).default('alerts'),
          before: z.string().regex(/^\d{1,19}$/).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(40),
        }),
      },
    },
    async (req) => {
      const { filter, before, limit } = req.query;
      const actions = filter === 'all' ? ALL_ACTIONS : filter === 'alerts' ? [...HIGH, ...MEDIUM] : [...GROUPS[filter]];
      return withSystem(async (tx) => {
        const rows = await tx.auditLog.findMany({
          where: { action: { in: actions }, ...(before && { id: { lt: BigInt(before) } }) },
          orderBy: { id: 'desc' },
          take: limit + 1,
        });
        const page = rows.slice(0, limit);
        const actorIds = [...new Set(page.filter((r) => r.actorType === 'USER' && r.actorId).map((r) => r.actorId!))];
        const tenantIds = [...new Set(page.map((r) => r.tenantId).filter(Boolean) as string[])];
        const [actors, tenants] = await Promise.all([
          actorIds.length ? tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } }) : [],
          tenantIds.length ? tx.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } }) : [],
        ]);
        const am = new Map(actors.map((a) => [a.id, a]));
        const tm = new Map(tenants.map((t) => [t.id, t.name]));
        return {
          items: page.map((r) => ({
            id: r.id.toString(),
            at: r.createdAt.toISOString(),
            action: r.action,
            severity: severity(r.action),
            ip: r.ip,
            actor: r.actorType === 'USER' && r.actorId ? (am.get(r.actorId)?.name ?? 'Usuário') : r.actorType === 'SIGNER' ? 'Cliente (assinatura)' : 'Sistema',
            tenant: r.tenantId ? (tm.get(r.tenantId) ?? '—') : 'Plataforma',
            entityId: r.entityId,
            meta: r.meta,
          })),
          nextBefore: rows.length > limit ? page[page.length - 1]!.id.toString() : null,
        };
      });
    },
  );

  app.post(
    '/blocked-ips',
    { schema: { body: z.object({ ip: z.string().trim().max(45), hours: z.number().int().min(1).max(24 * 90), reason: z.string().trim().min(3).max(200) }) } },
    async (req) => {
      const { ip, hours, reason } = req.body;
      if (!validIp(ip)) throw badRequest('IP inválido');
      if (isProtected(ip)) throw badRequest('Esse IP está na lista de protegidos.');
      if (ip === req.ip) throw badRequest('Esse é o IP que você está usando agora. Bloquear trancaria você fora.');
      await blockIp(ip, hours * 3600, { reason, by: req.user.name, auto: false });
      await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'security.ip_blocked', entity: 'ip', entityId: ip, ip: req.ip, meta: { hours, reason } }));
      return { ok: true };
    },
  );

  app.delete('/blocked-ips/:ip', { schema: { params: z.object({ ip: z.string().max(45) }) } }, async (req) => {
    if (!validIp(req.params.ip)) throw badRequest('IP inválido');
    if (!(await unblockIp(req.params.ip))) throw notFound('Esse IP não está bloqueado');
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'security.ip_unblocked', entity: 'ip', entityId: req.params.ip, ip: req.ip }));
    return { ok: true };
  });

  app.post('/users/:id/revoke-sessions', { schema: { params: z.object({ id: z.string().uuid() }) } }, async (req) => {
    const n = await withSystem(async (tx) => {
      const u = await tx.user.findUnique({ where: { id: req.params.id }, select: { id: true, tenantId: true, email: true } });
      if (!u) throw notFound('Usuário não encontrado');
      const r = await tx.refreshToken.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await audit(tx, { tenantId: u.tenantId, actorType: 'USER', actorId: req.user.sub, action: 'security.sessions_revoked', entity: 'user', entityId: u.id, ip: req.ip, meta: { sessions: r.count } });
      return r.count;
    });
    await cutSessions(req.params.id);
    return { ok: true, sessions: n, self: req.params.id === req.user.sub };
  });
};

export default routes;
