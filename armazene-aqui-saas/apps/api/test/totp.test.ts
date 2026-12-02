import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, hotp, newRecoveryCodes, newTotpSecret, normRecovery, otpauthUri, stepOf, verifyTotp } from '../src/lib/totp.ts';

// Vetores oficiais da RFC 6238 (apêndice B), SHA-1, chave ASCII "12345678901234567890".
const KEY = Buffer.from('12345678901234567890');
const VECTORS: Array<[number, string]> = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

test('TOTP bate com os vetores da RFC 6238', () => {
  for (const [t, code] of VECTORS) assert.equal(hotp(KEY, Math.floor(t / 30), 8), code, `t=${t}`);
});

test('base32 ida e volta (RFC 4648)', () => {
  assert.equal(base32Encode(Buffer.from('foobar')), 'MZXW6YTBOI');
  assert.equal(base32Decode('MZXW6YTBOI').toString(), 'foobar');
  const s = newTotpSecret();
  assert.equal(s.length, 32);
  assert.equal(base32Decode(s).length, 20);
});

test('aceita 1 passo de folga e recusa código velho, curto ou com letras', () => {
  const s = newTotpSecret();
  const now = Date.UTC(2026, 11, 2, 12, 0, 10);
  const key = base32Decode(s);
  const step = stepOf(now);
  assert.equal(verifyTotp(s, hotp(key, step), now), step);
  assert.equal(verifyTotp(s, hotp(key, step - 1), now), step - 1);
  assert.equal(verifyTotp(s, hotp(key, step + 1), now), step + 1);
  assert.equal(verifyTotp(s, hotp(key, step - 2), now), null);
  assert.equal(verifyTotp(s, '12345', now), null);
  assert.equal(verifyTotp(s, '12a456', now), null);
});

test('códigos de recuperação únicos e normalizados', () => {
  const c = newRecoveryCodes();
  assert.equal(c.length, 10);
  assert.equal(new Set(c).size, 10);
  assert.match(c[0]!, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normRecovery(' abcd-efgh '), 'ABCDEFGH');
});

test('URI otpauth com emissor e parâmetros', () => {
  const u = otpauthUri('ana@loja.com', 'JBSWY3DPEHPK3PXP');
  assert.match(u, /^otpauth:\/\/totp\/Contrato%20Salvo%3Aana%40loja\.com\?/);
  assert.match(u, /secret=JBSWY3DPEHPK3PXP/);
  assert.match(u, /issuer=Contrato\+Salvo/);
});
