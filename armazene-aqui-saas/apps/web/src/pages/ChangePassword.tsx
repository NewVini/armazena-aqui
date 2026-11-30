import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, session } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, Card, PageHead, TextField, useToast } from '../components/ui';

export default function ChangePassword() {
  const { user, markPasswordChanged } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError('A confirmação não confere');
    setBusy(true);
    setError('');
    try {
      await api('/api/auth/change-password', { body: { current, next } });
      toast('Senha alterada. Entre novamente.');
      session.set(null);
      markPasswordChanged();
      nav('/login', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Erro ao alterar a senha');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Trocar senha" sub={user?.mustChangePassword ? 'Por segurança, defina uma senha pessoal antes de continuar.' : 'Todas as outras sessões serão encerradas.'} />
      <Card className="auth-card">
        <form onSubmit={submit}>
          <TextField label="Senha atual" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          <TextField label="Nova senha" type="password" autoComplete="new-password" hint="Mínimo de 10 caracteres, com letras e números." value={next} onChange={(e) => setNext(e.target.value)} required />
          <TextField label="Confirme a nova senha" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          {error && <Alert tone="bad" icon="alert" title={error} />}
          <Button type="submit" variant="primary" wide loading={busy} style={{ marginTop: 16 }}>Salvar nova senha</Button>
        </form>
      </Card>
    </>
  );
}
