/**
 * Integrações da plataforma, configuradas pelo admin: consulta de IMEI, consulta de CPF e cobrança (Mercado Pago).
 * Tokens e segredos ficam cifrados (AES-256-GCM) no banco e nunca voltam para a tela: o admin só vê se estão definidos.
 */
import { z } from 'zod';
import { withSystem } from './db.js';
import { vault } from './vault.js';
import { env, isProd } from '../config/env.js';

export const OFFICIAL_IMEI_URL = 'https://www.consultaaparelhoimpedido.com.br/public-web/welcome';

export const integrationsSchema = z.object({
  imei: z.object({
    /** manual: atendente consulta a base nacional e registra o resultado; api: provedor contratado; mock: simulação para testes. */
    mode: z.enum(['manual', 'api', 'mock']),
    apiUrl: z.string().trim().url().max(300).or(z.literal('')),
  }),
  cpf: z.object({
    enabled: z.boolean(),
    /** Endereço do provedor. Use {cpf} e, se o provedor pedir o token na URL, {token}. */
    urlTemplate: z.string().trim().max(300).refine((u) => u === '' || (/^https:\/\//.test(u) && u.includes('{cpf}')), 'Use https:// e inclua {cpf}'),
  }),
  mercadoPago: z.object({
    enabled: z.boolean(),
    price: z.number().min(1).max(10_000),
    reason: z.string().trim().min(3).max(80),
  }),
});
export type Integrations = z.infer<typeof integrationsSchema>;

export const SECRET_KEYS = ['imeiToken', 'cpfToken', 'mpAccessToken', 'mpWebhookSecret'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

const DEFAULTS: Integrations = {
  imei: { mode: isProd ? 'manual' : 'mock', apiUrl: '' },
  cpf: { enabled: false, urlTemplate: '' },
  mercadoPago: { enabled: false, price: 9.99, reason: 'Contrato Salvo · assinatura mensal' },
};

interface Stored { config: Integrations; secrets: Partial<Record<SecretKey, string>> }
const ROW = 'integrations';
const AAD_TENANT = 'platform';
let memo: { at: number; value: Stored } | null = null;

async function load(): Promise<Stored> {
  if (memo && Date.now() - memo.at < 30_000) return memo.value;
  const row = await withSystem((tx) => tx.platformSetting.findUnique({ where: { id: ROW } }));
  const data = (row?.data ?? {}) as Partial<Stored>;
  const parsed = integrationsSchema.safeParse({ ...DEFAULTS, ...(data.config ?? {}) });
  const value: Stored = { config: parsed.success ? parsed.data : DEFAULTS, secrets: data.secrets ?? {} };
  memo = { at: Date.now(), value };
  return value;
}

export async function getIntegrations() {
  return (await load()).config;
}

/** Segredo decifrado para uso interno (nunca devolvido pela API). */
export async function getSecret(k: SecretKey): Promise<string | null> {
  const enc = (await load()).secrets[k];
  if (!enc) return null;
  try {
    return vault.dec(AAD_TENANT, `integration.${k}`, enc);
  } catch {
    return null;
  }
}

/** Visão para o admin: configuração + quais segredos estão definidos (com os 4 últimos caracteres). */
export async function integrationsView() {
  const s = await load();
  const secrets: Record<SecretKey, { set: boolean; hint: string | null }> = {} as never;
  for (const k of SECRET_KEYS) {
    const v = await getSecret(k);
    secrets[k] = { set: !!v, hint: v ? `…${v.slice(-4)}` : null };
  }
  return { config: s.config, secrets };
}

/** Salva configuração. Segredo: string nova substitui, "" apaga, ausente mantém. */
export async function saveIntegrations(config: Integrations, secrets: Partial<Record<SecretKey, string>>) {
  const cur = await load();
  const next = { ...cur.secrets };
  for (const k of SECRET_KEYS) {
    const v = secrets[k];
    if (v === undefined) continue;
    if (v === '') delete next[k];
    else next[k] = vault.enc(AAD_TENANT, `integration.${k}`, v.trim());
  }
  const data = { config, secrets: next };
  await withSystem((tx) => tx.platformSetting.upsert({ where: { id: ROW }, create: { id: ROW, data }, update: { data } }));
  memo = null;
}

/** Modo efetivo da consulta de IMEI (variáveis de ambiente antigas continuam valendo como provedor). */
export async function imeiMode(): Promise<{ mode: Integrations['imei']['mode']; apiUrl: string; token: string | null }> {
  const c = (await load()).config.imei;
  if (c.mode === 'api') {
    const token = await getSecret('imeiToken');
    if (c.apiUrl && token) return { mode: 'api', apiUrl: c.apiUrl, token };
    if (env.IMEI_PROVIDER === 'http' && env.IMEI_PROVIDER_URL && env.IMEI_PROVIDER_TOKEN) return { mode: 'api', apiUrl: env.IMEI_PROVIDER_URL, token: env.IMEI_PROVIDER_TOKEN };
    return { mode: 'manual', apiUrl: '', token: null };
  }
  return { mode: c.mode, apiUrl: '', token: null };
}
