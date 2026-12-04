import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { Alert, Button, TextField } from '../../components/ui';

export default function ForgotPassword() {
  const start = (useLocation().state as { email?: string } | null)?.email ?? '';
  const [email, setEmail] = useState(start);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Digite o e-mail que você usa para entrar.');
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/forgot', { body: { email: email.trim() }, auth: false });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Não foi possível enviar. Verifique sua conexão.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center">
      <form className="card auth-card" onSubmit={submit} noValidate>
        <div className="logo" style={{ padding: '0 0 18px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
        {sent ? (
          <>
            <h1 style={{ fontSize: 24, marginBottom: 6 }}>Confira seu e-mail</h1>
            <p className="muted" style={{ marginTop: 0 }}>Se houver uma conta com <b>{email.trim()}</b>, você vai receber em instantes um link para criar uma nova senha. Ele vale por 30 minutos.</p>
            <Alert tone="warn" icon="alert" title="Não chegou?">Olhe a caixa de spam e as promoções. Você pode pedir de novo daqui a 1 minuto.</Alert>
            <Button wide style={{ marginTop: 16 }} onClick={() => setSent(false)}>Usar outro e-mail</Button>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 24, marginBottom: 6 }}>Esqueci minha senha</h1>
            <p className="muted" style={{ marginTop: 0 }}>Digite o e-mail da sua conta. Vamos enviar um link para você criar uma nova senha.</p>
            <TextField label="E-mail" type="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
            {error && <Alert tone="bad" icon="alert" title={error} />}
            <Button type="submit" variant="primary" wide loading={busy} style={{ marginTop: 16 }}>Enviar link</Button>
          </>
        )}
        <p className="hint" style={{ textAlign: 'center', marginTop: 14 }}><Link to="/login">Voltar para o login</Link></p>
      </form>
    </div>
  );
}
