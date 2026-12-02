/**
 * Cliente HTTP.
 * - Access token só em memória (não vai para localStorage: protege contra roubo via XSS persistente).
 * - Refresh token em cookie httpOnly/SameSite=Strict, renovado em /api/auth/refresh (com rotação).
 * - 401 → tenta renovar uma vez (requisições simultâneas compartilham a mesma renovação).
 */
const BASE = import.meta.env.VITE_API_URL ?? '';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: 'PLATFORM_ADMIN' | 'OWNER' | 'MANAGER' | 'ATTENDANT';
  tenantId: string | null;
  mustChangePassword: boolean;
  termsVersion?: string | null;
  /** Sessão com verificação em duas etapas ativa. */
  mfa?: boolean;
  /** Perfil que só usa o painel com 2FA (admin da plataforma). */
  mfaRequired?: boolean;
}
/** Senha certa de conta com 2FA: falta o código do app. */
export interface MfaChallenge {
  mfaRequired: true;
  ticket: string;
}
export interface AuthResult {
  accessToken: string;
  user: SessionUser;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

let token: string | null = null;
let onExpired: (() => void) | null = null;
let refreshing: Promise<AuthResult | null> | null = null;

export const session = {
  set: (t: string | null) => {
    token = t;
  },
  onExpired: (fn: () => void) => {
    onExpired = fn;
  },
};

export function refreshSession(): Promise<AuthResult | null> {
  refreshing ??= fetch(`${BASE}/api/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'x-requested-with': 'aq-web' } })
    .then(async (r) => (r.status === 200 ? ((await r.json()) as AuthResult) : null))
    .catch(() => null)
    .then((res) => {
      token = res?.accessToken ?? null;
      return res;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

interface Opts {
  method?: string;
  body?: unknown;
  form?: FormData;
  auth?: boolean;
  signal?: AbortSignal;
}

async function request(path: string, o: Opts, retry = true): Promise<Response> {
  const headers: Record<string, string> = {};
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method: o.method ?? (o.body !== undefined || o.form ? 'POST' : 'GET'),
    headers,
    body: o.form ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
    credentials: 'include',
    signal: o.signal,
  });
  if (res.status === 401 && o.auth !== false && retry) {
    if (await refreshSession()) return request(path, o, false);
    onExpired?.();
  }
  if (!res.ok) {
    let j: { code?: string; message?: string; details?: unknown } = {};
    try {
      j = await res.json();
    } catch {
      /* sem corpo */
    }
    // 2FA virou obrigatório com a sessão aberta: mostra a tela de ativação.
    if (j.code === 'MFA_REQUIRED') window.dispatchEvent(new Event('cs-mfa-required'));
    throw new ApiError(res.status, j.code ?? 'ERROR', j.message ?? 'Erro inesperado. Tente novamente.', j.details);
  }
  return res;
}

export async function api<T>(path: string, o: Opts = {}): Promise<T> {
  const r = await request(path, o);
  return (r.status === 204 ? undefined : await r.json()) as T;
}

export async function apiBlob(path: string, o: Opts = {}): Promise<Blob> {
  return (await request(path, o)).blob();
}

/** Baixa um arquivo protegido (PDF, CSV) usando o token em memória. */
export async function download(path: string, filename: string) {
  const blob = await apiBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
