import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { digits, fDateTime } from '../lib/format';
import { Alert, Badge, Button, Field, copyText, useToast } from './ui';

export interface ImeiResult { id: string; imei: string; status: 'REGULAR' | 'BLOCKED' | 'INVALID' | 'UNAVAILABLE'; reason: string; protocol: string | null; model: string | null; provider: string; checkedAt: string }
type Mode = 'manual' | 'api' | 'mock';

/** IMEI com dígito verificador (Luhn) correto. */
export function isValidImei(raw: string) {
  const d = digits(raw);
  if (d.length !== 15) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let n = Number(d[i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

/**
 * Consulta do IMEI. Automática quando há provedor contratado; senão, guiada:
 * o atendente abre a base nacional de aparelhos impedidos, confere e registra o resultado.
 */
export function ImeiVerify({ imei, onImei, result, onResult }: { imei: string; onImei: (v: string) => void; result: ImeiResult | null; onResult: (r: ImeiResult) => void }) {
  const toast = useToast();
  const prov = useQuery({ queryKey: ['imei-provider'], queryFn: () => api<{ mode: Mode; officialUrl: string }>('/api/imei/provider'), staleTime: 5 * 60_000 });
  const [opened, setOpened] = useState(false);
  const [protocol, setProtocol] = useState('');
  const mode = prov.data?.mode ?? 'manual';
  const valid = isValidImei(imei);

  const auto = useMutation({
    mutationFn: () => api<ImeiResult>('/api/imei/check', { body: { imei } }),
    onSuccess: onResult,
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Falha na consulta', true),
  });
  const manual = useMutation({
    mutationFn: (r: 'REGULAR' | 'BLOCKED') => api<ImeiResult>('/api/imei/manual', { body: { imei, result: r, protocol: protocol.trim() || undefined } }),
    onSuccess: (r) => { onResult(r); setOpened(false); setProtocol(''); },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Não foi possível registrar', true),
  });

  const current = result && result.imei === digits(imei) ? result : null;
  return (
    <>
      <Field label="IMEI" htmlFor="imei" hint={imei.length === 15 && !valid ? 'IMEI inválido: confira os 15 dígitos.' : 'Peça ao cliente para discar *#06#.'}>
        <div className="row">
          <input id="imei" className="input" inputMode="numeric" maxLength={15} autoComplete="off" placeholder="15 dígitos" value={imei} aria-invalid={(imei.length === 15 && !valid) || undefined}
            onChange={(e) => { onImei(digits(e.target.value).slice(0, 15)); setOpened(false); }}
            onKeyDown={(e) => e.key === 'Enter' && valid && mode !== 'manual' && auto.mutate()} />
          {mode !== 'manual' && <Button variant="primary" icon="shield" loading={auto.isPending} disabled={!valid} onClick={() => auto.mutate()}>Consultar IMEI</Button>}
        </div>
      </Field>
      {mode === 'mock' && <p className="hint" style={{ marginTop: -4 }}><Badge tone="warn">Modo simulação</Badge> Resultado de teste: não vale como consulta real.</p>}

      {mode === 'manual' && !current && (
        <div className="imei-manual">
          <div className="im-step">
            <span className="im-n">1</span>
            <div>
              <b>Consulte na base nacional de aparelhos impedidos</b>
              <p className="hint" style={{ margin: '2px 0 8px' }}>Base oficial da Anatel/ABR Telecom com celulares roubados, furtados ou extraviados.</p>
              <a className={`btn sm${valid ? '' : ' disabled'}`} href={prov.data?.officialUrl} target="_blank" rel="noopener noreferrer" aria-disabled={!valid}
                onClick={(e) => { if (!valid) { e.preventDefault(); return; } setOpened(true); void copyText(digits(imei), toast, 'IMEI copiado: cole no site oficial'); }}>
                Abrir consulta oficial e copiar o IMEI
              </a>
            </div>
          </div>
          <div className={`im-step${opened ? '' : ' off'}`}>
            <span className="im-n">2</span>
            <div style={{ flex: 1 }}>
              <b>Registre o resultado</b>
              <input className="input" style={{ margin: '8px 0' }} placeholder="Protocolo ou código da consulta (opcional)" maxLength={80} value={protocol} onChange={(e) => setProtocol(e.target.value)} disabled={!valid} aria-label="Protocolo da consulta" />
              <div className="row">
                <Button variant="primary" icon="check" disabled={!valid} loading={manual.isPending && manual.variables === 'REGULAR'} onClick={() => manual.mutate('REGULAR')}>Sem restrição</Button>
                <Button variant="danger" icon="alert" disabled={!valid} loading={manual.isPending && manual.variables === 'BLOCKED'} onClick={() => manual.mutate('BLOCKED')}>Com restrição</Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {current?.status === 'REGULAR' && (
        <Alert tone="ok" icon="shield" title={current.provider === 'manual' ? 'IMEI sem restrição na base nacional' : 'IMEI sem restrição na base de aparelhos impedidos'}>
          {current.protocol ? `Protocolo ${current.protocol} · ` : ''}{fDateTime(current.checkedAt)}{current.provider === 'manual' ? ' · consulta registrada pelo atendente' : ''}
        </Alert>
      )}
      {current?.status === 'BLOCKED' && <Alert tone="bad" icon="alert" title={`IMEI com restrição: ${current.reason}`}>Não prossiga com a compra.{current.protocol ? ` Protocolo ${current.protocol}.` : ''}</Alert>}
      {current && (current.status === 'INVALID' || current.status === 'UNAVAILABLE') && <Alert tone="warn" icon="alert" title={current.reason} />}
    </>
  );
}
