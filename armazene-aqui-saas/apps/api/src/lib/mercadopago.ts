/**
 * Mercado Pago: assinatura mensal (preapproval). A loja paga no checkout do Mercado Pago (cartão ou saldo);
 * o webhook avisa cada mudança e a API sempre confere o estado direto na API do Mercado Pago (fonte da verdade).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const API = 'https://api.mercadopago.com';

export interface Preapproval {
  id: string;
  status: 'pending' | 'authorized' | 'paused' | 'cancelled' | string;
  external_reference?: string;
  init_point?: string;
  payer_email?: string;
  next_payment_date?: string;
  auto_recurring?: { transaction_amount?: number };
}

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(API + path, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await r.json().catch(() => ({}))) as T & { message?: string };
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${String(body.message ?? '').slice(0, 160)}`);
  return body;
}

export function createSubscription(token: string, p: { reason: string; amount: number; payerEmail: string; externalReference: string; backUrl: string }) {
  return call<Preapproval>(token, '/preapproval', {
    method: 'POST',
    body: JSON.stringify({
      reason: p.reason,
      external_reference: p.externalReference,
      payer_email: p.payerEmail,
      back_url: p.backUrl,
      status: 'pending',
      auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: Number(p.amount.toFixed(2)), currency_id: 'BRL' },
    }),
  });
}

export const getSubscription = (token: string, id: string) => call<Preapproval>(token, `/preapproval/${encodeURIComponent(id)}`);
export const getAuthorizedPayment = (token: string, id: string) =>
  call<{ id: number; preapproval_id: string; status: string; transaction_amount?: number; debit_date?: string; payment?: { id?: number; status?: string } }>(token, `/authorized_payments/${encodeURIComponent(id)}`);
export const cancelSubscription = (token: string, id: string) =>
  call<Preapproval>(token, `/preapproval/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });

/**
 * Assinatura do webhook (cabeçalho x-signature "ts=...,v1=...").
 * Manifesto: "id:{data.id};request-id:{x-request-id};ts:{ts};" com HMAC-SHA256 da chave secreta.
 */
export function validSignature(secret: string, xSignature: string | undefined, xRequestId: string | undefined, dataId: string) {
  if (!xSignature) return false;
  const parts = Object.fromEntries(xSignature.split(',').map((kv) => kv.trim().split('=') as [string, string]));
  if (!parts.ts || !parts.v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  const manifest = `id:${id};${xRequestId ? `request-id:${xRequestId};` : ''}ts:${parts.ts};`;
  const expected = createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Situação da loja conforme a assinatura. */
export function tenantStatusFor(sub: string, current: string): 'ACTIVE' | 'PAST_DUE' | null {
  if (sub === 'authorized') return 'ACTIVE';
  if (sub === 'paused') return 'PAST_DUE';
  if (sub === 'cancelled') return current === 'TRIAL' ? null : 'PAST_DUE';
  return null;
}
