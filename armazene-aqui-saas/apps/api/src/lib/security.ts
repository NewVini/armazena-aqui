/**
 * Defesas ativas e telemetria de segurança (Redis).
 * - Bloqueio de IP (manual pelo painel ou automático): no banco, com cache em memória (security/engine.ts).
 * - Trava temporária de conta após falhas seguidas (vale também para e-mail inexistente: não revela se a conta existe).
 * - Corte de sessões: tokens de acesso emitidos antes do corte deixam de valer na hora.
 * - Contadores de eventos de alto volume (429, acessos bloqueados) ficam aqui e não na auditoria,
 *   para um ataque não conseguir encher o banco.
 * Falha do Redis nunca derruba a requisição (fail-open), exceto onde indicado.
 */
import { isIP } from 'node:net';
import { redis } from './redis.js';
import { sha256Hex } from './crypto.js';

export const SEC = {
  /** Falhas seguidas que travam a conta (por e-mail, de qualquer IP). */
  accountMaxFails: 10,
  accountLockSec: 15 * 60,
  /** Falhas de login de um mesmo IP que geram bloqueio automático. */
  ipMaxFails: 30,
  ipFailWindowSec: 60 * 60,
  ipAutoBlockSec: 60 * 60,
  /** Retenção dos contadores do painel. */
  statsTtlSec: 32 * 86_400,
};

const DAY = 86_400;
const hourId = (d = new Date()) => d.toISOString().slice(0, 13); // 2026-11-30T14 (UTC)
const dayId = (d = new Date()) => d.toISOString().slice(0, 10);
/** Dia no horário de Brasília (UTC-3, sem horário de verão desde 2019). */
export const brDay = (d = new Date()) => new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
const cutKey = (userId: string) => `sec:cut:${userId}`;
const acctKey = (email: string) => `sec:fail:acct:${sha256Hex(email).slice(0, 32)}`;
const ipFailKey = (ip: string) => `sec:fail:ip:${ip}`;

export type Counter = 'rate_limited' | 'blocked_hit' | 'account_locked_hit';

/** Soma um evento de alto volume no contador horário e no ranking diário de IPs. */
export async function bump(kind: Counter, ip: string) {
  try {
    const h = `sec:c:${hourId()}`;
    const z = `sec:ip:${kind}:${dayId()}`;
    await redis.multi().hincrby(h, kind, 1).expire(h, SEC.statsTtlSec).zincrby(z, 1, ip).expire(z, SEC.statsTtlSec).exec();
  } catch {
    /* telemetria não é crítica */
  }
}

/** Contadores agregados por dia dos últimos `days` dias. */
export async function counters(days: number): Promise<{ totals: Record<Counter, number>; byDay: Array<{ day: string } & Record<Counter, number>> }> {
  const now = Date.now();
  const hours: string[] = [];
  for (let i = 0; i < days * 24; i++) hours.push(hourId(new Date(now - i * 3_600_000)));
  const totals: Record<Counter, number> = { rate_limited: 0, blocked_hit: 0, account_locked_hit: 0 };
  const map = new Map<string, Record<Counter, number>>();
  try {
    const p = redis.pipeline();
    hours.forEach((h) => p.hgetall(`sec:c:${h}`));
    const res = (await p.exec()) ?? [];
    res.forEach(([, v], i) => {
      const day = brDay(new Date(`${hours[i]}:00:00Z`));
      const row = map.get(day) ?? { rate_limited: 0, blocked_hit: 0, account_locked_hit: 0 };
      for (const [k, n] of Object.entries((v ?? {}) as Record<string, string>)) {
        if (k in totals) {
          row[k as Counter] += Number(n);
          totals[k as Counter] += Number(n);
        }
      }
      map.set(day, row);
    });
  } catch {
    /* sem Redis: zeros */
  }
  const byDay = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = brDay(new Date(now - i * DAY * 1000));
    byDay.push({ day, ...(map.get(day) ?? { rate_limited: 0, blocked_hit: 0, account_locked_hit: 0 }) });
  }
  return { totals, byDay };
}

