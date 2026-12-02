/**
 * Consentimento de cookies e armazenamento local (LGPD). Guardado só neste navegador.
 * Hoje a plataforma usa apenas itens necessários e, com permissão, de preferências.
 * Se um dia entrar estatística ou publicidade, suba CONSENT_VERSION para perguntar de novo.
 */
export const CONSENT_VERSION = 1;
const KEY = 'cs-cookies';

export type Category = 'necessary' | 'preferences' | 'statistics' | 'marketing';
export interface Consent { v: number; preferences: boolean; statistics: boolean; marketing: boolean; at: string }

export function readConsent(): Consent | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Consent | null;
    return c && c.v === CONSENT_VERSION ? c : null;
  } catch {
    return null;
  }
}

export function saveConsent(c: Omit<Consent, 'v' | 'at'>) {
  const value: Consent = { ...c, v: CONSENT_VERSION, at: new Date().toISOString() };
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
    if (!c.preferences) localStorage.removeItem('cs-site');
  } catch {
    /* navegação privada: vale só nesta visita */
  }
  window.dispatchEvent(new CustomEvent('cs-consent', { detail: value }));
}

export function allows(cat: Category) {
  if (cat === 'necessary') return true;
  return !!readConsent()?.[cat];
}

/** Reabre o aviso (link "Preferências de cookies" no rodapé). */
export const openCookieSettings = () => window.dispatchEvent(new Event('cs-open-cookies'));
