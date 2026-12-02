#!/usr/bin/env node
/** Checagem leve de produção: só lê, não ataca, não entra em conta nenhuma. Uso: BASE=https://… node scripts/prod-check.mjs */
import { connect } from 'node:net';
import tls from 'node:tls';
const BASE = process.env.BASE ?? 'https://contratosalvo.com';
const host = new URL(BASE).hostname;
let fails = 0;
const ok = (c, m) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++; };
const get = (p, o) => fetch(BASE + p, { redirect: 'manual', ...o });
const home = await get('/');
const h = (n) => home.headers.get(n) ?? '';
ok(home.status === 200, `site no ar (${home.status})`);
ok((await get('/api/health')).status === 200, 'API, banco e cache respondendo');
ok(/max-age=(\d{8,})/.test(h('strict-transport-security')) && /preload/.test(h('strict-transport-security')), `HSTS: ${h('strict-transport-security')}`);
ok(/default-src 'self'/.test(h('content-security-policy')) && !/unsafe-eval/.test(h('content-security-policy')), 'CSP presente e sem unsafe-eval');
for (const n of ['x-content-type-options', 'referrer-policy', 'permissions-policy']) ok(!!h(n), `${n}: ${h(n).slice(0, 50)}`);
ok(!/\d/.test(h('server')) && !h('x-powered-by'), 'servidor não revela versão');
for (const p of ['/.env', '/.git/config', '/wp-login.php']) { const r = await get(p); ok([403, 404].includes(r.status), `isca ${p}: ${r.status}`); }
for (const p of ['/api/admin/defense', '/api/purchases', '/api/users']) { const r = await get(p); ok(r.status === 401, `${p} sem login: ${r.status}`); }
const r80 = await fetch(`http://${host}/`, { redirect: 'manual' });
ok([301, 308].includes(r80.status), `HTTP redireciona para HTTPS (${r80.status})`);
await new Promise((res) => { const s = tls.connect({ host, port: 443, servername: host }, () => { const d = Math.round((new Date(s.getPeerCertificate().valid_to) - Date.now()) / 864e5); ok(d > 10 && /1\.[23]/.test(s.getProtocol()), `certificado vale mais ${d} dias, ${s.getProtocol()}`); s.end(); res(); }); s.on('error', (e) => { ok(false, e.message); res(); }); });
const open = (port) => new Promise((res) => { const s = connect({ host, port, timeout: 4000 }); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); s.on('timeout', () => { s.destroy(); res(false); }); });
const closed = await Promise.all([5432, 6379, 9000, 9001, 3333, 8080, 2375].map(async (p) => [p, await open(p)]));
ok(closed.every(([, o]) => !o), `banco, cache, storage, API e Docker fechados (${closed.filter(([, o]) => o).map(([p]) => p).join(',') || 'nenhuma aberta'})`);
console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo');
process.exit(fails ? 1 : 0);
