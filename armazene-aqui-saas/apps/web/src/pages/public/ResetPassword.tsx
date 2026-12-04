import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Alert, Button, Spinner, TextField } from '../../components/ui';

/**
 * O código chega depois do "#" no link do e-mail. Ler não pode apagar nada: o React pode desenhar a tela
 * mais de uma vez antes de mostrar. Fica guardado aqui (só na memória desta aba) e sai da barra depois.
 */
let captured = '';
function readToken() {
  const t = new URLSearchParams(window.location.hash.slice(1)).get('t');
  if (t) captured = t;
  return captured;
}

export default function ResetPassword() {
  const { user, logout } = useAuth();
  const [token] = useState(readToken);
  const check = useQuery({ queryKey: ['reset-check', token], queryFn: () => api<{ email: string; name: string }>('/api/auth/reset/check', { body: { token }, auth: false }), enabled: token.length >= 30, retry: false, staleTime: Infinity });
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, []);
  // Outra conta aberta neste navegador sai: a troca encerra as sessões e evita entrar na conta errada.
  useEffect(() => { if (done && user) void logout(); }, [done, user, logout]);

  const rule = pass.length >= 10 && /[a-zA-Z]/.test(pass) && /\d/.test(pass);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rule) return setError('A senha precisa de pelo menos 10 caracteres, com letras e números.');
    if (pass !== again) return setError('As duas senhas não são iguais.');
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/reset', { body: { token, password: pass }, auth: false });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? (err.code === 'VALIDATION' ? 'A senha precisa de pelo menos 10 caracteres, com letras e números.' : err.message) : 'Não foi possível salvar. Verifique sua conexão.');
    } finally {
      setBusy(false);
    }
  };

  const invalid = token.length < 30 || check.isError;
  return (
    <div className="center">
      <form className="card auth-card" onSubmit={submit} noValidate>
        <div className="logo" style={{ padding: '0 0 18px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
        {done ? (
          <>
            <h1 style={{ fontSize: 24, marginBottom: 6 }}>Senha alterada</h1>
            <p className="muted" style={{ marginTop: 0 }}>Pronto. Entre com a nova senha. Por segurança, as sessões abertas em outros aparelhos foram encerradas.</p>
            <Link className="btn primary wide" to="/login" style={{ marginTop: 8 }}>Entrar</Link>
          </>
        ) : invalid ? (
          <>
            <h1 style={{ fontSize: 24, marginBottom: 6 }}>Link expirado</h1>
            <p className="muted" style={{ marginTop: 0 }}>{token.length < 30 ? 'Este link está incompleto. Abra de novo pelo botão do e-mail.' : (check.error instanceof ApiError && check.error.message) || 'Este link expirou ou já foi usado.'}</p>
            <Link className="btn primary wide" to="/esqueci-senha" style={{ marginTop: 8 }}>Pedir um novo link</Link>
          </>
        ) : !check.data ? (
          <Spinner />
        ) : (
          <>
            <h1 style={{ fontSize: 24, marginBottom: 6 }}>Criar nova senha</h1>
            <p className="muted" style={{ marginTop: 0 }}>Olá, {check.data.name}. Escolha a nova senha da conta <b>{check.data.email}</b>.</p>
            <input type="email" autoComplete="username" value={check.data.email} readOnly hidden />
            <TextField label="Nova senha" type={show ? 'text' : 'password'} autoComplete="new-password" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} hint={<span className={pass && !rule ? 'err' : ''}>Mínimo de 10 caracteres, com letras e números.</span>} />
            <TextField label="Repita a nova senha" type={show ? 'text' : 'password'} autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} error={again && pass !== again ? 'As senhas não são iguais' : undefined} />
            <label className="chk" style={{ marginTop: 8 }}><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Mostrar senha</label>
            {error && <Alert tone="bad" icon="alert" title={error} />}
            <Button type="submit" variant="primary" wide loading={busy} style={{ marginTop: 16 }}>Salvar nova senha</Button>
          </>
        )}
        {!done && <p className="hint" style={{ textAlign: 'center', marginTop: 14 }}><Link to="/login">Voltar para o login</Link></p>}
      </form>
    </div>
  );
}
