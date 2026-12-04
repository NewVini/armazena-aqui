import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(3333),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // Quantos proxies confiáveis existem na frente da API. Padrão 1 (o nginx do container web, que grava
  // o IP real em X-Forwarded-For). "true" confiaria em qualquer X-Forwarded-For enviado pelo cliente.
  TRUST_PROXY: z
    .string()
    .default('1')
    .transform((v): boolean | number | string => (v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) ? Number(v) : v)),

  DATABASE_URL: z.string().url(), // papel aq_app (sujeito a RLS)
  DATABASE_URL_SYSTEM: z.string().url(), // papel aq_system (BYPASSRLS)
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(48, 'JWT_SECRET precisa de pelo menos 48 caracteres'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  /** Admin da plataforma só usa o painel com 2FA ativo (verificado no servidor). */
  MFA_ADMIN_REQUIRED: bool.prefault('true'),
  /** Emergência ("fui trancado para fora"): toda a defesa só observa e nenhum IP fica bloqueado. */
  SECURITY_SAFE_MODE: bool.prefault('false'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(14),

  DATA_KEYS: z.string().min(10),
  DATA_KEY_ACTIVE: z.string().default('v1'),
  BLIND_INDEX_KEY: z.string().min(32),

  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:5173'),

  /** E-mail (recuperação de senha e avisos). Vazio = envio desligado. */
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_SECURE: bool.prefault('true'),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  MAIL_FROM: z.string().default('Contrato Salvo <contato@contratosalvo.com>'),
  SIGN_LINK_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  MAX_SIGN_ATTEMPTS: z.coerce.number().int().default(5),

  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('armazene-aqui'),
  S3_ACCESS_KEY: z.string(),
  S3_SECRET_KEY: z.string(),
  S3_FORCE_PATH_STYLE: bool.prefault('true'),

  IMEI_PROVIDER: z.enum(['mock', 'http']).default('mock'),
  IMEI_PROVIDER_URL: z.string().url().optional(),
  IMEI_PROVIDER_TOKEN: z.string().optional(),
  FACE_PROVIDER: z.enum(['mock', 'http']).default('mock'),
  FACE_PROVIDER_URL: z.string().url().optional(),
  FACE_PROVIDER_TOKEN: z.string().optional(),
  FACE_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.9),
});

// Variável vazia (ex.: "IMEI_PROVIDER_URL=" no compose) conta como ausente.
const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== ''));
const parsed = schema.safeParse(raw);
if (!parsed.success) {
  console.error('Variáveis de ambiente inválidas:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = parsed.data;

if (env.NODE_ENV === 'production') {
  if (env.IMEI_PROVIDER === 'mock' || env.FACE_PROVIDER === 'mock') {
    console.warn('[ATENÇÃO] Provedor simulado de IMEI ou biometria ativo em produção.');
  }
}

export const isProd = env.NODE_ENV === 'production';
