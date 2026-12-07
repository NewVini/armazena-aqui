/**
 * Motor de configuração da defesa. Padrões seguros no código; o banco só sobrepõe (versionado).
 * Todo valor tem mínimo e máximo: o painel não aceita limite zero, faixa que bloqueia a internet
 * inteira nem tirar o 2FA do admin (ele nem existe aqui).
 */
import { isIP } from 'node:net';
import { z } from 'zod';

export const FAMILIES = {
  sqli: 'Injeção SQL', nosql: 'Injeção NoSQL', xss: 'Script malicioso (XSS)', rce: 'Comando do sistema', ssti: 'Injeção em template',
  jndi: 'Log4Shell (JNDI)', traversal: 'Fuga de pasta (../)', files: 'Arquivos do sistema', ssrf: 'Acesso à rede interna (SSRF)', xxe: 'XML malicioso (XXE)',
  deser: 'Desserialização', proto: 'Prototype pollution', crlf: 'Injeção de cabeçalho', nullbyte: 'Byte nulo', redirect: 'Redirecionamento externo',
  smuggling: 'Contrabando de requisição', trap: 'Iscas (/.env, /wp-admin…)', scanner: 'Ferramentas de ataque', method: 'Método não permitido', size: 'Tamanho e profundidade',
} as const;
export type Family = keyof typeof FAMILIES;
export const FAMILY_IDS = Object.keys(FAMILIES) as Family[];

export const modeSchema = z.enum(['off', 'observe', 'block']);
export type Mode = z.infer<typeof modeSchema>;

/** IP ou faixa. Faixas mais largas que /8 (IPv4) ou /32 (IPv6) não são aceitas: pegariam gente demais. */
export function validTarget(s: string): boolean {
  const [a, b, extra] = s.split('/');
  const v = isIP(a ?? '');
  if (!v || extra !== undefined) return false;
  if (b === undefined) return true;
  if (!/^\d{1,3}$/.test(b)) return false;
  return v === 4 ? +b >= 8 && +b <= 32 : +b >= 32 && +b <= 128;
}
export const targetSchema = z.string().trim().max(49).refine(validTarget, 'IP ou faixa inválida (mínimo /8 em IPv4, /32 em IPv6)');
const until = z.iso.datetime().nullable().default(null);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const strike = z.object({ count: int(1, 1000), windowMin: int(1, 1440) });
const text = (max: number) => z.string().trim().min(3).max(max);

export const customRuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,40}$/),
  name: text(80),
  mode: modeSchema,
  /** block = recusa a requisição; ban = recusa e bloqueia o IP. */
  action: z.enum(['block', 'ban']),
  when: z
    .object({
      methods: z.array(z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])).max(7).optional(),
      pathStarts: z.string().max(200).optional(),
      pathContains: z.string().min(3).max(200).optional(),
      uaContains: z.string().min(3).max(200).optional(),
      target: targetSchema.optional(),
      bodyContains: z.string().min(3).max(200).optional(),
    })
    .refine((w) => !!(w.pathContains || w.uaContains || w.target || w.bodyContains || (w.pathStarts && w.pathStarts.length >= 6)), 'Defina ao menos uma condição específica (só o método ou "/api" pegaria o site todo)'),
  until,
});
export type CustomRule = z.infer<typeof customRuleSchema>;

const families = z.object(Object.fromEntries(FAMILY_IDS.map((f) => [f, modeSchema])) as Record<Family, typeof modeSchema>);

