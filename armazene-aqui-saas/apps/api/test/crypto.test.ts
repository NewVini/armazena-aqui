import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { blindIndex, decryptBytes, decryptString, encryptBytes, encryptString, needsReencrypt, parseKeyRing, safeEqual, sha256Hex } from '../src/lib/crypto.ts';

const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');

test('cifra e decifra texto com AAD', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const c = encryptString(ring, '123.456.789-09', 'aq:t1:seller.cpf');
  assert.notEqual(c, '123.456.789-09');
  assert.equal(decryptString(ring, c, 'aq:t1:seller.cpf'), '123.456.789-09');
});

test('mesmo texto gera cifras diferentes (IV aleatório)', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  assert.notEqual(encryptString(ring, 'x', 'a'), encryptString(ring, 'x', 'a'));
});

test('AAD diferente (outra loja/campo) falha', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const c = encryptString(ring, 'segredo', 'aq:t1:seller.cpf');
  assert.throws(() => decryptString(ring, c, 'aq:t2:seller.cpf'));
  assert.throws(() => decryptString(ring, c, 'aq:t1:seller.phone'));
});

test('texto adulterado falha na autenticação', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const parts = encryptString(ring, 'valor', 'a').split('.');
  const ct = Buffer.from(parts[3]!, 'base64url');
  ct[0] = ct[0]! ^ 1;
  parts[3] = ct.toString('base64url');
  assert.throws(() => decryptString(ring, parts.join('.'), 'a'));
});

test('rotação de chave: decifra antigo, cifra com a nova', () => {
  const old = parseKeyRing(`v1:${k1}`, 'v1');
  const c = encryptString(old, 'antigo', 'a');
  const ring = parseKeyRing(`v1:${k1},v2:${k2}`, 'v2');
  assert.equal(decryptString(ring, c, 'a'), 'antigo');
  assert.ok(needsReencrypt(ring, c));
  assert.ok(encryptString(ring, 'novo', 'a').startsWith('v2.'));
});

test('bytes (selfie) cifrados e decifrados', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const data = randomBytes(5000);
  const blob = encryptBytes(ring, data, 'aq:t1:contract.selfie');
  assert.deepEqual(decryptBytes(ring, blob, 'aq:t1:contract.selfie'), data);
  assert.throws(() => decryptBytes(ring, blob, 'aq:t2:contract.selfie'));
});

test('chave com tamanho errado é rejeitada', () => {
  assert.throws(() => parseKeyRing(`v1:${randomBytes(16).toString('base64')}`, 'v1'));
  assert.throws(() => parseKeyRing(`v1:${k1}`, 'v9'));
});

test('índice cego é determinístico e separado por loja', () => {
  const key = randomBytes(32);
  assert.equal(blindIndex(key, 'cpf:t1', '52998224725'), blindIndex(key, 'cpf:t1', '52998224725'));
  assert.notEqual(blindIndex(key, 'cpf:t1', '52998224725'), blindIndex(key, 'cpf:t2', '52998224725'));
});

test('utilitários', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.ok(safeEqual('a', 'a'));
  assert.ok(!safeEqual('a', 'b'));
});

/* ---------- Barreiras: ataques à cifra ---------- */

const flip = (b64: string, i = 0) => {
  const b = Buffer.from(b64, 'base64url');
  b[i] = b[i]! ^ 0x80;
  return b.toString('base64url');
};

test('barreira: tag ou IV adulterados são rejeitados', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const [v, iv, tag, ct] = encryptString(ring, 'CPF 529.982.247-25', 'aq:t1:seller.cpf').split('.');
  assert.throws(() => decryptString(ring, [v, iv, flip(tag!), ct].join('.'), 'aq:t1:seller.cpf'));
  assert.throws(() => decryptString(ring, [v, flip(iv!), tag, ct].join('.'), 'aq:t1:seller.cpf'));
  assert.throws(() => decryptString(ring, [v, iv, tag!.slice(0, 10), ct].join('.'), 'aq:t1:seller.cpf'));
});

test('barreira: trocar a versão da chave no payload não decifra', () => {
  const ring = parseKeyRing(`v1:${k1},v2:${k2}`, 'v2');
  const c = encryptString(ring, 'segredo', 'a');
  assert.throws(() => decryptString(ring, c.replace(/^v2\./, 'v1.'), 'a'));
  assert.throws(() => decryptString(ring, c.replace(/^v2\./, 'v9.'), 'a'), /indisponível/);
});

test('barreira: payload truncado, vazio ou malformado é rejeitado', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const c = encryptString(ring, 'segredo longo o bastante', 'a');
  for (const bad of ['', 'v1', 'v1.a.b', c.slice(0, -4), c.split('.').slice(0, 3).join('.') + '.', 'texto em claro']) {
    assert.throws(() => decryptString(ring, bad, 'a'), `aceitou: ${JSON.stringify(bad)}`);
  }
});

test('barreira: blob binário adulterado em qualquer região é rejeitado', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const blob = encryptBytes(ring, randomBytes(2048), 'aq:t1:contract.selfie');
  for (const pos of [4, 12, 20, 40, blob.length - 1]) {
    const b = Buffer.from(blob);
    b[pos] = b[pos]! ^ 0x01;
    assert.throws(() => decryptBytes(ring, b, 'aq:t1:contract.selfie'), `aceitou adulteração no byte ${pos}`);
  }
  assert.throws(() => decryptBytes(ring, blob.subarray(0, 20), 'aq:t1:contract.selfie'));
});

test('barreira: 20 mil cifragens sem repetir IV', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const ivs = new Set<string>();
  for (let i = 0; i < 20_000; i++) ivs.add(encryptString(ring, 'x', 'a').split('.')[1]!);
  assert.equal(ivs.size, 20_000);
});

test('barreira: texto cifrado não vaza o texto original', () => {
  const ring = parseKeyRing(`v1:${k1}`, 'v1');
  const plain = '52998224725 Rua das Flores 123 (85) 99999-0000';
  const c = encryptString(ring, plain, 'a');
  assert.ok(!c.includes('52998224725'));
  assert.ok(!c.includes(Buffer.from(plain).toString('base64url').slice(0, 12)));
  assert.ok(!Buffer.from(c.split('.')[3]!, 'base64url').toString('latin1').includes('Flores'));
});

test('barreira: índice cego não é reproduzível sem a chave', () => {
  const a = blindIndex(randomBytes(32), 'cpf:t1', '52998224725');
  const b = blindIndex(randomBytes(32), 'cpf:t1', '52998224725');
  assert.notEqual(a, b);
  assert.notEqual(a, sha256Hex('52998224725'));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('barreira: anel de chaves rejeita versão com caracteres inválidos', () => {
  assert.throws(() => parseKeyRing(`v1.x:${k1}`, 'v1.x'));
  assert.throws(() => parseKeyRing(`:${k1}`, 'v1'));
  assert.ok(!safeEqual('abc', 'abcd'));
});
