import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV ??= 'test';
// Só as funções puras: importar o módulo inteiro exigiria banco e Redis.
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
const src = readFileSync(new URL('../src/modules/dashboard.routes.ts', import.meta.url), 'utf8');
const part = src.slice(src.indexOf('export type Situation'), src.indexOf('const FEED'));
const js = transformSync(part, { loader: 'ts', format: 'esm' }).code;
const { situationOf, windowOf, change } = await import(`data:text/javascript,${encodeURIComponent(js)}`);

test('situação comercial da loja', () => {
  assert.equal(situationOf({ status: 'ACTIVE', subscriptionStatus: 'authorized' }), 'pagante');
  assert.equal(situationOf({ status: 'TRIAL', subscriptionStatus: null }), 'teste');
  assert.equal(situationOf({ status: 'TRIAL', subscriptionStatus: 'authorized' }), 'pagante');
  assert.equal(situationOf({ status: 'PAST_DUE', subscriptionStatus: 'authorized' }), 'atraso');
  assert.equal(situationOf({ status: 'SUSPENDED', subscriptionStatus: 'authorized' }), 'suspensa');
  assert.equal(situationOf({ status: 'ACTIVE', subscriptionStatus: 'cancelled' }), 'cortesia');
});
test('período no horário de Brasília, comparando o mesmo tempo decorrido', () => {
  const now = Date.parse('2026-12-03T02:30:00Z'); // ainda 02/12 às 23h30 em Brasília
  const w7 = windowOf(7, now);
  assert.deepEqual([w7.keys[0], w7.keys[6]], ['2026-11-26', '2026-12-02']);
  assert.equal(w7.start.toISOString(), '2026-11-26T03:00:00.000Z');
  assert.equal(w7.prevEnd.toISOString(), '2026-11-26T02:30:00.000Z');
  const w1 = windowOf(1, now);
  assert.equal(w1.keys.length, 24);
  assert.equal(w1.keys[23], '2026-12-02 23');
  assert.equal(w1.prevEnd.toISOString(), '2026-12-02T02:30:00.000Z');
});
test('variação só quando há base', () => {
  assert.equal(change(5, 0), null);
  assert.equal(change(5, 10), -50);
});
