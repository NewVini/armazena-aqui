/** Central de defesa (só PLATFORM_ADMIN com 2FA; herda os hooks de admin.routes). Toda mudança é versionada e auditada. */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { withSystem } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import { validIp } from '../lib/security.js';
import { configSchema, criticalChanges, customRuleSchema, DEFAULTS, diff, FAMILIES, parseConfig, skippedObservation, targetSchema, type SecConfig } from '../security/config.js';
import { addBlock, configMeta, getConfig, isProtected, listBlocks, removeBlock, saveConfig, simulate, stats } from '../security/engine.js';
import { IpSet, normIp } from '../security/net.js';
import { scanBody, scanRequest } from '../security/rules.js';
import { checkSecondFactor } from './auth.routes.js';

const LABELS: Record<string, string> = { ...FAMILIES, limits: 'Excesso de requisições', overload: 'Sobrecarga', blocked: 'IP já bloqueado', custom: 'Regra própria', autoblock: 'Bloqueio automático' };
const reason = z.string().trim().min(5, 'Explique o motivo (mínimo 5 letras)').max(300);
const code = z.string().trim().max(20).optional();

async function stepUp(req: FastifyRequest, c: string | undefined, why: string[]) {
  if (!why.length) return;
  if (!c) throw new AppError(403, 'STEP_UP', 'Mudança crítica: digite um código novo do app autenticador.', { why });
  const u = await withSystem((tx) => tx.user.findUniqueOrThrow({ where: { id: req.user.sub } }));
  if ((await checkSecondFactor(u, c)) !== 'totp') {
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'auth.mfa_failed', entity: 'user', entityId: req.user.sub, ip: req.ip, meta: { via: 'step-up' } }));
    throw new AppError(403, 'STEP_UP', 'Código inválido ou já usado. Espere o próximo código do app.', { why });
  }
}
const me = (req: FastifyRequest) => ({ id: req.user.sub, name: req.user.name, ip: req.ip });
/** Confere a mudança inteira: versão base, observação pulada e itens críticos. */
async function guard(req: FastifyRequest, next: SecConfig, c: string | undefined) {
  const changes = diff(getConfig(), next);
  if (!changes.length) throw badRequest('Nada mudou.');
  const own = next.customRules.find((r) => r.mode === 'block' && r.when.target && new IpSet([r.when.target]).has(normIp(req.ip)));
  if (own) throw badRequest(`A regra "${own.name}" bloquearia o IP que você está usando agora.`);
  const skipped = skippedObservation(changes);
  const loosened = criticalChanges(changes);
  await stepUp(req, c, [...loosened, ...skipped.map((s) => `${s} (sem passar por observação)`)]);
  return { changes: changes.slice(0, 200), critical: loosened, skippedObservation: skipped };
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onSend', async (_req, reply) => void reply.header('cache-control', 'no-store'));

  app.get('/', async (req) => {
    const since = new Date(Date.now() - 86_400_000);
    const [byFamily, topIps, pending] = await withSystem((tx) =>
      Promise.all([
        tx.securityEvent.groupBy({ by: ['family', 'mode'], where: { at: { gte: since } }, _count: { _all: true } }),
        tx.securityEvent.groupBy({ by: ['ip'], where: { at: { gte: since }, family: { notIn: ['limits', 'overload'] } }, _count: { _all: true }, orderBy: { _count: { ip: 'desc' } }, take: 10 }),
        tx.securityConfig.findFirst({ orderBy: { version: 'desc' }, select: { version: true, author: true, reason: true, activatedAt: true, revertAt: true, confirmedAt: true, revertedAt: true } }),
      ]),
    );
    const hits = byFamily.reduce((n, r) => n + (['limits', 'overload', 'autoblock'].includes(r.family) ? 0 : r._count._all), 0);
    const s = stats();
    const last5 = s.minutes.slice(-5).reduce((n, m) => n + m.block + m.observe, 0);
    const level = last5 > 300 ? 'critico' : last5 > 60 ? 'ataque' : last5 > 10 || hits > 200 ? 'atencao' : 'normal';
    return { config: getConfig(), families: FAMILIES, meta: configMeta(), last: pending, stats: s, level, events24h: hits, byFamily: byFamily.map((r) => ({ family: r.family, mode: r.mode, count: r._count._all })), topIps: topIps.map((r) => ({ ip: r.ip, count: r._count._all })), blocks: listBlocks().slice(0, 300), myIp: normIp(req.ip) };
  });

  app.put('/config', { schema: { body: z.object({ config: configSchema, reason, baseVersion: z.number().int(), testMinutes: z.number().int().min(2).max(10).optional(), code }) } }, async (req) => {
    if (req.body.baseVersion !== configMeta().version) throw conflict('Outra pessoa mudou a configuração. Recarregue a página e refaça a mudança.');
    const extra = await guard(req, req.body.config, req.body.code);
    const version = await saveConfig(req.body.config, me(req), req.body.reason, { testMinutes: req.body.testMinutes, extra: JSON.parse(JSON.stringify(extra)) });
    return { version };
  });

  app.post('/confirm', { schema: { body: z.object({ version: z.number().int() }) } }, async (req) => {
    const r = await withSystem((tx) => tx.securityConfig.updateMany({ where: { version: req.body.version, confirmedAt: null, revertedAt: null }, data: { confirmedAt: new Date() } }));
    if (!r.count) throw conflict('Essa versão já foi confirmada ou revertida.');
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'security.config_confirmed', entity: 'security_config', entityId: String(req.body.version), ip: req.ip }));
    return { ok: true };
  });

  app.get('/versions', async () => withSystem((tx) => tx.securityConfig.findMany({ orderBy: { version: 'desc' }, take: 50, omit: { config: true } })));
  const one = async (v: number) => {
    if (v === 0) return DEFAULTS;
    const row = await withSystem((tx) => tx.securityConfig.findUnique({ where: { version: v } }));
    if (!row) throw notFound();
    return parseConfig(row.config);
  };
  app.get('/versions/:v', { schema: { params: z.object({ v: z.coerce.number().int().min(0) }) } }, async (req) => {
    const config = await one(req.params.v);
    return { config, changes: diff(getConfig(), config) };
  });
  app.post('/rollback', { schema: { body: z.object({ version: z.number().int().min(0), reason, code }) } }, async (req) => {
    const config = await one(req.body.version);
    const extra = await guard(req, config, req.body.code);
    return { version: await saveConfig(config, me(req), `Volta à versão ${req.body.version}: ${req.body.reason}`, { extra: JSON.parse(JSON.stringify(extra)) }) };
  });

  app.post('/simulate', { schema: { body: z.object({ rule: customRuleSchema }) } }, async (req) => simulate(req.body.rule));
  app.post('/test', { schema: { body: z.object({ method: z.string().max(10).default('GET'), url: z.string().max(4000).startsWith('/'), userAgent: z.string().max(400).default('Mozilla/5.0'), body: z.string().max(20_000).default('') }) } }, async (req) => {
    const { method, url, userAgent, body } = req.body;
    const c = getConfig();
    let parsed: unknown = body ? { texto: body } : null;
    try {
      if (body) parsed = JSON.parse(body);
    } catch {
      /* texto puro */
    }
    const hit = scanRequest({ method, url, headers: { 'user-agent': userAgent } }, { ...c.sizes, traps: c.traps, host: '' }) ?? scanBody(parsed, c.sizes.maxJsonDepth);
    return hit ? { ...hit, label: FAMILIES[hit.family], mode: c.families[hit.family] } : { family: null };
  });

  app.get('/events', { schema: { querystring: z.object({ family: z.string().max(20).optional(), ip: z.string().max(45).optional(), mode: z.enum(['observe', 'block']).optional(), before: z.string().regex(/^\d{1,19}$/).optional() }) } }, async (req) => {
    const { family, ip, mode, before } = req.query;
    const rows = await withSystem((tx) => tx.securityEvent.findMany({ where: { ...(family && { family }), ...(ip && { ip }), ...(mode && { mode }), ...(before && { id: { lt: BigInt(before) } }) }, orderBy: { id: 'desc' }, take: 51 }));
    return { items: rows.slice(0, 50).map((r) => ({ ...r, id: r.id.toString(), label: LABELS[r.family] ?? r.family })), nextBefore: rows.length > 50 ? rows[49]!.id.toString() : null };
  });

  app.get('/ip/:ip', { schema: { params: z.object({ ip: z.string().max(45) }) } }, async (req) => {
    if (!validIp(req.params.ip)) throw badRequest('IP inválido');
    const ip = normIp(req.params.ip);
    return withSystem(async (tx) => {
      const [byFamily, span, history, sessions] = await Promise.all([
        tx.securityEvent.groupBy({ by: ['family', 'mode'], where: { ip }, _count: { _all: true } }),
        tx.securityEvent.aggregate({ where: { ip }, _min: { at: true }, _max: { at: true } }),
        tx.securityBlock.findMany({ where: { target: ip }, orderBy: { createdAt: 'desc' }, take: 10 }),
        tx.refreshToken.findMany({ where: { ip }, distinct: ['userId'], select: { user: { select: { name: true, role: true, tenant: { select: { name: true } } } } }, take: 10 }),
      ]);
      return { ip, protected: isProtected(ip), first: span._min.at, last: span._max.at, byFamily: byFamily.map((r) => ({ family: r.family, label: LABELS[r.family] ?? r.family, mode: r.mode, count: r._count._all })), history, people: sessions.map((s) => ({ name: s.user.name, role: s.user.role, tenant: s.user.tenant?.name ?? 'Plataforma' })) };
    });
  });

  app.post('/blocks', { schema: { body: z.object({ target: targetSchema, hours: z.number().int().min(1).max(8760).nullable(), reason }) } }, async (req) => {
    const { target, hours } = req.body;
    if (new IpSet([target]).has(normIp(req.ip))) throw badRequest('Isso bloquearia o IP que você está usando agora.');
    if (getConfig().protectedIps.some((p) => p.target === target || (!p.target.includes('/') && new IpSet([target]).has(normIp(p.target))))) throw badRequest('Esse alvo inclui um IP protegido.');
    const b = await addBlock({ target, reason: req.body.reason, by: req.user.name, auto: false, until: hours ? new Date(Date.now() + hours * 3_600_000) : null });
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'security.ip_blocked', entity: 'ip', entityId: target, ip: req.ip, meta: { hours, reason: req.body.reason } }));
    return b;
  });
  app.post('/blocks/remove', { schema: { body: z.object({ target: targetSchema }) } }, async (req) => {
    if (!(await removeBlock(req.body.target, req.user.name))) throw notFound('Não está bloqueado');
    await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: 'security.ip_unblocked', entity: 'ip', entityId: req.body.target, ip: req.ip }));
    return { ok: true };
  });
};
export default routes;
