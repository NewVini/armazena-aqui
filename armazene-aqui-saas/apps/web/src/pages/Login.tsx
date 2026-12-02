import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';
import { Alert, Button, TextField } from '../components/ui';
import { CookieConsent } from '../components/CookieConsent';

export default function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const u = await login(email, password);
      nav(u.mustChangePassword ? '/senha' : from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível entrar. Verifique sua conexão.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <form className="card auth-card" onSubmit={submit} noValidate>
        <div className="logo" style={{ padding: '0 0 18px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
        <h1 style={{ fontSize: 24, marginBottom: 6 }}>Entrar</h1>
        <p className="muted" style={{ marginTop: 0 }}>Acesse o painel da sua loja.</p>
        <TextField label="E-mail" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField label="Senha" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Alert tone="bad" icon="alert" title={error} />}
        <Button type="submit" variant="primary" wide loading={busy} style={{ marginTop: 16 }}>Entrar</Button>
        <p className="hint" style={{ textAlign: 'center' }}>Conexão protegida. Após várias tentativas erradas o acesso é bloqueado por alguns minutos.</p>
        <p className="hint" style={{ textAlign: 'center', marginTop: 10 }}><Link to="/termos">Termos de Uso</Link> · <Link to="/privacidade">Política de Privacidade</Link></p>
        <p style={{ textAlign: 'center', margin: '14px 0 0', fontSize: 14.5 }}>Ainda não tem conta? <Link to="/cadastro" style={{ fontWeight: 600, color: 'var(--brand-ink, inherit)' }}>Criar conta grátis</Link></p>
      </form>
      <CookieConsent />
    </div>
  );
}
