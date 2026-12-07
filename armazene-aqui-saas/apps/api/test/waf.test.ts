import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanBody, scanRequest, scanValue } from '../src/security/rules.ts';
import { IpSet, normIp, SlidingWindow, subnetOf } from '../src/security/net.ts';
import { configSchema, criticalChanges, DEFAULTS, diff, parseConfig, skippedObservation, validTarget } from '../src/security/config.ts';

const O = { maxUrl: 2048, maxParams: 60, traps: ['/segredo'], host: 'contratosalvo.com' };
const get = (url: string, headers = {}) => scanRequest({ method: 'GET', url, headers: { 'user-agent': 'Mozilla/5.0', ...headers } }, O)?.family ?? null;

const ATTACKS: Array<[string, string[]]> = [
  ['sqli', ["' or 1=1--", '1 or 1=1', "admin'--", "' OR 'a'='a", "1' and sleep(5)#", '1 UNION SELECT null,version()', '1/**/union/**/select/**/1', '%27%20or%201%3D1', '%2527%2520or%25201%253D1', "x'; drop table users", "1;waitfor delay '0:0:5'", '1 and (select 1 from information_schema.tables)>0', 'pg_sleep(10)', "' ｕｎｉｏｎ select 1 from users", '(select password from users)']],
  ['xss', ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg/onload=alert(1)>', 'javascript:alert(1)', '%3Cscript%3E', '<iframe src=//evil>', 'document.cookie', '<body onload=x>', '＜script＞alert(1)', 'data:text/html,<b>']],
  ['traversal', ['../../x', '..%2f..%2fx', '%2e%2e%2f%2e%2e%2f', '..\\..\\x', '....//....//x']],
  ['files', ['/etc/passwd', 'file:///etc/hosts', 'php://filter/convert', '/proc/self/environ', 'c:/windows/win.ini']],
  ['rce', ['; cat /etc/x', '| whoami', '$(id)', '`id`', '&& wget http://x', '; rm -rf /', '|bash', '; curl evil']],
  ['ssti', ['{{7*7}}', '${7*7}', '<%= 7 %>', "{{''.__class__}}", '#{7*7}']],
  ['jndi', ['${jndi:ldap://x/a}', '${lower:j}ndi', '${::-j}']],
  ['ssrf', ['http://169.254.169.254/latest', 'http://localhost:6379', 'gopher://127.0.0.1', 'http://10.0.0.1/', 'http://[::1]/', 'http://metadata.google.internal/', 'https://user@192.168.0.1/', 'http://minio.internal']],
  ['xxe', ['<!DOCTYPE foo [<!ENTITY x SYSTEM "y">]>', '<!ENTITY x "y">']],
  ['deser', ['rO0ABXNy', 'O:8:"stdClass":1:{}']],
  ['proto', ['__proto__', 'constructor.prototype', 'constructor[prototype]']],
  ['nosql', ['user[$ne]', '[$where]']],
  ['nullbyte', ['a%00.jpg', 'a\0b']],
];
for (const [fam, list] of ATTACKS) {
  test(`detecta ${fam}`, () => {
    for (const a of list) {
      const encoded = /%[0-9a-f]{2}/i.test(a);
      assert.ok(scanValue(a), `passou: ${a}`);
      assert.ok(get(`/api/x?q=${encoded ? a : encodeURIComponent(a)}`), `passou na URL: ${a}`);
      assert.ok(scanBody({ campo: a }, 12), `passou no corpo: ${a}`);
    }
  });
}

test('iscas, ferramentas, método, tamanho, contrabando, CRLF e redirecionamento', () => {
  for (const p of ['/.env', '/.git/config', '/wp-admin/', '/wp-login.php', '/phpmyadmin', '/x.php', '/backup.sql', '/site.bak', '/%2eenv', '/api/.env', '/actuator/health', '/segredo/a', '//wp-login.php', '/.AWS/credentials']) assert.equal(get(p), 'trap', p);
  for (const ua of ['sqlmap/1.8', 'Nikto', 'Nuclei - x', 'ffuf/2', 'Hydra', 'gobuster/3', 'WPScan']) assert.equal(get('/', { 'user-agent': ua }), 'scanner', ua);
  assert.equal(get('/', { 'user-agent': '${jndi:ldap://x}' }), 'jndi');
  assert.equal(get('/', { referer: '<script>' }), 'xss');
  assert.equal(scanRequest({ method: 'TRACE', url: '/', headers: {} }, O)?.family, 'method');
  assert.equal(get(`/api/${'a'.repeat(3000)}`), 'size');
  assert.equal(get(`/api/x?${Array.from({ length: 80 }, (_, i) => `a${i}=1`).join('&')}`), 'size');
  assert.equal(get('/', { 'content-length': '5', 'transfer-encoding': 'chunked' }), 'smuggling');
  assert.equal(get('/x?a=b%0d%0aSet-Cookie: x=1'), 'crlf');
  assert.equal(get('/login?next=https://evil.com'), 'redirect');
  assert.equal(get('/login?next=//evil.com'), 'redirect');
  assert.equal(get('/login?next=https://contratosalvo.com/x'), null);
});

test('corpo: profundidade, chaves perigosas e quantidade', () => {
  let deep: unknown = 'x';
  for (let i = 0; i < 30; i++) deep = { a: deep };
  assert.equal(scanBody(deep, 12)?.family, 'size');
  assert.equal(scanBody(Array(30_000).fill(1), 12)?.family, 'size');
  assert.equal(scanBody(JSON.parse('{"__proto__":{"admin":true}}'), 12)?.family, 'proto');
  assert.equal(scanBody({ constructor: { prototype: { a: 1 } } }, 12)?.family, 'proto');
  assert.equal(scanBody({ email: { $ne: null } }, 12)?.family, 'nosql');
});

test('zero falso positivo em textos do dia a dia', () => {
  const OKS = ["O'Neil", "Joana D'Arc", "Sant'Ana do Livramento", 'Antônio José da Conceição', 'Av. Santos Dumont, 1500 - Sala 2 & 3', 'Rua 10, nº 5 (fundos)', 'select da Samsung', 'Loja Select & Cia', 'união e seleção de peças', 'iPhone 15 Pro Max 256GB - Titânio', 'R$ 1.500,00 (à vista) + R$ 200,00', 'aparelho com marcas de uso; bateria 87%', 'Compra/venda de usados - 50% off', 'Mercado Livre & OLX', 'ana.souza+loja@gmail.com', 'COMPRADOR(A): {{loja_razao}}, inscrito(a) no {{loja_documento}}', 'Cláusula 1ª — O vendedor declara:\n\n1) ser o dono;\n2) que o aparelho não é roubado.', 'https://contratosalvo.com/assinar/abc', 'http://www.lojadoze.com.br', '10 ou mais aparelhos = desconto', 'João "Zé" Silva', 'Update do iOS 18 from loja', 'Grant, Drop e Tables', 'C:\\Fotos\\aparelho', 'tela trincada... mas funciona', 'Preço < R$ 1000 > R$ 500', 'iOS; Android; Windows', 'Pix | Dinheiro | Cartão', '#1 em Fortaleza', "Copo d'água -- brinde", 'script de atendimento', 'formulário on line = sim', 'Documento: RG 99.888.777-6 SSP/CE'];
  for (const s of OKS) {
    assert.equal(scanValue(s), null, `falso positivo: ${s}`);
    assert.equal(scanBody({ a: s }, 12), null, `falso positivo no corpo: ${s}`);
    assert.equal(get(`/api/sellers?q=${encodeURIComponent(s.slice(0, 60))}`), null, `falso positivo na URL: ${s}`);
  }
  assert.equal(scanBody({ password: "' or 1=1--<script>", image: 'rO0AB' }, 12), null, 'senha e imagem ficam de fora');
  for (const u of ['/', '/assets/index-abc.js', '/api/purchases?page=1&pageSize=20', '/assinar/Ab_-12', '/plataforma/defesas', '/.well-known/security.txt']) assert.equal(get(u), null, u);
});

test('nenhuma regra trava com entrada hostil (ReDoS)', () => {
  const hostile = [`'${' '.repeat(8000)}`, '('.repeat(8000), '(select '.repeat(1100), '<'.repeat(8000), '/*'.repeat(4000), '../'.repeat(2700), 'union '.repeat(1300), "'or".repeat(2600), '${'.repeat(4000), `http://${'a'.repeat(8000)}`, '%25'.repeat(2700), 'on'.repeat(4000), '; '.repeat(4000), `o:1:"${'a'.repeat(8000)}`, '['.repeat(8000), '1 or '.repeat(1600), '\n'.repeat(8000)];
  for (const h of hostile) {
    scanValue(h, true);
    const t = performance.now();
    scanValue(h, true);
    const ms = performance.now() - t;
    assert.ok(ms < 40, `${h.slice(0, 12)}… levou ${ms.toFixed(1)} ms`);
  }
});

test('IP: mapeado, sub-rede e faixas', () => {
  assert.equal(normIp('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(subnetOf('203.0.113.77'), '203.0.113.0/24');
  assert.equal(subnetOf('2001:db8::1'), '2001:db8:0:0::/64');
  const s = new IpSet(['203.0.113.0/24', '198.51.100.7', '2001:db8::/32']);
  assert.ok(s.has('203.0.113.9') && s.has('198.51.100.7') && s.has('2001:db8:1::5'));
  assert.ok(!s.has('203.0.114.1') && !s.has('198.51.100.8') && !s.has('2001:db9::1'));
});

test('janela deslizante conta e esquece', () => {
  const w = new SlidingWindow();
  for (let i = 0; i < 5; i++) w.hit('a', 60_000, 120_000);
  assert.equal(w.hit('a', 60_000, 120_001), 6);
  assert.equal(w.hit('a', 60_000, 400_000), 1);
});

test('configuração: padrões válidos, limites mínimos e nada que tranque todo mundo', () => {
  assert.deepEqual(parseConfig({}), DEFAULTS);
  assert.ok(Object.values(DEFAULTS.families).every((m) => m === 'observe'), 'regra nova nasce em observação');
  assert.throws(() => parseConfig({ limits: { ipPerMin: 0 } }));
  assert.throws(() => parseConfig({ login: { accountMaxFails: 1000 } }));
  for (const t of ['0.0.0.0/0', '10.0.0.0/4', '::/0', 'abc', '1.2.3.4/33', '1.2.3.4/8/9']) assert.equal(validTarget(t), false, t);
  for (const t of ['1.2.3.4', '10.0.0.0/8', '2001:db8::/32']) assert.equal(validTarget(t), true, t);
  const rule = { id: 'tudo', name: 'Pega tudo', mode: 'block', action: 'ban', when: { methods: ['GET'] }, until: null };
  assert.throws(() => parseConfig({ customRules: [rule] }));
  assert.throws(() => parseConfig({ customRules: [{ ...rule, when: { pathStarts: '/api/' } }] }));
  assert.ok(configSchema.safeParse({ ...DEFAULTS, customRules: [{ ...rule, when: { pathStarts: '/api/reports' } }] }).success);
});

test('mudança crítica e observação obrigatória', () => {
  const b = structuredClone(DEFAULTS);
  b.modules.waf = false;
  b.identity.mfaOwner = false;
  b.families.sqli = 'off';
  b.login.accountMaxFails = 50;
  b.protectedIps = [{ target: '1.2.3.4', note: 'equipe', until: null }];
  const a = structuredClone(DEFAULTS);
  a.identity.mfaOwner = true; // desligar o 2FA de um perfil que o exigia é crítico
  assert.deepEqual(criticalChanges(diff(a, b)).sort(), ['families.sqli', 'identity.mfaOwner', 'login.accountMaxFails', 'modules.waf', 'protectedIps']);
  const c = structuredClone(DEFAULTS);
  c.families.sqli = 'block';
  assert.deepEqual(skippedObservation(diff(DEFAULTS, c)), []);
  assert.deepEqual(criticalChanges(diff(DEFAULTS, c)), []);
  const off = structuredClone(DEFAULTS);
  off.families.sqli = 'off';
  assert.deepEqual(skippedObservation(diff(off, c)), ['families.sqli']);
});
