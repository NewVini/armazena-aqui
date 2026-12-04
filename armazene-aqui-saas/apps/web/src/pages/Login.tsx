import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError, type SessionUser } from '../lib/api';
import { Alert, Button, TextField } from '../components/ui';
import { CookieConsent } from '../components/CookieConsent';
import { CodeField } from '../components/TwoFactor';

/**
 * Para onde ir depois de entrar. O endereço guardado pode ser de outra conta usada neste navegador
 * (ex.: o admin saiu e um lojista entrou): endereço do admin nunca vale para loja, nem o contrário.
 */
const destination = (u: SessionUser, from: string) => {
  if (u.mustChangePassword) return '/senha';
  const admin = u.role === 'PLATFORM_ADMIN';
  const shared = /^\/(?:senha|conta)(?:\/|$)/.test(from);
  return shared || from.startsWith('/plataforma') === admin ? from : '/';
};

export default function Login() {
  const { user, login, verifyMfa } = useAuth();
  const nav = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);

  if (user) return <Navigate to={destination(user, from)} replace />;

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!ticket) return;
    setBusy(true);
    setError('');
    try {
      const u = await verifyMfa(ticket, code);
      nav(destination(u, from), { replace: true });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Não foi possível verificar. Verifique sua conexão.';
      setError(msg);
      setCode('');
      // Verificação expirada ou muitos erros: volta para a senha.
      if (err instanceof ApiError && /senha de novo|Muitas tentativas/.test(msg)) {
        setTicket(null);
        setPassword('');
      }
    } finally {
      setBusy(false);
    }
  };

  if (ticket) {
    return (
      <div className="center">
        <form className="card auth-card" onSubmit={submitCode} noValidate>
          <div className="logo" style={{ padding: '0 0 18px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
          <h1 style={{ fontSize: 24, marginBottom: 6 }}>Verificação em duas etapas</h1>
          <p className="muted" style={{ marginTop: 0 }}>{useRecovery ? 'Digite um dos códigos de recuperação que você guardou (cada um vale uma vez).' : 'Abra o app autenticador no celular e digite o código de 6 números do Contrato Salvo.'}</p>
          {useRecovery ? (
            <TextField label="Código de recuperação" autoComplete="off" placeholder="XXXX-XXXX" maxLength={9} autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          ) : (
            <CodeField value={code} onChange={setCode} autoFocus />
          )}
          {error && <Alert tone="bad" icon="alert" title={error} />}
          <Button type="submit" variant="primary" wide loading={busy} disabled={useRecovery ? code.replace(/[^A-Z0-9]/g, '').length !== 8 : code.length !== 6} style={{ marginTop: 16 }}>Verificar</Button>
          <p className="hint" style={{ textAlign: 'center', marginTop: 12 }}>
            <button type="button" className="link" onClick={() => { setUseRecovery((v) => !v); setCode(''); setError(''); }}>{useRecovery ? 'Usar o código do app' : 'Perdi o celular: usar código de recuperação'}</button>
            {' · '}
            <button type="button" className="link" onClick={() => { setTicket(null); setCode(''); setPassword(''); setError(''); }}>Voltar</button>
          </p>
        </form>
        <CookieConsent />
      </div>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await login(email, password);
      if ('ticket' in r) {
        setTicket(r.ticket);
        setCode('');
        setUseRecovery(false);
        return;
      }
      nav(destination(r, from), { replace: true });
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
        <p style={{ margin: '6px 0 0', textAlign: 'right', fontSize: 14 }}><Link to="/esqueci-senha" state={{ email }}>Esqueci minha senha</Link></p>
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
