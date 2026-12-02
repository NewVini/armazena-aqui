import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Button } from './ui';

/** Pede o aceite da versão vigente dos Termos e da Política (registrado com data e IP). */
export function TermsGate({ version }: { version: string }) {
  const { user, markTermsAccepted, logout } = useAuth();
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const accept = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('/api/auth/accept-terms', { body: { version } });
      markTermsAccepted(version);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Não foi possível registrar o aceite. Tente de novo.');
      setBusy(false);
    }
  };
  return (
    <div className="center">
      <div className="card auth-card terms-gate">
        <div className="logo" style={{ padding: '0 0 14px' }}><span className="mark">CS</span><span>Contrato Salvo</span></div>
        <h1 style={{ fontSize: 22, marginBottom: 6 }}>{user?.termsVersion ? 'Atualizamos nossos termos' : 'Antes de continuar'}</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          Para usar o painel, leia e aceite os Termos de Uso e a Política de Privacidade. Eles explicam como tratamos os dados da sua loja e dos vendedores, conforme a LGPD.
        </p>
        <div className="terms-links">
          <a href="/termos" target="_blank" rel="noopener">Ler os Termos de Uso</a>
          <a href="/privacidade" target="_blank" rel="noopener">Ler a Política de Privacidade</a>
        </div>
        <label className="terms-check">
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
          <span>Li e aceito os <Link to="/termos" target="_blank">Termos de Uso</Link> e a <Link to="/privacidade" target="_blank">Política de Privacidade</Link>.</span>
        </label>
        {err && <Alert tone="bad" icon="alert" title={err} />}
        <Button variant="primary" wide disabled={!ok} loading={busy} onClick={accept} style={{ marginTop: 14 }}>Aceitar e continuar</Button>
        <button className="link" style={{ marginTop: 10, display: 'block', marginInline: 'auto' }} onClick={() => void logout()}>Sair</button>
      </div>
    </div>
  );
}
