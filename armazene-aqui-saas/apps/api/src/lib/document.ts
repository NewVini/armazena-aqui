/** CPF ou CNPJ da loja (quem compra no contrato). Regras puras, sem banco: usadas na API e nos testes. */
import { z } from 'zod';
import { formatCpf, isValidCpf } from './cpf.js';

export function isValidCnpj(raw: string) {
  const d = raw.replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)+$/.test(d)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((a, x, i) => a + x * Number(d[i]), 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}
export const formatCnpj = (raw: string) => raw.replace(/\D/g, '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

export type DocKind = 'CPF' | 'CNPJ';
/** Aceita CPF (11 dígitos) ou CNPJ (14 dígitos) válidos e devolve formatado. */
export function parseStoreDocument(raw: string): { kind: DocKind; value: string } | null {
  const d = raw.replace(/\D/g, '');
  if (d.length === 11 && isValidCpf(d)) return { kind: 'CPF', value: formatCpf(d) };
  if (d.length === 14 && isValidCnpj(d)) return { kind: 'CNPJ', value: formatCnpj(d) };
  return null;
}
export const documentKind = (value: string): DocKind => (value.replace(/\D/g, '').length === 11 ? 'CPF' : 'CNPJ');
/** "CNPJ sob o nº 12.345.678/0001-90" ou "CPF sob o nº 123.456.789-09" (vazio se não houver). */
export const documentPhrase = (value: string) => (value ? `${documentKind(value)} sob o nº ${value}` : '');

/** Campo de formulário: CPF ou CNPJ válido, gravado formatado. */
export const storeDocument = z
  .string()
  .trim()
  .max(18)
  .transform((v, ctx) => {
    const p = parseStoreDocument(v);
    if (!p) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'CPF ou CNPJ inválido' });
      return z.NEVER;
    }
    return p.value;
  });
