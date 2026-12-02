/**
 * Motor de defesa em tempo real. Tudo no caminho quente fica em memória (bloqueios, contadores,
 * configuração); o banco é lido a cada 5 s. Se a leitura falhar, vale a última versão boa.
 * SECURITY_SAFE_MODE=true (no .env) põe tudo em observação: saída de emergência de "fui trancado para fora".
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma, Role } from '@prisma/client';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { env } from '../config/env.js';
import { withSystem } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { scrubUrl } from '../lib/scrub.js';
import { AppError } from '../lib/errors.js';
import { bump, SEC } from '../lib/security.js';
import { DEFAULTS, parseConfig, type CustomRule, type Mode, type SecConfig } from './config.js';
import { IpSet, normIp, SlidingWindow, subnetOf } from './net.js';
import { normalize, scanBody, scanRequest, type Hit } from './rules.js';

const HOST = new URL(env.PUBLIC_APP_URL).host;
const MIN = 60_000;

/* ---------- Configuração ativa ---------- */
let cfg: SecConfig = DEFAULTS;
let meta = { version: 0, loadedAt: 0, error: null as string | null };
let protectedSet = new IpSet();
export const getConfig = () => cfg;
export const configMeta = () => ({ ...meta, safeMode: env.SECURITY_SAFE_MODE });

function apply(c: SecConfig, version: number) {
  cfg = c;
  meta = { version, loadedAt: Date.now(), error: null };
  const now = Date.now();
  protectedSet = new IpSet(c.protectedIps.filter((p) => !p.until || Date.parse(p.until) > now).map((p) => p.target));
  Object.assign(SEC, { accountMaxFails: c.login.accountMaxFails, accountLockSec: c.login.accountLockMin * 60, ipMaxFails: c.login.ipMaxFails, ipAutoBlockSec: c.login.ipBlockMin * 60 });
}
export const isProtected = (ip: string) => protectedSet.has(normIp(ip));

/** Grava uma versão nova e a ativa neste processo na hora (os outros leem em até 5 s). */
export async function saveConfig(config: SecConfig, by: { id: string | null; name: string; ip: string | null }, reason: string, o: { testMinutes?: number; extra?: Prisma.InputJsonObject } = {}) {
  const base = meta.version;
  const row = await withSystem(async (tx) => {
    const r = await tx.securityConfig.create({
      data: { baseVersion: base || null, config: config as unknown as Prisma.InputJsonValue, authorId: by.id, author: by.name, reason, ip: by.ip, revertAt: o.testMinutes ? new Date(Date.now() + o.testMinutes * MIN) : null, confirmedAt: o.testMinutes ? null : new Date() },
    });
    await audit(tx, { tenantId: null, actorType: by.id ? 'USER' : 'SYSTEM', actorId: by.id, action: 'security.config_changed', entity: 'security_config', entityId: String(r.version), ip: by.ip, meta: { reason, base, testMinutes: o.testMinutes ?? 0, ...o.extra } });
    return r;
  });
  apply(config, row.version);
  return row.version;
}

async function reload() {
  try {
    const { row, blocks } = await withSystem(async (tx) => ({
      row: await tx.securityConfig.findFirst({ orderBy: { version: 'desc' } }),
      blocks: await tx.securityBlock.findMany({ where: { removedAt: null, OR: [{ until: null }, { until: { gt: new Date() } }] }, orderBy: { createdAt: 'desc' }, take: 20_000 }),
    }));
    setBlocks(blocks);
    if (!row) return apply(DEFAULTS, 0);
    if (row.version !== meta.version || Date.now() - meta.loadedAt > MIN) apply(parseConfig(row.config), row.version);
    if (row.revertAt && !row.confirmedAt && !row.revertedAt && row.revertAt.getTime() < Date.now()) {
      // Só um processo reverte: o UPDATE condicional é a trava.
      const won = await withSystem((tx) => tx.securityConfig.updateMany({ where: { version: row.version, revertedAt: null, confirmedAt: null }, data: { revertedAt: new Date() } }));
      if (won.count === 1) {
        const prev = row.baseVersion ? await withSystem((tx) => tx.securityConfig.findUnique({ where: { version: row.baseVersion! } })) : null;
        await saveConfig(prev ? parseConfig(prev.config) : DEFAULTS, { id: null, name: 'Sistema', ip: null }, `Reversão automática: versão ${row.version} não foi confirmada`);
      }
    }
  } catch (e) {
    meta.error = String((e as Error).message ?? e).slice(0, 200);
  }
}

