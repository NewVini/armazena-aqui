import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidImei, tacOf, withCheckDigit } from '../src/lib/imei.ts';
import { cpfHint, formatCpf, isValidCpf, maskCpf } from '../src/lib/cpf.ts';
import { renderTemplate, unknownVariables } from '../src/lib/template.ts';
import { CATALOG, findModel, suggestPrice } from '../src/lib/pricing.ts';
import { DEFAULT_TEMPLATE_BODY } from '../src/lib/default-template.ts';

test('IMEI: Luhn', () => {
  assert.ok(isValidImei('490154203237518'));
  assert.ok(!isValidImei('490154203237519'));
  assert.ok(!isValidImei('12345'));
  assert.ok(!isValidImei('000000000000000'));
  assert.ok(isValidImei(withCheckDigit('35332110123456')));
  assert.equal(tacOf('49015420-323751-8'), '49015420');
});

test('CPF: validação, formato e máscara', () => {
  assert.ok(isValidCpf('529.982.247-25'));
  assert.ok(!isValidCpf('529.982.247-24'));
  assert.ok(!isValidCpf('111.111.111-11'));
  assert.equal(formatCpf('52998224725'), '529.982.247-25');
  assert.equal(maskCpf(cpfHint('52998224725')), '***.***.247-25');
});

test('Template: substitui variáveis e marca as vazias', () => {
  const out = renderTemplate('Eu, {{vendedor_nome}}, CPF {{ vendedor_cpf }}, RG {{vendedor_rg}}.', { vendedor_nome: 'Ana', vendedor_cpf: '1' });
  assert.equal(out, 'Eu, Ana, CPF 1, RG ________.');
});

test('Template: detecta variáveis desconhecidas', () => {
  assert.deepEqual(unknownVariables('{{vendedor_nome}} {{senha}} {{senha}}'), ['senha']);
  assert.deepEqual(unknownVariables(DEFAULT_TEMPLATE_BODY), []);
});

test('Preço sugerido', () => {
  const m = findModel('iPhone 13')!;
  assert.equal(suggestPrice(m, 128, 'B', 90), 1750);
  assert.equal(suggestPrice(m, 256, 'A', 96), 2300);
  assert.equal(suggestPrice(m, 128, 'B', 75), 1600);
  assert.equal(suggestPrice(m, 128, 'B', 90, 3000), 2650);
  assert.ok(CATALOG.every((c) => c.storages.length > 0 && c.colors.length > 0));
});

test('Log sem dados pessoais: CPF, buscas e token de assinatura são mascarados', async () => {
  const { scrubUrl } = await import('../src/lib/scrub.ts');
  assert.equal(scrubUrl('/api/sellers/by-cpf/52998224725'), '/api/sellers/by-cpf/:cpf');
  assert.equal(scrubUrl('/api/public/sign/AbC_123-xyz?x=1'), '/api/public/sign/:token?x=[filtrado]');
  assert.equal(scrubUrl('/api/purchases?q=529.982.247-25&page=2&status=SOLD'), '/api/purchases?q=[filtrado]&page=2&status=SOLD');
  assert.equal(scrubUrl('/api/sellers?q=Maria%20Silva'), '/api/sellers?q=[filtrado]');
  assert.equal(scrubUrl('/api/health'), '/api/health');
});
