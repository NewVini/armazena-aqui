/**
 * Tema da plataforma, definido pelo admin (Site e cadastro → Tema): cor principal, cor escura, fundo e modo
 * (automático, claro ou escuro). Vale para o site, o login, o painel da plataforma e as lojas que não
 * personalizaram a própria marca. Também traz os dados públicos do site (planos, textos, dados legais).
 */
import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { onColor } from './format';
import { allows } from './consent';

export type ThemeMode = 'system' | 'light' | 'dark';
export interface Legal { company: string; document: string; address: string; email: string; dpoName: string; dpoEmail: string; forumCity: string }
export interface PublicSite {
  showPricing: boolean;
  signupEnabled: boolean;
  trialDays: number;
  defaultPlan: 'ESSENCIAL' | 'PRO' | 'REDE';
  colors: { primary: string; dark: string; background: string };
  themeMode: ThemeMode;
  headline: string;
  subheadline: string;
  whatsapp?: string;
  testimonials?: Array<{ name: string; role: string; text: string }>;
  legal: Legal;
  legalVersion: string;
  plans: Array<{ id: 'ESSENCIAL' | 'PRO' | 'REDE'; name: string; price: number; description: string; features: string[]; highlight: boolean }>;
}

const CACHE = 'cs-site';
const DARK_BG = '#0d0f13';
let current: { primary: string; dark: string; background: string; mode: ThemeMode } | null = null;

export function readSiteCache(): PublicSite | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE) ?? 'null') as PublicSite | null;
    return v?.legal && v.colors ? v : undefined;
  } catch {
    return undefined;
  }
}

export function applyPlatformTheme(t: { primary: string; dark: string; background: string; mode: ThemeMode }) {
  current = t;
  const s = document.documentElement.style;
  s.setProperty('--brand', t.primary);
  s.setProperty('--on-brand', onColor(t.primary));
  s.setProperty('--accent', t.dark);
  s.setProperty('--bg', `light-dark(${t.background}, ${DARK_BG})`);
  s.colorScheme = t.mode === 'system' ? 'light dark' : t.mode;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t.primary);
}

/** Volta às cores da plataforma (ex.: ao sair do painel de uma loja com marca própria). */
export function restorePlatformTheme() {
  if (current) applyPlatformTheme(current);
}

export function usePublicSite() {
  return useQuery({
    queryKey: ['public-site'],
    queryFn: () => api<PublicSite>('/api/public/site', { auth: false }),
    staleTime: 5 * 60_000,
    initialData: readSiteCache,
    initialDataUpdatedAt: 0,
  });
}

export function PlatformThemeProvider({ children }: { children: ReactNode }) {
  const q = usePublicSite();
  useEffect(() => {
    if (!q.data) return;
    applyPlatformTheme({ ...q.data.colors, mode: q.data.themeMode ?? 'system' });
    // Guarda só com o consentimento de "preferências" (aviso de cookies).
    if (allows('preferences')) {
      try {
        localStorage.setItem(CACHE, JSON.stringify(q.data));
      } catch {
        /* navegação privada */
      }
    }
  }, [q.data]);
  return <>{children}</>;
}
