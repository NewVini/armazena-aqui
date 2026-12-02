import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, refreshSession, session, type AuthResult, type MfaChallenge, type SessionUser } from './api';

type Role = SessionUser['role'];
const RANK: Record<Role, number> = { ATTENDANT: 1, MANAGER: 2, OWNER: 3, PLATFORM_ADMIN: 4 };

interface AuthCtx {
  user: SessionUser | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<SessionUser | MfaChallenge>;
  verifyMfa: (ticket: string, code: string) => Promise<SessionUser>;
  /** Troca a sessão por uma nova emitida pelo servidor (ex.: depois de ativar o 2FA). */
  applySession: (r: AuthResult) => void;
  logout: () => Promise<void>;
  can: (min: Role) => boolean;
  markPasswordChanged: () => void;
  markTermsAccepted: (version: string) => void;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    session.onExpired(() => {
      session.set(null);
      setUser(null);
      qc.clear();
    });
    refreshSession().then((r) => {
      if (r) setUser(r.user);
      setReady(true);
    });
  }, [qc]);

  useEffect(() => {
    const on = () => setUser((u) => (u ? { ...u, mfa: false, mfaRequired: true } : u));
    window.addEventListener('cs-mfa-required', on);
    return () => window.removeEventListener('cs-mfa-required', on);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<AuthResult | MfaChallenge>('/api/auth/login', { body: { email, password }, auth: false });
    if ('ticket' in r) return r;
    session.set(r.accessToken);
    setUser(r.user);
    return r.user;
  }, []);

  const verifyMfa = useCallback(async (ticket: string, code: string) => {
    const r = await api<AuthResult>('/api/auth/login/2fa', { body: { ticket, code }, auth: false });
    session.set(r.accessToken);
    setUser(r.user);
    return r.user;
  }, []);

  const applySession = useCallback((r: AuthResult) => {
    session.set(r.accessToken);
    setUser(r.user);
  }, []);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST', auth: false }).catch(() => undefined);
    session.set(null);
    setUser(null);
    qc.clear();
  }, [qc]);

  const value = useMemo<AuthCtx>(
    () => ({
      user,
      ready,
      login,
      verifyMfa,
      applySession,
      logout,
      can: (min) => !!user && RANK[user.role] >= RANK[min],
      markPasswordChanged: () => setUser(null),
      markTermsAccepted: (version: string) => setUser((u) => (u ? { ...u, termsVersion: version } : u)),
    }),
    [user, ready, login, verifyMfa, applySession, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth fora do AuthProvider');
  return c;
}