export const configSchema = z.object({
  modules: z.object({ waf: z.boolean(), limits: z.boolean(), autoBlock: z.boolean(), overload: z.boolean() }),
  families,
  limits: z.object({ mode: modeSchema, ipPerMin: int(60, 10_000), subnetPerMin: int(200, 50_000), accountPerMin: int(60, 10_000), heavyPerMin: int(5, 500) }),
  sizes: z.object({ maxUrl: int(512, 8192), maxParams: int(10, 500), maxJsonDepth: int(4, 50) }),
  autoBlock: z.object({ mode: modeSchema, trap: strike, scanner: strike, injection: strike, limits: strike, ladderHours: z.array(int(1, 8760)).min(1).max(5) }),
  overload: z.object({ mode: modeSchema, anonymousMs: int(50, 2000), everyoneMs: int(200, 5000) }),
  login: z.object({ accountMaxFails: int(3, 50), accountLockMin: int(1, 1440), ipMaxFails: int(5, 200), ipBlockMin: int(5, 10_080) }),
  /** 2FA por perfil da loja. Admin da plataforma é sempre obrigatório (não é configurável). */
  identity: z.object({ mfaOwner: z.boolean(), mfaManager: z.boolean(), mfaAttendant: z.boolean() }),
  traps: z.array(z.string().trim().toLowerCase().startsWith('/').min(4).max(80)).max(100),
  protectedIps: z.array(z.object({ target: targetSchema, note: text(80), until })).max(50),
  exceptions: z.array(z.object({ family: z.enum(FAMILY_IDS as [Family, ...Family[]]), pathStarts: z.string().startsWith('/api/').min(8).max(200), note: text(120), until: z.iso.datetime() })).max(100),
  customRules: z.array(customRuleSchema).max(100),
});
export type SecConfig = z.infer<typeof configSchema>;

export const DEFAULTS: SecConfig = {
  modules: { waf: true, limits: true, autoBlock: true, overload: true },
  families: Object.fromEntries(FAMILY_IDS.map((f) => [f, 'observe'])) as Record<Family, Mode>,
  limits: { mode: 'observe', ipPerMin: 600, subnetPerMin: 3000, accountPerMin: 1200, heavyPerMin: 60 },
  sizes: { maxUrl: 2048, maxParams: 60, maxJsonDepth: 12 },
  autoBlock: { mode: 'observe', trap: { count: 1, windowMin: 10 }, scanner: { count: 1, windowMin: 10 }, injection: { count: 3, windowMin: 10 }, limits: { count: 5, windowMin: 10 }, ladderHours: [1, 24, 168, 720] },
  overload: { mode: 'observe', anonymousMs: 150, everyoneMs: 500 },
  login: { accountMaxFails: 10, accountLockMin: 15, ipMaxFails: 30, ipBlockMin: 60 },
  // Lojas entram só com senha (decisão do dono da plataforma em 07/12/2026). Admin: sempre obrigatório.
  identity: { mfaOwner: false, mfaManager: false, mfaAttendant: false },
  traps: [],
  protectedIps: [],
  exceptions: [],
  customRules: [],
};

/** Versões antigas ganham os campos novos com o padrão seguro antes de validar. */
export function parseConfig(raw: unknown): SecConfig {
  const merge = (d: unknown, v: unknown): unknown => {
    if (v === undefined) return d;
    if (d && v && typeof d === 'object' && typeof v === 'object' && !Array.isArray(d) && !Array.isArray(v)) {
      const out: Record<string, unknown> = { ...(v as object) };
      for (const k of Object.keys(d)) out[k] = merge((d as Record<string, unknown>)[k], (v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  return configSchema.parse(merge(DEFAULTS, raw));
}

export interface Change { path: string; before: unknown; after: unknown }
export function diff(a: unknown, b: unknown, path = ''): Change[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diff(a[k], b[k], path ? `${path}.${k}` : k));
  return [{ path, before: a ?? null, after: b ?? null }];
}

const RANK: Record<string, number> = { off: 0, observe: 1, block: 2 };
/** Mudança crítica (afrouxa a defesa ou mexe em quem é imune): exige o código do app de novo. */
export function criticalChanges(changes: Change[]): string[] {
  return changes
    .filter(({ path, before, after }) => {
      if (/^(protectedIps|exceptions)$/.test(path)) return true;
      if (/^(modules|identity)\./.test(path)) return after === false;
      if (typeof before === 'string' && typeof after === 'string' && before in RANK && after in RANK) return RANK[after]! < RANK[before]!;
      if (path === 'customRules') return (before as CustomRule[]).some((r) => r.mode === 'block' && (after as CustomRule[]).find((x) => x.id === r.id)?.mode !== 'block');
      return /^(login|limits|overload|autoBlock|sizes)\./.test(path) && typeof before === 'number' && typeof after === 'number' && after > before * 2;
    })
    .map((c) => c.path);
}
/** Regras que pulariam a observação (desligada → bloqueio). Regra própria é patch virtual: pode bloquear na hora. */
export const skippedObservation = (changes: Change[]) => changes.filter((c) => c.after === 'block' && c.before !== 'observe' && c.path !== 'customRules').map((c) => c.path);
