import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV ??= 'test';
// Só as funções puras: importar o módulo inteiro exigiria banco e Redis.
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
const src = readFileSync(new URL('../src/modules/dashboard.routes.ts', import.meta.url), 'utf8');
const part = src.slice(src.indexOf('export type Situation'), src.indexOf('const FEED'));
const js = transformSync(part, { loader: 'ts', format: 'esm' }).code;
const { situationOf, monthKeys } = await import(`data:text/javascript,${encodeURIComponent(js)}`);

test('situação comercial da loja', () => {
  assert.equal(situationOf({ status: 'ACTIVE', subscriptionStatus: 'authorized' }), 'pagante');
  assert.equal(situationOf({ status: 'TRIAL', subscriptionStatus: null }), 'teste');
  assert.equal(situationOf({ status: 'TRIAL', subscriptionStatus: 'authorized' }), 'pagante');
  assert.equal(situationOf({ status: 'PAST_DUE', subscriptionStatus: 'authorized' }), 'atraso');
  assert.equal(situationOf({ status: 'SUSPENDED', subscriptionStatus: 'authorized' }), 'suspensa');
  assert.equal(situationOf({ status: 'ACTIVE', subscriptionStatus: 'cancelled' }), 'cortesia');
});
test('meses no horário de Brasília, virando o ano', () => {
  assert.deepEqual(monthKeys(3, new Date('2026-01-15T12:00:00Z')), ['2025-11', '2025-12', '2026-01']);
  assert.equal(monthKeys(1, new Date('2026-03-01T02:00:00Z'))[0], '2026-02');
});
