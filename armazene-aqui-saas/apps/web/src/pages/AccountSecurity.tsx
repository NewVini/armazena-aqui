import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { api, ApiError, type AuthResult } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fDateTime } from '../lib/format';
import { Alert, Badge, Button, Card, Modal, PageHead, Spinner, TextField, useToast } from '../components/ui';
import { CodeField, RecoveryCodes, TwoFactorSetup } from '../components/TwoFactor';

interface Status { enabled: boolean; enabledAt: string | null; recoveryLeft: number; required: boolean }

export default function AccountSecurity() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['2fa'], queryFn: () => api<Status>('/api/auth/2fa') });
  const [modal, setModal] = useState<'disable' | 'codes' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['2fa'] });
  // Lojas não usam 2FA (desligado pela plataforma): a tela não se aplica.
  if (user && user.role !== 'PLATFORM_ADMIN' && !user.mfa && !user.mfaRequired) return <Navigate to="/" replace />;

  return (
    <>
      <PageHead title="Segurança da conta" sub="Verificação em duas etapas: além da senha, um código do seu celular a cada login." />
      <Card title="Verificação em duas etapas (2FA)" action={q.data && <Badge tone={q.data.enabled ? 'ok' : 'warn'}>{q.data.enabled ? 'Ativa' : 'Desativada'}</Badge>}>
        {!q.data ? (
          <Spinner />
        ) : q.data.enabled ? (
          <>
            <p style={{ marginTop: 0 }}>Ativa desde {q.data.enabledAt ? fDateTime(q.data.enabledAt) : '—'}. Cada login pede o código do app autenticador.</p>
            {q.data.recoveryLeft <= 3 && <Alert tone="warn" icon="alert" title={`Restam ${q.data.recoveryLeft} código(s) de recuperação`}>Gere novos para não ficar sem acesso se perder o celular.</Alert>}
            <p className="hint">Códigos de recuperação restantes: <b>{q.data.recoveryLeft}</b> de 10.</p>
            <div className="row" style={{ gap: 8 }}>
              <Button icon="refresh" onClick={() => setModal('codes')}>Gerar novos códigos de recuperação</Button>
              {!q.data.required && <Button variant="danger" onClick={() => setModal('disable')}>Desativar</Button>}
            </div>
            {q.data.required && <p className="hint" style={{ marginTop: 10 }}>Obrigatória para administradores da plataforma.</p>}
          </>
        ) : (
          <>
            <p style={{ marginTop: 0 }}>Mesmo que alguém descubra sua senha, não entra sem o código que só o seu celular gera. Recomendado para donos e gerentes.</p>
            <TwoFactorSetup onDone={refresh} />
          </>
        )}
      </Card>
      {modal === 'disable' && <DisableModal onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); }} />}
      {modal === 'codes' && <NewCodesModal onClose={() => { setModal(null); refresh(); }} />}
    </>
  );
}

function DisableModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { applySession } = useAuth();
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr('');
    try {
      applySession(await api<AuthResult>('/api/auth/2fa/disable', { body: { password, code } }));
      toast('Verificação em duas etapas desativada');
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível desativar.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Desativar verificação em duas etapas" onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="danger" loading={busy} disabled={!password || code.length < 6} onClick={submit}>Desativar</Button></>}>
      <p style={{ marginTop: 0 }}>Sua conta volta a depender só da senha. Confirme que é você:</p>
      <TextField label="Senha" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <TextField label="Código do app ou de recuperação" autoComplete="one-time-code" maxLength={9} value={code} onChange={(e) => setCode(e.target.value.trim())} />
      {err && <Alert tone="bad" icon="alert" title={err} />}
    </Modal>
  );
}

function NewCodesModal({ onClose }: { onClose: () => void }) {
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setErr('');
    try {
      setCodes((await api<{ recoveryCodes: string[] }>('/api/auth/2fa/recovery-codes', { body: { code } })).recoveryCodes);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível gerar.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Novos códigos de recuperação" onClose={onClose} footer={!codes && <><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={code.length !== 6} onClick={submit}>Gerar</Button></>}>
      {codes ? (
        <RecoveryCodes codes={codes} onDone={onClose} doneLabel="Concluir" />
      ) : (
        <>
          <p style={{ marginTop: 0 }}>Os códigos antigos param de valer. Digite o código atual do app:</p>
          <CodeField value={code} onChange={setCode} autoFocus />
          {err && <Alert tone="bad" icon="alert" title={err} />}
        </>
      )}
    </Modal>
  );
}
