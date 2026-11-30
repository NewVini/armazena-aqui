/**
 * Criptografia de dados pessoais (LGPD).
 * - AES-256-GCM com IV aleatório de 96 bits e tag de autenticação de 128 bits.
 * - AAD (dados associados) amarra o texto cifrado ao tenant e ao campo: um valor
 *   copiado de outra loja ou de outra coluna falha na decifragem.
 * - Chaves versionadas ("v1:...,v2:...") para rotação sem downtime.
 * - Blind index (HMAC-SHA256) para buscar CPF por igualdade sem guardar o CPF em claro.
 * Módulo sem dependências externas: testado em test/crypto.test.ts.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface KeyRing {
  active: string;
  keys: Map<string, Buffer>;
}

export function parseKeyRing(spec: string, active: string): KeyRing {
  const keys = new Map<string, Buffer>();
  for (const part of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const idx = part.indexOf(':');
    if (idx < 1) throw new Error('DATA_KEYS inválido: use "v1:<base64 de 32 bytes>"');
    const version = part.slice(0, idx);
    const key = Buffer.from(part.slice(idx + 1), 'base64');
    if (key.length !== 32) throw new Error(`Chave ${version} deve ter 32 bytes (tem ${key.length})`);
    if (!/^[a-z0-9]{1,8}$/i.test(version)) throw new Error(`Versão de chave inválida: ${version}`);
    keys.set(version, key);
  }
  if (!keys.has(active)) throw new Error(`Chave ativa ${active} não encontrada em DATA_KEYS`);
  return { active, keys };
}

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url');

/** Cifra texto. Formato: versao.iv.tag.ciphertext (base64url). */
export function encryptString(ring: KeyRing, plaintext: string, aad: string): string {
  const key = ring.keys.get(ring.active)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [ring.active, b64(iv), b64(cipher.getAuthTag()), b64(ct)].join('.');
}

export function decryptString(ring: KeyRing, payload: string, aad: string): string {
  const [version, iv, tag, ct] = payload.split('.');
  if (!version || !iv || !tag || ct === undefined) throw new Error('Payload cifrado malformado');
  const key = ring.keys.get(version);
  if (!key) throw new Error(`Chave ${version} indisponível`);
  const decipher = createDecipheriv('aes-256-gcm', key, unb64(iv));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(unb64(tag));
  return Buffer.concat([decipher.update(unb64(ct)), decipher.final()]).toString('utf8');
}

/** Cifra binários (selfies). Formato: [len versão][versão][iv 12][tag 16][ciphertext]. */
export function encryptBytes(ring: KeyRing, data: Buffer, aad: string): Buffer {
  const key = ring.keys.get(ring.active)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  const v = Buffer.from(ring.active, 'utf8');
  return Buffer.concat([Buffer.from([v.length]), v, iv, cipher.getAuthTag(), ct]);
}

export function decryptBytes(ring: KeyRing, blob: Buffer, aad: string): Buffer {
  const vlen = blob[0];
  if (vlen === undefined || blob.length < 1 + vlen + 28) throw new Error('Blob cifrado malformado');
  const version = blob.subarray(1, 1 + vlen).toString('utf8');
  const key = ring.keys.get(version);
  if (!key) throw new Error(`Chave ${version} indisponível`);
  const o = 1 + vlen;
  const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(o, o + 12));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(blob.subarray(o + 12, o + 28));
  return Buffer.concat([decipher.update(blob.subarray(o + 28)), decipher.final()]);
}

/** Indica se o valor foi cifrado com uma chave antiga (para job de recifragem). */
export const needsReencrypt = (ring: KeyRing, payload: string) => !payload.startsWith(ring.active + '.');

export const blindIndex = (key: Buffer, scope: string, value: string) =>
  createHmac('sha256', key).update(scope).update('\u0000').update(value).digest('hex');

export const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** Token aleatório para links (256 bits) e refresh tokens. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
