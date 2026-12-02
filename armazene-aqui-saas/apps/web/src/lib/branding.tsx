import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useAuth } from './auth';
import { onColor } from './format';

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
    applyBrandColors(b.primaryColor, b.accentColor);
    document.title = b.displayName;
  }, [b.primaryColor, b.accentColor, b.displayName]);
  return <Ctx.Provider value={b}>{children}</Ctx.Provider>;
}

export const useBranding = () => useContext(Ctx);