/* ---------- Bloqueios ---------- */
export interface Block { id: string; target: string; reason: string; by: string; auto: boolean; createdAt: Date; until: Date | null }
let blocks: Block[] = [];
let blockSet = new IpSet();
function setBlocks(b: Block[]) {
  blocks = b;
  blockSet = new IpSet(b.map((x) => x.target));
}
export const listBlocks = () => blocks.filter((b) => !b.until || b.until.getTime() > Date.now());
export function isIpBlocked(raw: string) {
  const ip = normIp(raw);
  if (env.SECURITY_SAFE_MODE || protectedSet.has(ip) || !blockSet.has(ip)) return false;
  return listBlocks().some((b) => new IpSet([b.target]).has(ip));
}
export async function addBlock(b: { target: string; reason: string; by: string; auto: boolean; until: Date | null }) {
  const row = await withSystem((tx) => tx.securityBlock.create({ data: { ...b, target: normIp(b.target) } }));
  setBlocks([row, ...blocks]);
  return row;
}
export async function removeBlock(target: string, by: string) {
  const r = await withSystem((tx) => tx.securityBlock.updateMany({ where: { target: normIp(target), removedAt: null, OR: [{ until: null }, { until: { gt: new Date() } }] }, data: { removedAt: new Date(), removedBy: by } }));
  setBlocks(blocks.filter((b) => b.target !== normIp(target)));
  return r.count > 0;
}

/* ---------- Eventos (amostrados) e medidas ---------- */
export interface Ev { at: Date; ip: string; family: string; rule: string; mode: string; method: string; path: string; ua: string | null; userId: string | null }
const buffer: Ev[] = [];
const sample = new SlidingWindow(20_000);
let dropped = 0;
let minuteCap = { m: 0, n: 0 };
const traffic = new Map<number, { req: number; block: number; observe: number }>();
const recent: Array<{ at: number; ip: string; method: string; path: string; ua: string }> = [];
let recentAt = 0;
const lat = new Float64Array(2000);
let latN = 0;
const loop = monitorEventLoopDelay({ resolution: 20 });
let lag = 0;

function tick(kind: 'req' | 'block' | 'observe') {
  const m = Math.floor(Date.now() / MIN);
  let t = traffic.get(m);
  if (!t) {
    traffic.set(m, (t = { req: 0, block: 0, observe: 0 }));
    for (const k of traffic.keys()) if (k < m - 60) traffic.delete(k);
  }
  t[kind]++;
}
function record(req: FastifyRequest, hit: { family: string; rule: string }, mode: Mode) {
  tick(mode === 'block' ? 'block' : 'observe');
  const ip = normIp(req.ip);
  const m = Math.floor(Date.now() / MIN);
  if (minuteCap.m !== m) minuteCap = { m, n: 0 };
  if (sample.hit(`${ip}|${hit.family}|${mode}`, MIN) > 5 || ++minuteCap.n > 600) return void dropped++;
  const url = originalUrl(req);
  buffer.push({ at: new Date(), ip, family: hit.family, rule: hit.rule.slice(0, 60), mode, method: req.method.slice(0, 10), path: scrubUrl(url).split('?')[0]!.replace(/[^\x20-\x7e]/g, '?').slice(0, 200), ua: req.headers['user-agent']?.replace(/[^\x20-\x7e]/g, '?').slice(0, 160) ?? null, userId: (req.user as { sub?: string } | undefined)?.sub ?? null });
  if (buffer.length > 2000) buffer.splice(0, buffer.length - 2000);
}
async function flush() {
  if (!buffer.length) return;
  const batch = buffer.splice(0, 500);
  await withSystem((tx) => tx.securityEvent.createMany({ data: batch })).catch(() => void (dropped += batch.length));
}

export function stats() {
  const n = Math.min(latN, lat.length);
  const s = Array.from(lat.subarray(0, n)).sort((a, b) => a - b);
  const m = Math.floor(Date.now() / MIN);
  return {
    wafMs: { avg: n ? s.reduce((a, b) => a + b, 0) / n : 0, p99: n ? s[Math.min(n - 1, Math.floor(n * 0.99))]! : 0, samples: n },
    loopLagMs: lag,
    droppedEvents: dropped,
    minutes: Array.from({ length: 60 }, (_, i) => ({ minute: (m - 59 + i) * MIN, ...(traffic.get(m - 59 + i) ?? { req: 0, block: 0, observe: 0 }) })),
  };
}

