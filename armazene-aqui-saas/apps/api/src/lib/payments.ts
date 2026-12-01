/** Formas de pagamento e conta a desvincular: regras puras, usadas no contrato, nas telas e nos testes. */
const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const PAYMENT_LABEL = {
  PIX: 'Pix',
  TRANSFER: 'Transferência',
  CASH: 'Dinheiro',
  DEBIT_CARD: 'Cartão de débito',
  CREDIT_CARD: 'Cartão de crédito',
  TRADE_IN: 'Troca por outro aparelho',
  STORE_CREDIT: 'Crédito na loja',
  OTHER: 'Outra forma',
} as const;
export type PaymentKey = keyof typeof PAYMENT_LABEL;
export interface PaymentLine { method: PaymentKey; amount: number; label?: string }

/** "Pix" ou, com mais de uma forma, "Pix (R$ 1.000,00) + Dinheiro (R$ 150,00)". */
export function paymentsText(p: { paymentMethod: PaymentKey; payments?: unknown; price?: unknown }) {
  const lines = Array.isArray(p.payments) ? (p.payments as PaymentLine[]) : [];
  const name = (l: PaymentLine) => (l.method === 'OTHER' && l.label ? l.label : PAYMENT_LABEL[l.method] ?? l.method);
  if (lines.length <= 1) return lines[0] ? name(lines[0]) : PAYMENT_LABEL[p.paymentMethod];
  return lines.map((l) => `${name(l)} (${brl(Number(l.amount))})`).join(' + ');
}

/** Conta que precisa ser desvinculada, conforme a marca (iPhone ou Android). */
export const linkedAccount = (brand: string) =>
  /apple|iphone/i.test(brand)
    ? 'seu Apple ID (iCloud), com o recurso "Buscar iPhone" desativado'
    : `sua conta Google e da fabricante${brand && !/outra/i.test(brand) ? ` (${brand})` : ''}, com o recurso "Encontre meu dispositivo" desativado`;
