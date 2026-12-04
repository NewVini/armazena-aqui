import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brTime, device, esc, passwordChangedEmail, resetPasswordEmail } from '../src/lib/email-templates.ts';

const when = new Date('2026-12-04T21:48:00Z');
test('e-mail de recuperação: link, prazo, nome e versão em texto', () => {
  const m = resetPasswordEmail({ name: 'Ana Souza', link: 'https://contratosalvo.com/redefinir-senha#t=abc_DEF-123', minutes: 30, when, ip: '203.0.113.7', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Version/18.0 Mobile Safari/604.1' });
  assert.equal(m.subject, 'Redefina sua senha do Contrato Salvo');
  assert.equal(m.html.match(/https:\/\/contratosalvo\.com\/redefinir-senha#t=abc_DEF-123/g)?.length, 3, 'botão, link de reserva (href e texto)');
  for (const s of ['Olá, Ana', '30 minutos', 'Não foi você?', '04/12/2026 às 18:48', 'Safari no iPhone/iPad · IP 203.0.113.7']) assert.ok(m.html.includes(s), s);
  assert.ok(m.text.includes('https://contratosalvo.com/redefinir-senha#t=abc_DEF-123') && m.text.includes('30 minutos') && !m.text.includes('<'));
  assert.ok(!/<img|<script|https?:\/\/(?!contratosalvo\.com)/i.test(m.html), 'sem imagem externa, script ou link de terceiros');
});
test('nome com HTML é escapado (não injeta conteúdo no e-mail)', () => {
  const m = resetPasswordEmail({ name: '<img src=x onerror=alert(1)> "Zé"', link: 'https://contratosalvo.com/redefinir-senha#t=x', minutes: 30, when });
  assert.ok(!m.html.includes('<img src=x') && m.html.includes('&lt;img'));
  assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
});
test('aviso de senha alterada e utilidades', () => {
  const m = passwordChangedEmail({ name: 'Bruno', when, ip: null, ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0 Safari/537.36', loginUrl: 'https://contratosalvo.com/login', forgotUrl: 'https://contratosalvo.com/esqueci-senha' });
  assert.ok(m.html.includes('Chrome no Windows') && m.html.includes('/esqueci-senha') && m.text.includes('Não foi você?'));
  assert.equal(brTime(new Date('2026-01-01T02:30:00Z')), '31/12/2025 às 23:30');
  assert.equal(device(null), 'navegador desconhecido');
  assert.equal(device('Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36'), 'Chrome no Android');
});
