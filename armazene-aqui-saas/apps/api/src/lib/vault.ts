/** Fachada de criptografia com as chaves do ambiente. */
import { env } from '../config/env.js';
import { blindIndex, decryptBytes, decryptString, encryptBytes, encryptString, parseKeyRing } from './crypto.js';

const ring = parseKeyRing(env.DATA_KEYS, env.DATA_KEY_ACTIVE);
const indexKey = Buffer.from(env.BLIND_INDEX_KEY, 'utf8');

const aad = (tenantId: string, field: string) => `aq:${tenantId}:${field}`;

export const vault = {
  enc: (tenantId: string, field: string, value: string) => encryptString(ring, value, aad(tenantId, field)),
  dec: (tenantId: string, field: string, payload: string) => decryptString(ring, payload, aad(tenantId, field)),
  encOpt: (tenantId: string, field: string, value?: string | null) =>
    value ? encryptString(ring, value, aad(tenantId, field)) : null,
  decOpt: (tenantId: string, field: string, payload?: string | null) =>
    payload ? decryptString(ring, payload, aad(tenantId, field)) : null,
  encBytes: (tenantId: string, field: string, data: Buffer) => encryptBytes(ring, data, aad(tenantId, field)),
  decBytes: (tenantId: string, field: string, blob: Buffer) => decryptBytes(ring, blob, aad(tenantId, field)),
  /** Versões de chave carregadas e a ativa (para o painel de segurança; as chaves nunca saem daqui). */
  keyVersions: [...ring.keys.keys()],
  activeKey: ring.active,
  /** Índice cego do CPF, com escopo por loja (o mesmo CPF gera hashes diferentes em lojas diferentes). */
  cpfIndex: (tenantId: string, cpfDigits: string) => blindIndex(indexKey, `cpf:${tenantId}`, cpfDigits),
  /** Hash com chave do servidor (HMAC): um dump do banco sozinho não permite testar códigos offline. */
  secretIndex: (scope: string, value: string) => blindIndex(indexKey, scope, value),
};