/* ---------- Regras próprias ---------- */
/** Nas iscas servidas pelo nginx o endereço tentado vem no cabeçalho que só o nginx preenche. */
const originalUrl = (req: FastifyRequest) => (req.url.startsWith('/api/_trap') && typeof req.headers['x-original-uri'] === 'string' ? req.headers['x-original-uri'] : req.url);

export function matchRule(r: CustomRule, x: { ip: string; method: string; path: string; ua: string; body?: string }): boolean {
  const w = r.when;
  const p = normalize(x.path);
  return (
    (!w.methods?.length || w.methods.includes(x.method as 'GET')) &&
    (!w.pathStarts || p.startsWith(w.pathStarts.toLowerCase())) &&
    (!w.pathContains || p.includes(w.pathContains.toLowerCase())) &&
    (!w.uaContains || x.ua.toLowerCase().includes(w.uaContains.toLowerCase())) &&
    (!w.target || new IpSet([w.target]).has(x.ip)) &&
    (!w.bodyContains || (x.body !== undefined && x.body.toLowerCase().includes(w.bodyContains.toLowerCase())))
  );
}
/** Quantas das últimas requisições reais (até 5.000, em memória) a regra teria atingido. */
export function simulate(r: CustomRule) {
  const hits = recent.filter((x) => matchRule(r, x));
  return { total: recent.length, hits: hits.length, sample: hits.slice(-8).map(({ method, path, ip }) => ({ method, path, ip })), since: recent.length ? Math.min(...recent.map((x) => x.at)) : null };
}

/* ---------- Decisão ---------- */
const eff = (m: Mode): Mode => (m === 'block' && env.SECURITY_SAFE_MODE ? 'observe' : m);
const win = new SlidingWindow();
const strikes = new SlidingWindow(20_000);
const INJECTION = new Set(['sqli', 'nosql', 'xss', 'rce', 'ssti', 'jndi', 'traversal', 'files', 'ssrf', 'xxe', 'deser', 'proto', 'crlf', 'nullbyte', 'smuggling']);

async function strike(req: FastifyRequest, family: string, blocking: boolean, force = false) {
  const ip = normIp(req.ip);
  if (!cfg.modules.autoBlock || protectedSet.has(ip)) return;
  const kind = family === 'trap' || family === 'scanner' || family === 'limits' ? family : INJECTION.has(family) ? 'injection' : null;
  if (!kind && !force) return;
  const rule = kind ? cfg.autoBlock[kind] : { count: 1, windowMin: 1 };
  const n = strikes.hit(`${ip}|${kind ?? 'rule'}`, rule.windowMin * MIN);
  if (!force && n < rule.count) return;
  const mode = force ? eff('block') : eff(cfg.autoBlock.mode);
  // Só bloqueia o IP se a própria regra já saiu da observação.
  if (mode !== 'block' || !blocking) {
    if (mode !== 'off') record(req, { family: 'autoblock', rule: `bloquearia: ${kind ?? 'regra'}` }, 'observe');
    return;
  }
  if (isIpBlocked(ip)) return;
  const past = await withSystem((tx) => tx.securityBlock.count({ where: { target: ip, auto: true, createdAt: { gt: new Date(Date.now() - 90 * 86_400_000) } } })).catch(() => 0);
  const ladder = cfg.autoBlock.ladderHours;
  const hours = ladder[Math.min(past, ladder.length - 1)]!;
  const reason = `${kind === 'trap' ? 'Mexeu em isca' : kind === 'scanner' ? 'Ferramenta de ataque' : kind === 'injection' ? 'Tentativas de invasão' : kind === 'limits' ? 'Excesso de requisições' : 'Regra própria'} (${family}), ${past + 1}ª vez`;
  await addBlock({ target: ip, reason, by: 'sistema', auto: true, until: new Date(Date.now() + hours * 3_600_000) }).catch(() => undefined);
  await withSystem((tx) => audit(tx, { tenantId: null, actorType: 'SYSTEM', action: 'security.ip_auto_blocked', entity: 'ip', entityId: ip, ip, meta: { reason, minutes: hours * 60 } })).catch(() => undefined);
}