/** IPs que mais receberam 429 no período. */
export async function topLimitedIps(days: number, limit = 10) {
  try {
    const keys = Array.from({ length: days }, (_, i) => `sec:ip:rate_limited:${dayId(new Date(Date.now() - i * DAY * 1000))}`);
    const dest = `sec:tmp:${Math.random().toString(36).slice(2)}`;
    await redis.zunionstore(dest, keys.length, ...keys);
    const flat = await redis.zrevrange(dest, 0, limit - 1, 'WITHSCORES');
    await redis.del(dest);
    const out: Array<{ ip: string; count: number }> = [];
    for (let i = 0; i < flat.length; i += 2) out.push({ ip: flat[i]!, count: Number(flat[i + 1]) });
    return out;
  } catch {
    return [];
  }
}

/* ---------- Bloqueio de IP ---------- */

export const validIp = (ip: string) => isIP(ip) !== 0;

export interface BlockInfo {
  reason: string;
  by: string;
  auto: boolean;
  at: string;
}

export async function blockIp(ip: string, seconds: number, info: Omit<BlockInfo, 'at'>) {
  const { addBlock, isProtected } = await import('../security/engine.js');
  if (isProtected(ip)) return;
  await addBlock({ target: ip, reason: info.reason, by: info.by, auto: info.auto, until: new Date(Date.now() + seconds * 1000) });
}

export async function unblockIp(ip: string) {
  return (await import('../security/engine.js')).removeBlock(ip, 'painel');
}

export async function listBlocked(): Promise<Array<BlockInfo & { ip: string; expiresInSec: number }>> {
  const { listBlocks } = await import('../security/engine.js');
  return listBlocks().map((b) => ({ ip: b.target, reason: b.reason, by: b.by, auto: b.auto, at: b.createdAt.toISOString(), expiresInSec: b.until ? Math.max(0, Math.round((b.until.getTime() - Date.now()) / 1000)) : 10 * 365 * 86_400 }));
}

/* ---------- Login: trava de conta e bloqueio automático de IP ---------- */

/** Segundos restantes de trava da conta (0 = liberada). */
export async function accountLockedFor(email: string): Promise<number> {
  try {
    const [n, ttl] = await redis.multi().get(acctKey(email)).ttl(acctKey(email)).exec().then((r) => (r ?? []).map((x) => x[1]));
    return Number(n ?? 0) >= SEC.accountMaxFails ? Math.max(1, Number(ttl)) : 0;
  } catch {
    return 0;
  }
}

/**
 * Registra uma falha de login. Retorna o que a falha desencadeou:
 * `accountLocked` quando a conta acabou de travar, `ipBlocked` quando o IP acabou de ser bloqueado.
 */
export async function recordLoginFailure(email: string, ip: string): Promise<{ accountLocked: boolean; ipBlocked: boolean }> {
  try {
    const r = (await redis
      .multi()
      .incr(acctKey(email))
      .expire(acctKey(email), SEC.accountLockSec)
      .incr(ipFailKey(ip))
      .expire(ipFailKey(ip), SEC.ipFailWindowSec, 'NX')
      .exec()) ?? [];
    const acct = Number(r[0]?.[1] ?? 0);
    const ipFails = Number(r[2]?.[1] ?? 0);
    const ipBlocked = ipFails === SEC.ipMaxFails;
    if (ipBlocked) {
      await blockIp(ip, SEC.ipAutoBlockSec, { reason: `${SEC.ipMaxFails} falhas de login em até 1 h`, by: 'sistema', auto: true });
    }
    return { accountLocked: acct === SEC.accountMaxFails, ipBlocked };
  } catch {
    return { accountLocked: false, ipBlocked: false };
  }
}

export async function clearAccountFailures(email: string) {
  try {
    await redis.del(acctKey(email));
  } catch {
    /* ignora */
  }
}

/* ---------- Corte de sessões ---------- */

/** Invalida na hora todos os tokens de acesso já emitidos para o usuário. */
export async function cutSessions(userId: string, ttlSec = 2 * 60 * 60) {
  await redis.set(cutKey(userId), String(Math.floor(Date.now() / 1000)), 'EX', ttlSec);
}

export const sessionCutKey = cutKey;
