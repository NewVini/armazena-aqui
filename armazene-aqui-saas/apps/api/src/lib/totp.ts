/**
 * Autenticação em dois fatores por app autenticador (TOTP, RFC 6238): Google Authenticator, Authy,
 * Microsoft Authenticator, 1Password etc. HMAC-SHA1, 6 dígitos, passo de 30 s (o padrão que todos leem).
 * Sem dependências: só node:crypto.
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SEC = 30;
const DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('base32 inválido');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Código de um passo de tempo (HOTP, RFC 4226). */
export function hotp(key: Buffer, counter: number, digits = DIGITS, algo: 'sha1' | 'sha256' | 'sha512' = 'sha1'): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algo, key).update(msg).digest();
  const off = h[h.length - 1]! & 0x0f;
  const bin = ((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!;
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SEC);

/**
 * Confere o código aceitando 1 passo de folga para cada lado (relógio do celular adiantado/atrasado).
 * Retorna o passo que bateu (para impedir o reuso do mesmo código) ou null.
 */
export function verifyTotp(secretB32: string, code: string, ms = Date.now(), window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const now = stepOf(ms);
  let hit: number | null = null;
  // Percorre todos os passos (sem sair cedo) para o tempo não denunciar qual bateu.
  for (let d = -window; d <= window; d++) {
    const ok = timingSafeEqual(Buffer.from(hotp(key, now + d)), Buffer.from(code));
    if (ok && hit === null) hit = now + d;
  }
  return hit;
}

/** Segredo novo de 160 bits (o tamanho recomendado pela RFC 4226). */
export const newTotpSecret = () => base32Encode(randomBytes(20));

export function otpauthUri(account: string, secretB32: string, issuer = 'Contrato Salvo') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SEC) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/** Códigos de recuperação: 10 de "XXXX-XXXX" (sem 0/O/1/I para não confundir), ~40 bits cada. */
const RC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const s = Array.from({ length: 8 }, () => RC[randomInt(RC.length)]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
export const normRecovery = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