function refuse(req: FastifyRequest, reply: FastifyReply, status: 403 | 429 | 503, code: string, message: string) {
  if (status !== 403) reply.header('retry-after', '30');
  return reply.status(status).send({ code, message, ref: req.id });
}
const excepted = (hit: Hit, path: string) => cfg.exceptions.some((e) => e.family === hit.family && path.startsWith(e.pathStarts) && Date.parse(e.until) > Date.now());
const HEAVY = /^\/api\/(?:reports|contracts\/[^/]+\/pdf|sellers\/documents|purchases\/export|public\/sign\/[^/]+\/(?:selfie|complete))/;

async function enforce(req: FastifyRequest, reply: FastifyReply, hit: Hit, mode: Mode) {
  record(req, hit, mode);
  await strike(req, hit.family, mode === 'block');
  if (mode === 'block') return refuse(req, reply, 403, 'BLOCKED', 'Requisição recusada por segurança. Se for engano, fale com o suporte e informe o código.');
}

export const exempt = (url: string) => url === '/api/health' || url.startsWith('/api/public/billing/mercadopago');

async function onRequest(req: FastifyRequest, reply: FastifyReply) {
  if (req.url === '/api/health') return;
  tick('req');
  const ip = normIp(req.ip);
  const path = originalUrl(req);
  if (isIpBlocked(ip)) {
    record(req, { family: 'blocked', rule: 'IP bloqueado' }, 'block');
    void bump('blocked_hit', ip);
    return refuse(req, reply, 403, 'IP_BLOCKED', 'Acesso bloqueado por segurança. Fale com o suporte.');
  }
  if (cfg.modules.overload && cfg.overload.mode !== 'off' && !exempt(req.url)) {
    const anon = !req.headers.authorization;
    if (lag > cfg.overload.everyoneMs || (anon && lag > cfg.overload.anonymousMs)) {
      const mode = eff(cfg.overload.mode);
      record(req, { family: 'overload', rule: anon ? 'anônimos' : 'todos' }, mode);
      if (mode === 'block') return refuse(req, reply, 503, 'OVERLOAD', 'Sistema sob carga alta. Tente de novo em instantes.');
    }
  }
  if (cfg.modules.limits && cfg.limits.mode !== 'off' && !protectedSet.has(ip) && !exempt(req.url)) {
    const heavy = HEAVY.test(req.url);
    const over = win.hit(`ip|${ip}`, MIN) > cfg.limits.ipPerMin ? 'por IP' : win.hit(`net|${subnetOf(ip)}`, MIN) > cfg.limits.subnetPerMin ? 'por sub-rede' : heavy && win.hit(`heavy|${ip}`, MIN) > cfg.limits.heavyPerMin ? 'rota pesada' : null;
    if (over && (await overLimit(req, reply, over))) return reply;
  }
  const t0 = performance.now();
  const hit = cfg.modules.waf ? scanRequest({ method: req.method, url: path, headers: req.headers }, { ...cfg.sizes, traps: cfg.traps, host: HOST }) : null;
  lat[latN++ % lat.length] = performance.now() - t0;
  if (recentAt >= 5000) recentAt = 0;
  recent[recentAt++] = { at: Date.now(), ip, method: req.method, path: scrubUrl(path).split('?')[0]!.slice(0, 200), ua: String(req.headers['user-agent'] ?? '').slice(0, 160) };
  if (hit) {
    const mode = eff(cfg.families[hit.family]);
    if (mode !== 'off' && !excepted(hit, path)) {
      await enforce(req, reply, hit, mode);
      if (reply.sent) return reply;
    }
  }
  return customRules(req, reply, false);
}

async function customRules(req: FastifyRequest, reply: FastifyReply, withBody: boolean) {
  const now = Date.now();
  for (const r of cfg.customRules) {
    if (r.mode === 'off' || !!r.when.bodyContains !== withBody || (r.until && Date.parse(r.until) < now)) continue;
    const body = withBody && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? JSON.stringify(req.body).slice(0, 65_536) : undefined;
    if (!matchRule(r, { ip: normIp(req.ip), method: req.method, path: originalUrl(req).split('?')[0]!, ua: String(req.headers['user-agent'] ?? ''), body })) continue;
    const mode = eff(r.mode);
    record(req, { family: 'custom', rule: r.name }, mode);
    if (mode !== 'block') continue;
    if (r.action === 'ban') await strike(req, 'custom', true, true);
    return refuse(req, reply, 403, 'BLOCKED', 'Requisição recusada por segurança. Se for engano, fale com o suporte e informe o código.');
  }
}

