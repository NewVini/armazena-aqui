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

test('Pagamento: uma forma mostra só o nome; várias mostram os valores', async () => {
  const { paymentsText } = await import('../src/lib/payments.ts');
  assert.equal(paymentsText({ paymentMethod: 'PIX' }), 'Pix');
  assert.equal(paymentsText({ paymentMethod: 'OTHER', payments: [{ method: 'OTHER', amount: 100, label: 'Vale-compra' }] }), 'Vale-compra');
  const t = paymentsText({ paymentMethod: 'PIX', payments: [{ method: 'PIX', amount: 1000 }, { method: 'CASH', amount: 150.5 }] });
  assert.match(t, /^Pix \(R\$\s1\.000,00\) \+ Dinheiro \(R\$\s150,50\)$/);
});

test('Contrato: conta a desvincular depende da marca', async () => {
  const { linkedAccount } = await import('../src/lib/payments.ts');
  assert.match(linkedAccount('Apple'), /Apple ID.*Buscar iPhone/);
  assert.match(linkedAccount('Samsung'), /conta Google e da fabricante \(Samsung\).*Encontre meu dispositivo/);
  assert.doesNotMatch(linkedAccount('Outra'), /\(Outra\)/);
});

test('Capacidade digitada fora da lista usa a maior que não ultrapassa', async () => {
  const { storageIndex } = await import('../src/lib/pricing.ts');
  assert.equal(storageIndex([128, 256, 512], 256), 1);
  assert.equal(storageIndex([128, 256, 512], 300), 1);
  assert.equal(storageIndex([128, 256, 512], 64), 0);
  assert.equal(storageIndex([], 128), 0);
});

test('Mercado Pago: assinatura do webhook confere e situação da loja', async () => {
  const { validSignature, tenantStatusFor } = await import('../src/lib/mercadopago.ts');
  const { createHmac } = await import('node:crypto');
  const secret = 'segredo-teste';
  const v1 = createHmac('sha256', secret).update('id:123abc;request-id:req-1;ts:1700000000;').digest('hex');
  assert.ok(validSignature(secret, `ts=1700000000,v1=${v1}`, 'req-1', '123ABC'));
  assert.ok(!validSignature(secret, `ts=1700000001,v1=${v1}`, 'req-1', '123ABC'));
  assert.ok(!validSignature('outro', `ts=1700000000,v1=${v1}`, 'req-1', '123ABC'));
  assert.ok(!validSignature(secret, undefined, 'req-1', '123ABC'));
  assert.equal(tenantStatusFor('authorized', 'TRIAL'), 'ACTIVE');
  assert.equal(tenantStatusFor('paused', 'ACTIVE'), 'PAST_DUE');
  assert.equal(tenantStatusFor('cancelled', 'TRIAL'), null);
  assert.equal(tenantStatusFor('pending', 'TRIAL'), null);
});

test('Loja: aceita CPF ou CNPJ válidos e escreve o tipo certo no contrato', async () => {
  const { parseStoreDocument, documentPhrase } = await import('../src/lib/document.ts');
  assert.deepEqual(parseStoreDocument('52998224725'), { kind: 'CPF', value: '529.982.247-25' });
  assert.deepEqual(parseStoreDocument('11.222.333/0001-81'), { kind: 'CNPJ', value: '11.222.333/0001-81' });
  assert.equal(parseStoreDocument('111.111.111-11'), null);
  assert.equal(parseStoreDocument('11.222.333/0001-80'), null);
  assert.equal(parseStoreDocument('123'), null);
  assert.equal(documentPhrase('529.982.247-25'), 'CPF sob o nº 529.982.247-25');
  assert.equal(documentPhrase('11.222.333/0001-81'), 'CNPJ sob o nº 11.222.333/0001-81');
});
