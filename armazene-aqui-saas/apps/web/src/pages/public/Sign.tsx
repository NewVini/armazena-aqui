/**
 * Tela do cliente (abre pelo QR Code, sem login).
 * Fluxo: revisar contrato → aceitar → selfie (câmera frontal ou arquivo) → validação no servidor → assinado.
 * Para prova de vida certificada, troque a captura simples pelo SDK do provedor de biometria
 * e envie o sessionId junto (o servidor confirma o resultado direto com o provedor).
 */
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { applyBrandColors } from '../../lib/branding';
import { brl, fDateTime, initials } from '../../lib/format';
import { Icon } from '../../components/Icon';
import { Alert, Button, Spinner } from '../../components/ui';

interface SignInfo {
  brand: { name: string; primaryColor: string; logoUrl: string | null };
  number: string;
  status: 'PENDING' | 'SIGNED';
  signedAt?: string;
  sellerFirstName?: string;
  device?: string;
  imeiEnding?: string;
  price?: number;
  paymentMethod?: string;
  text?: string;
  consentText?: string;
  attemptsLeft?: number;
}

export default function Sign() {
  const { token = '' } = useParams();
  const q = useQuery({ queryKey: ['sign', token], queryFn: () => api<SignInfo>(`/api/public/sign/${token}`, { auth: false }), retry: false, staleTime: Infinity });
  const [screen, setScreen] = useState<'review' | 'selfie' | 'sending' | 'done'>('review');
  const [agree, setAgree] = useState(false);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ signedAt: string; score: number } | null>(null);

  useEffect(() => {
    if (q.data) {
      applyBrandColors(q.data.brand.primaryColor);
      document.title = `Assinatura · ${q.data.brand.name}`;
    }
  }, [q.data]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const setShot = (b: Blob) => {
    setPhoto(b);
    setPreview(URL.createObjectURL(b));
    setError('');
  };

  const send = async () => {
    if (!photo) return;
    setScreen('sending');
    const fd = new FormData();
    fd.append('consent', 'true');
    fd.append('selfie', photo, 'selfie.jpg');
    try {
      const r = await api<{ signedAt: string; score: number }>(`/api/public/sign/${token}`, { form: fd, auth: false });
      setResult(r);
      setScreen('done');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Falha de conexão. Tente novamente.');
      setScreen('selfie');
      setPhoto(null);
      setPreview(null);
    }
  };

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) {
    return (
      <div className="center">
        <div className="card auth-card" style={{ textAlign: 'center' }}>
          <Icon name="alert" />
          <h2 style={{ margin: '8px 0' }}>Link indisponível</h2>
          <p className="muted">{q.error instanceof ApiError ? q.error.message : 'Não foi possível abrir o contrato.'}</p>
        </div>
      </div>
    );
  }
  const d = q.data;

  return (
    <div className="signer">
      <header className="signer-h">
        <span className="mark" style={{ background: '#fff', color: 'var(--brand)' }}>{d.brand.logoUrl ? <img src={d.brand.logoUrl} alt="" /> : initials(d.brand.name)}</span>
        {d.brand.name}
      </header>
      <main className="signer-b">
        {(d.status === 'SIGNED' || screen === 'done') && (
          <>
            <div className="okc"><Icon name="check" /></div>
            <h2 style={{ textAlign: 'center' }}>Contrato assinado</h2>
            <p style={{ textAlign: 'center' }}>
              Contrato {d.number} assinado em {fDateTime(result?.signedAt ?? d.signedAt ?? new Date())}. Você pode pedir uma cópia à loja.
            </p>
          </>
        )}

        {d.status === 'PENDING' && screen === 'review' && (
          <>
            <h2>Olá, {d.sellerFirstName}. Confira e assine seu contrato</h2>
            <p>{d.brand.name} está comprando seu aparelho. Revise os dados antes de continuar.</p>
            <div className="box">
              <dl className="dl">
                <dt>Aparelho</dt><dd>{d.device}</dd>
                <dt>IMEI final</dt><dd className="mono">…{d.imeiEnding}</dd>
                <dt>Valor a receber</dt><dd>{brl(d.price ?? 0)}</dd>
                <dt>Pagamento</dt><dd>{d.paymentMethod}</dd>
              </dl>
            </div>
            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Ler contrato completo</summary>
              <div className="contract-txt">{d.text}</div>
            </details>
            <label className="chk"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> {d.consentText}</label>
            <p className="hint" style={{ marginTop: 6 }}>Seus dados e sua imagem são tratados pela loja conforme a LGPD. Veja a <a href="/privacidade" target="_blank" rel="noopener">Política de Privacidade</a> e seus direitos.</p>
            <Button variant="primary" wide disabled={!agree} onClick={() => setScreen('selfie')} style={{ marginTop: 'auto' }}>Continuar</Button>
          </>
        )}

        {d.status === 'PENDING' && (screen === 'selfie' || screen === 'sending') && (
          <>
            <h2>Validação facial</h2>
            <p>Posicione o rosto no círculo, em local iluminado, sem óculos escuros ou boné.</p>
            {screen === 'sending' ? (
              <>
                <div className="face scan">{preview && <img src={preview} alt="" />}</div>
                <p style={{ textAlign: 'center' }}>Validando e registrando a assinatura…</p>
              </>
            ) : preview ? (
              <>
                <div className="face"><img src={preview} alt="Sua selfie" /></div>
                <Button variant="primary" wide onClick={send}>Enviar e assinar</Button>
                <Button wide onClick={() => { setPhoto(null); setPreview(null); }}>Tirar outra</Button>
              </>
            ) : (
              <Camera onShot={setShot} />
            )}
            {error && <Alert tone="bad" icon="alert" title={error} />}
          </>
        )}
      </main>
    </div>
  );
}

/** Câmera frontal com getUserMedia; se indisponível, usa o seletor de arquivo com captura frontal. */
function Camera({ onShot }: { onShot: (b: Blob) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let s: MediaStream | null = null;
    if (!navigator.mediaDevices?.getUserMedia) { setFailed(true); return; }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 960 } }, audio: false })
      .then((st) => { s = st; setStream(st); })
      .catch(() => setFailed(true));
    return () => s?.getTracks().forEach((t) => t.stop());
  }, []);
  useEffect(() => {
    if (video.current && stream) video.current.srcObject = stream;
  }, [stream]);

  const capture = () => {
    const v = video.current;
    if (!v) return;
    const size = Math.min(v.videoWidth, v.videoHeight);
    const c = document.createElement('canvas');
    c.width = c.height = Math.min(size, 960);
    const g = c.getContext('2d')!;
    g.translate(c.width, 0);
    g.scale(-1, 1); // espelha como o preview
    g.drawImage(v, (v.videoWidth - size) / 2, (v.videoHeight - size) / 2, size, size, 0, 0, c.width, c.height);
    c.toBlob((b) => b && onShot(b), 'image/jpeg', 0.9);
  };

  return (
    <>
      <div className="face">{stream && !failed ? <video ref={video} autoPlay playsInline muted /> : <Icon name="face" />}</div>
      {stream && !failed && <Button variant="primary" wide icon="camera" onClick={capture}>Tirar selfie</Button>}
      <label className={`btn wide${failed ? ' primary' : ''}`}>
        {failed ? 'Abrir câmera' : 'Usar a câmera do sistema'}
        <input type="file" accept="image/*" capture="user" hidden onChange={(e) => e.target.files?.[0] && onShot(e.target.files[0])} />
      </label>
    </>
  );
}