async function overLimit(req: FastifyRequest, reply: FastifyReply, rule: string) {
  const mode = eff(cfg.limits.mode);
  record(req, { family: 'limits', rule }, mode);
  // Conta um excesso por janela (não um por requisição): senão o primeiro minuto já bloquearia o IP.
  if (win.hit(`over|${normIp(req.ip)}`, MIN) === 1) await strike(req, 'limits', mode === 'block');
  if (mode !== 'block') return false;
  refuse(req, reply, 429, 'RATE_LIMIT', 'Muitas requisições. Aguarde um pouco.');
  return true;
}

async function preValidation(req: FastifyRequest, reply: FastifyReply) {
  if (!cfg.modules.waf || !req.body) return;
  const t0 = performance.now();
  const hit = scanBody(req.body, cfg.sizes.maxJsonDepth);
  lat[latN++ % lat.length] = performance.now() - t0;
  // O editor de regras e de textos do próprio admin guarda padrões de ataque como dado.
  if (hit && !req.url.startsWith('/api/admin/defense')) {
    const mode = eff(cfg.families[hit.family]);
    if (mode !== 'off' && !excepted(hit, req.url)) {
      await enforce(req, reply, hit, mode);
      if (reply.sent) return reply;
    }
  }
  return customRules(req, reply, true);
}

/* ---------- Identidade ---------- */
export const mfaRequired = (role: Role) =>
  role === 'PLATFORM_ADMIN' ? env.MFA_ADMIN_REQUIRED : role === 'OWNER' ? cfg.identity.mfaOwner : role === 'MANAGER' ? cfg.identity.mfaManager : cfg.identity.mfaAttendant;

/** Depois de autenticar: limite por conta e 2FA obrigatório (as rotas /api/auth ficam livres para a pessoa ativar). */
export function checkAccount(req: FastifyRequest) {
  const u = req.user;
  if (cfg.modules.limits && cfg.limits.mode !== 'off' && win.hit(`acc|${u.sub}`, MIN) > cfg.limits.accountPerMin) {
    const mode = eff(cfg.limits.mode);
    record(req, { family: 'limits', rule: 'por conta' }, mode);
    if (mode === 'block') throw new AppError(429, 'RATE_LIMIT', 'Muitas requisições. Aguarde um pouco.');
  }
  if (mfaRequired(u.role) && !u.mfa && !req.url.startsWith('/api/auth/')) {
    throw new AppError(403, 'MFA_REQUIRED', 'Ative a verificação em duas etapas para continuar.');
  }
}

/* ---------- Ciclo de vida ---------- */
export async function startEngine(app: FastifyInstance) {
  await reload();
  // Aquece as regras: sem isso as primeiras requisições depois de subir pagam a compilação das expressões.
  for (let i = 0; i < 400; i++) {
    scanRequest({ method: 'GET', url: `/api/sellers?q=Jo%C3%A3o%20${i}&page=1`, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', referer: 'https://contratosalvo.com/' } }, { ...DEFAULTS.sizes, traps: [], host: HOST });
    scanBody({ name: `Maria ${i}`, address: 'Av. Santos Dumont, 1500', items: [{ a: 'x' }] }, 12);
  }
  loop.enable();
  const timers = [
    setInterval(() => void reload(), 5000),
    setInterval(() => void flush(), 2000),
    setInterval(() => {
      lag = Math.max(0, loop.mean / 1e6 - 20);
      loop.reset();
    }, 1000),
    setInterval(() => void withSystem((tx) => tx.securityEvent.deleteMany({ where: { at: { lt: new Date(Date.now() - 90 * 86_400_000) } } })).catch(() => undefined), 6 * 3_600_000),
  ];
  timers.forEach((t) => t.unref());
  app.addHook('onRequest', onRequest);
  app.addHook('preValidation', preValidation);
  app.addHook('onClose', async () => {
    timers.forEach(clearInterval);
    await flush();
  });
}
