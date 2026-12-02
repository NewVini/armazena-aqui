import { useEffect, useRef, useState } from 'react';
import { api, apiBlob, ApiError, download } from '../lib/api';
import { fDate } from '../lib/format';
import { Icon } from './Icon';
import { Badge, Button, Modal, Spinner, useToast } from './ui';

export type DocType = 'RG' | 'CNH' | 'OTHER';
export type DocSide = 'FRONT' | 'BACK' | 'FULL';
export interface UploadedDoc { id: string; type: DocType; side: DocSide; mime: string; preview?: string }
export interface ArchivedDoc { id: string; type: DocType; side: DocSide; mime: string; createdAt: string }

export const DOC_TYPE: Record<DocType, string> = { RG: 'RG', CNH: 'CNH', OTHER: 'Outro documento' };
const SIDE: Record<DocSide, string> = { FRONT: 'Frente', BACK: 'Verso', FULL: 'Arquivo completo' };
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,application/pdf';

/** Abre um documento arquivado: imagem numa janela da própria tela; PDF baixa. */
export function DocViewer({ doc, onClose }: { doc: ArchivedDoc | UploadedDoc; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let u: string | null = null;
    apiBlob(`/api/sellers/documents/${doc.id}`)
      .then((b) => { u = URL.createObjectURL(b); setUrl(u); })
      .catch(() => setErr('Não foi possível abrir o documento'));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [doc.id]);
  return (
    <Modal title={`${DOC_TYPE[doc.type]} · ${SIDE[doc.side]}`} onClose={onClose} wide>
      {err ? <p className="err">{err}</p> : !url ? <Spinner /> : <img src={url} alt={`${DOC_TYPE[doc.type]}, ${SIDE[doc.side]}`} className="doc-full" />}
      <p className="hint">Acesso registrado na auditoria. Não salve nem compartilhe a imagem fora do sistema.</p>
    </Modal>
  );
}

export function openArchived(doc: ArchivedDoc, setView: (d: ArchivedDoc) => void) {
  if (doc.mime === 'application/pdf') void download(`/api/sellers/documents/${doc.id}`, `documento-${doc.type.toLowerCase()}.pdf`);
  else setView(doc);
}

/**
 * Etapa "Vendedor": RG ou CNH (frente e verso, ou PDF da CNH digital).
 * Cada arquivo sobe na hora, cifrado; a compra só vincula os enviados.
 */
export function SellerDocumentsInput({ docs, onChange, archived, required, error }: { docs: UploadedDoc[]; onChange: (d: UploadedDoc[]) => void; archived: ArchivedDoc[]; required: boolean; error?: string }) {
  const toast = useToast();
  const [type, setType] = useState<DocType>(docs[0]?.type ?? 'CNH');
  const [busy, setBusy] = useState<DocSide | null>(null);
  const [view, setView] = useState<ArchivedDoc | UploadedDoc | null>(null);
  const inputs = useRef<Partial<Record<DocSide, HTMLInputElement | null>>>({});
  const hasPdf = docs.some((d) => d.side === 'FULL');
  const slots: DocSide[] = hasPdf ? ['FULL'] : ['FRONT', 'BACK'];

  const upload = async (side: DocSide, file: File) => {
    if (file.size > 6 * 1024 * 1024) { toast('Arquivo grande demais (máximo 6 MB)', true); return; }
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const target: DocSide = isPdf ? 'FULL' : side;
    setBusy(side);
    try {
      const fd = new FormData();
      fd.append('type', type);
      fd.append('side', target);
      fd.append('file', file, file.name);
      const r = await api<{ id: string; type: DocType; side: DocSide; mime: string }>('/api/sellers/documents', { form: fd });
      const preview = r.mime.startsWith('image/') ? URL.createObjectURL(file) : undefined;
      // PDF substitui frente/verso; foto substitui o mesmo lado.
      const keep = docs.filter((d) => (target === 'FULL' ? false : d.side !== target && d.side !== 'FULL'));
      const removed = docs.filter((d) => !keep.includes(d));
      removed.forEach((d) => void api(`/api/sellers/documents/${d.id}`, { method: 'DELETE' }).catch(() => undefined));
      onChange([...keep, { ...r, preview }]);
      toast(isPdf ? 'PDF do documento enviado' : target === 'BACK' ? 'Verso enviado' : 'Frente enviada');
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Não foi possível enviar o arquivo', true);
    } finally {
      setBusy(null);
    }
  };
  const remove = (d: UploadedDoc) => {
    onChange(docs.filter((x) => x.id !== d.id));
    void api(`/api/sellers/documents/${d.id}`, { method: 'DELETE' }).catch(() => undefined);
  };

  return (
    <div className="docs">
      <div className="docs-h">
        <div><b>Documento de identidade</b>{required ? <Badge tone="warn">Obrigatório</Badge> : <span className="muted" style={{ fontSize: 13 }}> · recomendado</span>}</div>
        <div className="chips" role="radiogroup" aria-label="Tipo de documento">
          {(Object.keys(DOC_TYPE) as DocType[]).map((t) => (
            <button key={t} type="button" className="chip" role="radio" aria-checked={type === t} onClick={() => setType(t)}>{DOC_TYPE[t]}</button>
          ))}
        </div>
      </div>

      {archived.length > 0 && (
        <div className="docs-arch">
          <Icon name="check" />
          <span>Já arquivado: {archived.slice(0, 2).map((d) => `${DOC_TYPE[d.type]} (${SIDE[d.side].toLowerCase()}, ${fDate(d.createdAt)})`).join(', ')}</span>
          <button className="link" onClick={() => openArchived(archived[0]!, setView)}>Ver</button>
        </div>
      )}

      <div className="docs-slots">
        {slots.map((side) => {
          const d = docs.find((x) => x.side === side);
          return (
            <div key={side} className={`doc-slot${d ? ' ok' : ''}`}>
              {d ? (
                <>
                  {d.preview ? <img src={d.preview} alt={`${DOC_TYPE[d.type]}, ${SIDE[d.side]}`} /> : <span className="doc-pdf"><Icon name="doc" />PDF</span>}
                  <div className="doc-meta"><b>{DOC_TYPE[d.type]} · {SIDE[d.side]}</b><span>Cifrado e arquivado</span></div>
                  <div className="row" style={{ gap: 6 }}>
                    <Button size="sm" onClick={() => setView(d)} disabled={!d.mime.startsWith('image/')}>Ver</Button>
                    <Button size="sm" variant="ghost" icon="x" aria-label={`Remover ${SIDE[d.side]}`} onClick={() => remove(d)} />
                  </div>
                </>
              ) : (
                <button type="button" className="doc-drop" disabled={!!busy} onClick={() => inputs.current[side]?.click()}>
                  {busy === side ? <Spinner /> : <><Icon name="camera" /><b>{SIDE[side]}</b><span>Tirar foto ou enviar arquivo</span></>}
                </button>
              )}
              <input ref={(el) => { inputs.current[side] = el; }} type="file" accept={ACCEPT} hidden aria-label={`Enviar ${SIDE[side]} do documento`}
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(side, f); }} />
            </div>
          );
        })}
      </div>
      {error ? <p className="err" role="alert">{error}</p> : <p className="hint" style={{ marginTop: 6 }}>Foto nítida, sem reflexo. Aceita JPG, PNG, HEIC ou o PDF da CNH digital (até 6 MB). O arquivo é cifrado e só a equipe da loja vê.</p>}
      {view && <DocViewer doc={view} onClose={() => setView(null)} />}
    </div>
  );
}
