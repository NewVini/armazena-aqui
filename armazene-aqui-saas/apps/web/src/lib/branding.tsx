import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { onColor } from './format';
import { restorePlatformTheme } from './theme';

/** Cores de fábrica da marca da loja: loja que nunca mudou segue o tema da plataforma. */
const FACTORY = { primary: '#ff7a00', accent: '#1f2937' };
export const hasCustomColors = (b: Pick<Branding, 'primaryColor' | 'accentColor'>) =>
  b.primaryColor.toLowerCase() !== FACTORY.primary || b.accentColor.toLowerCase() !== FACTORY.accent;

export interface Branding {
  displayName: string;
  primaryColor: string;
  accentColor: string;
  logoUrl: string | null;
  company: { name: string; legalName: string; cnpj: string; address: string; city: string; plan: string };
  settings: { requireSellerDocument: boolean };
  entities: StoreEntity[];
}
export interface StoreEntity { id: string; legalName: string; document: string; address: string; city: string }

const DEFAULT: Branding = {
  displayName: 'Contrato Salvo',
  primaryColor: '#FF7A00',
  accentColor: '#1F2937',
  logoUrl: null,
  company: { name: '', legalName: '', cnpj: '', address: '', city: '', plan: '' },
  settings: { requireSellerDocument: false },
  entities: [],
};

const Ctx = createContext<Branding>(DEFAULT);

export function applyBrandColors(primary: string, accent?: string) {
  const s = document.documentElement.style;
  s.setProperty('--brand', primary);
  s.setProperty('--on-brand', onColor(primary));
  if (accent) s.setProperty('--accent', accent);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', primary);
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ['branding'], queryFn: () => api<Branding>('/api/branding'), enabled: !!user?.tenantId, staleTime: 5 * 60_000 });
  const b = q.data ?? DEFAULT;
  useEffect(() => {
    if (q.data && hasCustomColors(q.data)) applyBrandColors(q.data.primaryColor, q.data.accentColor);
    else restorePlatformTheme();
    document.title = b.displayName;
    return () => restorePlatformTheme();
  }, [q.data, b.displayName]);
  return <Ctx.Provider value={b}>{children}</Ctx.Provider>;
}

export const useBranding = () => useContext(Ctx);
