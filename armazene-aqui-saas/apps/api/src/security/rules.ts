/**
 * Regras do firewall de aplicação (famílias no estilo OWASP CRS). Todas com repetição limitada e
 * entrada cortada em 8 KB: o tempo é linear (coberto por teste com entradas hostis).
 */
import type { Family } from './config.js';

export interface Hit { family: Family; rule: string }
const MAX = 8192;

const pct = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
};
/** Decodifica até 3 vezes, normaliza unicode (largura total), caixa, barras e comentários SQL. */
export function normalize(input: string): string {
  let s = input.slice(0, MAX);
  for (let i = 0; i < 3 && s.includes('%'); i++) {
    const n = pct(s.replace(/%u00([0-9a-f]{2})/gi, '%$1'));
    if (n === s) break;
    s = n;
  }
  s = s.normalize('NFKC').toLowerCase().replace(/\\/g, '/');
  for (let i = s.indexOf('/*'), n = 0; i >= 0 && n < 50; i = s.indexOf('/*', i), n++) {
    const e = s.indexOf('*/', i + 2);
    if (e < 0) break;
    s = `${s.slice(0, i)} ${s.slice(e + 2)}`;
  }
  return s.replace(/[\t\f\v  ]+/g, ' ');
}

type R = [Family, string, RegExp];
const VALUE: R[] = [
  ['sqli', 'tautologia', /(?:['")]|\b\d{1,10}) ?(?:\b(?:or|and)\b|\|\||&&) ?\(?(?:'[^']{0,30}'|"[^"]{0,30}"|\d{1,10}) ?(?:=|<|>|like\b|is\b)/],
  ['sqli', 'tautologia', /['"] ?(?:or|and) ?['"(]?\w{0,20}['"]? ?(?:=|like\b)/],
  ['sqli', 'union select', /\bunion\b[\s(]{1,5}(?:(?:all|distinct)\s{1,5})?select\b/],
  ['sqli', 'subconsulta', /\(\s?select\b.{1,120}\bfrom\b/],
  ['sqli', 'comando empilhado', /; ?(?:drop|alter|truncate|delete|insert|update|create|exec|shutdown)\s{1,5}(?:table|from|into|database|schema|user|procedure|\w{1,30}\s{1,5}set)\b/],
  ['sqli', 'função de tempo/erro', /\b(?:sleep|benchmark|pg_sleep|extractvalue|updatexml|load_file|xp_cmdshell|receive_message)\s?\(|\bwaitfor\s{1,5}delay\b/],
  ['sqli', 'catálogo', /\b(?:information_schema|pg_catalog|pg_shadow|sqlite_master|sysobjects)\b/],
  ['sqli', 'comentário', /\w['"] ?(?:--|#)(?:\s|$)|['"] ?;--/],
  ['xss', 'tag perigosa', /<\s{0,5}\/?(?:script|iframe|object|embed|svg|math|base|meta|link|form|img|video|audio|body|details)\b/],
  ['xss', 'evento', /[\s"'/<]on(?:error|load|click|mouse\w{1,10}|focus\w{0,3}|toggle|begin|pointer\w{1,10}|animation\w{1,10}|key\w{1,6}|submit|blur)\s{0,5}=/],
  ['xss', 'javascript:', /\b(?:java|vb)\s{0,3}script\s{0,5}:|\bdata:text\/html/],
  ['xss', 'dom', /\bdocument\s?\.\s?(?:cookie|domain|write|location)|\bsrcdoc\s?=/],
  ['traversal', '../', /(?:^|[/=&?])\.\.(?:[/;]|$)|\.{2,4}\/{1,3}\.{2}/],
  ['files', 'arquivo do sistema', /\/(?:etc\/(?:passwd|shadow|group|hosts)|proc\/(?:self|version|cpuinfo|\d{1,7})|var\/log\/|root\/\.)|\bwin\.ini\b|\bboot\.ini\b/],
  ['files', 'wrapper', /\b(?:php|file|phar|expect|glob|zip):\/\//],
  ['rce', 'comando', /(?:[;|&\n`]|\$\() ?(?:cat [/.]|wget |curl |nc -|ncat |bash\b|powershell\b|cmd\.exe|python3? -|perl -|rm -|chmod |uname\b|whoami\b|ping -|\/bin\/)/],
  ['rce', 'substituição', /(?:\$\(|`) ?(?:id|ls|sh|pwd|env|sleep \d{1,5})\b|[;|&] ?(?:id|ls|sh|pwd) ?(?:$|[;|&#])/],
  ['ssti', 'expressão', /\{\{ ?\d{1,10} ?[*+-] ?['\d]|\$\{ ?\d{1,10} ?[*+-]|<%=? ?\d|#\{ ?\d{1,10} ?\*|\{\{[^}]{0,60}(?:__class__|constructor|self\.|request\.|config\b)/],
  ['jndi', 'lookup', /\$\{\s?(?:jndi|lower|upper|env|sys|::-|java)/],
  ['ssrf', 'rede interna', /\b(?:https?|ftp|gopher|dict|tftp|ldap):\/\/(?:[^\s/@]{0,60}@)?(?:localhost|127\.|10\.\d|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|0x7f|2130706433|\[(?:::1|fd|fe80|::ffff)|metadata\.google|[a-z0-9-]{1,40}\.internal\b)/],
  ['ssrf', 'protocolo', /\b(?:gopher|dict|tftp|ldaps?):\/\//],
  ['xxe', 'doctype/entity', /<!(?:doctype\s{1,5}\w{1,30}\s{0,5}[[s]|entity\b)/],
  ['deser', 'objeto serializado', /^ro0ab|^aced0005|\bo:\d{1,4}:"[a-z_/]{1,60}":\d|__reduce__|^\$type$/],
  ['proto', 'prototype', /__proto__|\bconstructor\s?(?:\[|\.)\s?['"]?prototype/],
  ['nosql', 'operador', /\[ ?\$(?:ne|gte?|lte?|n?in|regex|where|exists|n?or|and|not|expr) ?\]|^\$(?:ne|gte?|lte?|n?in|regex|where|exists|n?or|and|not|expr|function)$/],
  ['nullbyte', 'byte nulo', /\0/],
];
const URL_ONLY: R[] = [['crlf', 'quebra de linha', /[\r\n]\s{0,5}(?:set-cookie|location|content-(?:type|length)|http\/\d|x-[a-z-]{1,20})/]];
const REDIRECT = /^(?:next|url|redirect(?:_?ur[il])?|return(?:_?to|_?url)?|dest(?:ination)?|continue|goto|callback)$/;
const TRAP = /\/\.(?:env|git|svn|hg|aws|ssh|docker|htaccess|htpasswd|ds_store|vscode|idea|npmrc|bash_history)|\/wp-(?:admin|login|content|includes|config|json)|\/xmlrpc\.php|\/(?:phpmyadmin|pma|adminer|cgi-bin|actuator|server-status|solr|jenkins|hudson|console\/login|vendor\/phpunit|boaform|hnap1|owa\/auth)\b|\.(?:php\d?|phtml|aspx?|jspx?|cgi|bak|old|orig|sql|swp|pem|ppk|tar\.gz)$/;
const SCANNER = /sqlmap|nikto|nuclei|ffuf|gobuster|dirbuster|dirb\/|feroxbuster|wfuzz|hydra|masscan|zgrab|nmap|acunetix|nessus|openvas|netsparker|wpscan|whatweb|havij|metasploit|commix|xsstrike|arachni|w3af|jaeles|burp(?:suite|collaborator)|interactsh|dalfox|medusa/;
export const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
/** Campos que não passam pelas regras: senha pode ter qualquer símbolo e imagem/assinatura é base64. */
const SKIP = /^(?:password|current|next|signature\w*|image\w*|selfie\w*|photo\w*|logo\w*|ticket|token)$/i;

export function scanValue(raw: string, inUrl = false): Hit | null {
  if (!raw) return null;
  const s = normalize(raw);
  for (const [family, rule, re] of VALUE) if (re.test(s)) return { family, rule };
  if (inUrl) for (const [family, rule, re] of URL_ONLY) if (re.test(s)) return { family, rule };
  return null;
}

export interface ReqInfo { method: string; url: string; headers: Record<string, string | string[] | undefined> }
export function scanRequest(r: ReqInfo, o: { maxUrl: number; maxParams: number; traps: string[]; host: string }): Hit | null {
  if (!METHODS.has(r.method)) return { family: 'method', rule: r.method.slice(0, 12) };
  if (r.url.length > o.maxUrl) return { family: 'size', rule: 'endereço longo' };
  const h = r.headers;
  if (h['transfer-encoding'] !== undefined && (h['content-length'] !== undefined || String(h['transfer-encoding']).trim().toLowerCase() !== 'chunked')) return { family: 'smuggling', rule: 'content-length + transfer-encoding' };
  const ua = String(h['user-agent'] ?? '').toLowerCase().slice(0, 400);
  const tool = SCANNER.exec(ua);
  if (tool) return { family: 'scanner', rule: tool[0] };
  const qi = r.url.indexOf('?');
  const rawPath = qi < 0 ? r.url : r.url.slice(0, qi);
  const path = normalize(rawPath).replace(/\/{2,}/g, '/');
  const trap = TRAP.exec(path);
  if (trap) return { family: 'trap', rule: trap[0].slice(0, 40) };
  const extra = o.traps.find((t) => path.startsWith(t));
  if (extra) return { family: 'trap', rule: extra };
  const hit = scanValue(rawPath, true);
  if (hit) return hit;
  if (qi >= 0) {
    const params = r.url.slice(qi + 1).split('&');
    if (params.length > o.maxParams) return { family: 'size', rule: 'parâmetros demais' };
    for (const p of params) {
      const eq = p.indexOf('=');
      const name = eq < 0 ? p : p.slice(0, eq);
      const value = eq < 0 ? '' : p.slice(eq + 1).replace(/\+/g, ' ');
      const x = scanValue(name, true) ?? scanValue(value, true);
      if (x) return x;
      if (value && REDIRECT.test(normalize(name))) {
        const m = /^(?:https?:)?\/{2,}([^/?#:]{1,200})/.exec(normalize(value));
        if (m && m[1] !== o.host) return { family: 'redirect', rule: 'endereço externo' };
      }
    }
  }
  if (ua) {
    const x = scanValue(ua);
    if (x && ['jndi', 'sqli', 'xss', 'rce'].includes(x.family)) return x;
  }
  for (const k of ['referer', 'x-forwarded-host', 'x-api-version', 'x-original-url', 'x-rewrite-url']) {
    const v = h[k];
    const x = typeof v === 'string' ? scanValue(v) : null;
    if (x) return x;
  }
  return null;
}

/** Corpo já interpretado (JSON ou formulário): nomes e valores, sem recursão (não estoura a pilha). */
export function scanBody(body: unknown, maxDepth: number): Hit | null {
  if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) return null;
  const stack: Array<[unknown, number]> = [[body, 1]];
  let nodes = 0;
  let chars = 0;
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (++nodes > 20_000) return { family: 'size', rule: 'itens demais' };
    if (typeof v === 'string') {
      if (chars > 65_536) continue;
      chars += Math.min(v.length, MAX);
      const x = scanValue(v);
      if (x) return x;
    } else if (v && typeof v === 'object') {
      if (d > maxDepth) return { family: 'size', rule: 'profundidade do JSON' };
      if (Array.isArray(v)) {
        if (nodes + stack.length + v.length > 20_000) return { family: 'size', rule: 'itens demais' };
        for (const x of v) stack.push([x, d + 1]);
      } else
        for (const k of Object.keys(v)) {
          const x = scanValue(k);
          if (x) return x;
          const child = (v as Record<string, unknown>)[k];
          if (k === 'constructor' && typeof child === 'object') return { family: 'proto', rule: 'constructor' };
          if (!SKIP.test(k)) stack.push([child, d + 1]);
        }
    }
  }
  return null;
}
