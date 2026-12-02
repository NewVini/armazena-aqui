import { useState, type FormEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api, ApiError, type AuthResult } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button, TextField, copyText, useToast } from './ui';

const onlyDigits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
const groups = (s: string) => s.replace(/(.{4})/g, '$1 ').trim();

/** Campo do código de 6 dígitos (o celular sugere o código vindo do app/SMS com one-time-code). */
export function CodeField({ value, onChange, label = 'Código de 6 dígitos', autoFocus }: { value: string; onChange: (v: string) => void; label?: string; autoFocus?: boolean }) {
  return (
    <TextField
      label={label}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="\d{6}"
      maxLength={6}
      placeholder="000000"
      autoFocus={autoFocus}
      value={value}
      onChange={(e) => onChange(onlyDigits(e.target.value))}
      style={{ letterSpacing: '.35em', fontSize: 20, fontVariantNumeric: 'tabular-nums' }}
    />
  );
}

/** Lista dos códigos de recuperação, com copiar e baixar. Só aparece uma vez. */
export function RecoveryCodes({ codes, onDone, doneLabel = 'Guardei os códigos' }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const toast = useToast();
  const [saved, setSaved] = useState(false);
  const text = `Contrato Salvo - códigos de recuperação (cada um vale uma vez)\n\n${codes.join('\n')}\n`;
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'contrato-salvo-codigos-recuperacao.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="mfa-rc">
      <Alert tone="warn" icon="key" title="Guarde estes códigos agora">Se perder o celular, cada código abre sua conta uma única vez. Eles não aparecem de novo.</Alert>
      <ol className="mfa-codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
      <div className="row" style={{ gap: 8 }}>
        <Button size="sm" icon="copy" onClick={() => copyText(codes.join('\n'), toast, 'Códigos copiados')}>Copiar</Button>
        <Button size="sm" icon="download" onClick={download}>Baixar .txt</Button>
      </div>
      <label className="terms-check" style={{ marginTop: 14 }}>
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>Salvei os códigos em um lugar seguro (gerenciador de senhas ou papel guardado).</span>
      </label>
      <Button variant="primary" wide disabled={!saved} onClick={onDone} style={{ marginTop: 12 }}>{doneLabel}</Button>
    </div>
  );
}

/** Ativação: QR code → código do app → códigos de recuperação. */
export function TwoFactorSetup({ onDone }: { onDone: () => void }) {
  const { applySession } = useAuth();
  const toast = useToast();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<AuthResult | null>(null);

  const start = async () => {
    setBusy(true);
    setErr('');
    try {
      setSetup(await api<{ secret: string; uri: string }>('/api/auth/2fa/setup', { method: 'POST' }));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível começar. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return setErr('Digite os 6 números que aparecem no app.');
    setBusy(true);
    setErr('');
    try {
      const r = await api<AuthResult & { recoveryCodes: string[] }>('/api/auth/2fa/enable', { body: { code } });
      setCodes(r.recoveryCodes);
      // Aplica a sessão nova só no fim, para a tela de ativação obrigatória não sumir antes dos códigos.
      setPending(r);
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : 'Não foi possível ativar.');
    } finally {
      setBusy(false);
    }
  };
  if (codes) {
    return (
      <RecoveryCodes
        codes={codes}
        doneLabel="Concluir"
        onDone={() => {
          if (pending) applySession(pending);
          toast('Verificação em duas etapas ativada');
          onDone();
        }}
      />
    );
  }
  if (!setup) {
    return (
      <>
        <ol className="mfa-steps">
          <li>Instale um app autenticador no celular: Google Authenticator, Microsoft Authenticator, Authy ou o do seu gerenciador de senhas.</li>
          <li>Leia o QR code que vamos mostrar.</li>
          <li>Digite o código de 6 números que o app gerar.</li>
        </ol>
        {err && <Alert tone="bad" icon="alert" title={err} />}
        <Button variant="primary" icon="shield" loading={busy} onClick={start}>Mostrar QR code para escanear</Button>
      </>
    );
  }
  return (
    <form onSubmit={confirm} className="mfa-setup">
      <div className="mfa-qr">
        <QRCodeSVG value={setup.uri} size={184} marginSize={2} title="QR code para o app autenticador" />
        <div>
          <p style={{ marginTop: 0 }}>Abra o app autenticador, toque em <b>+</b> e leia o QR code.</p>
          <p className="hint">Não consegue ler? Digite esta chave no app:</p>
          <button type="button" className="mfa-secret" onClick={() => copyText(setup.secret, toast, 'Chave copiada')} title="Copiar chave">
            <code>{groups(setup.secret)}</code>
          </button>
        </div>
      </div>
      <CodeField value={code} onChange={setCode} autoFocus />
      {err && <Alert tone="bad" icon="alert" title={err} />}
      <Button type="submit" variant="primary" wide loading={busy} disabled={code.length !== 6} style={{ marginTop: 12 }}>Confirmar e ativar</Button>
    </form>
  );
}

/** Perfil com 2FA obrigatório e ainda sem app cadastrado: só entra no painel depois de escanear. */
export function MfaGate() {
  const { logout, user } = useAuth();
  const admin = user?.role === 'PLATFORM_ADMIN';
  return (
    <div className="center">
      <div className="card auth-card terms-gate">
        <div className="logo" style={{ padding: '0 0 14px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
        <h1 style={{ fontSize: 22, marginBottom: 6 }}>{admin ? 'Proteja o acesso de administrador' : 'Proteja o acesso à sua loja'}</h1>
        <p className="muted" style={{ marginTop: 0 }}>{admin ? 'O painel da plataforma vê dados de todas as lojas.' : 'Sua conta guarda documentos e contratos dos seus clientes.'} Para entrar, escaneie o QR code com um app autenticador: além da senha, pediremos um código do seu celular.</p>
        <TwoFactorSetup onDone={() => undefined} />
        <button className="link" style={{ marginTop: 12, display: 'block', marginInline: 'auto' }} onClick={() => void logout()}>Sair</button>
      </div>
    </div>
  );
}
