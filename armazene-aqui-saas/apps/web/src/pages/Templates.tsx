import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, download } from '../lib/api';
import { sampleText } from '../lib/templates';
import { useAuth } from '../lib/auth';
import { fDate } from '../lib/format';
import { Button, Card, Confirm, PageHead, Spinner, TextArea, TextField, useToast } from '../components/ui';

interface TplItem { id: string; name: string; isDefault: boolean; version: number; updatedAt: string }
interface Tpl { id: string; name: string; body: string; isDefault: boolean; version: number }

interface Shared { id: string; name: string; description: string; version: number; fileName: string; updatedAt: string; copyId: string | null }

export default function Templates() {
  const { can } = useAuth();
  const canEdit = can('MANAGER');
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['templates'], queryFn: () => api<TplItem[]>('/api/templates') });
  const vars = useQuery({ queryKey: ['template-vars'], queryFn: () => api<Record<string, string>>('/api/templates/variables'), staleTime: Infinity });
  const [sel, setSel] = useState<string | null>(null);
  const current = sel ?? list.data?.[0]?.id ?? null;
  const tpl = useQuery({ queryKey: ['template', current], queryFn: () => api<Tpl>(`/api/templates/${current}`), enabled: !!current && !current.startsWith('p:') });
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState(false);
  const shared = useQuery({ queryKey: ['templates', 'platform'], queryFn: () => api<Shared[]>('/api/templates/platform') });
  // "p:" na frente = modelo sugerido pela plataforma (publicado pelo admin).
  const picked = current?.startsWith('p:') ? shared.data?.find((t) => `p:${t.id}` === current) : undefined;
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (tpl.data) { setName(tpl.data.name); setBody(tpl.data.body); }
  }, [tpl.data]);

  const refresh = () => { qc.invalidateQueries({ queryKey: ['templates'] }); qc.invalidateQueries({ queryKey: ['template'] }); };
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); toast(ok); refresh(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Erro', true); } finally { setBusy(false); }
  };
  const insertVar = (k: string) => {
    const el = ta.current;
    if (!el) return;
    el.setRangeText(`{{${k}}}`, el.selectionStart, el.selectionEnd, 'end');
    setBody(el.value);
    el.focus();
  };
  const create = () => run(async () => {
    const t = await api<Tpl>('/api/templates', { body: { name: 'Novo modelo', body: 'TÍTULO DO CONTRATO\nContrato nº {{numero_contrato}}\n\nEu, {{vendedor_nome}}, CPF {{vendedor_cpf}}, vendo o aparelho {{aparelho_modelo}} (IMEI {{aparelho_imei}}) por {{valor}}.\n\n{{loja_cidade}}, {{data}}.' } });
    setSel(t.id);
  }, 'Modelo criado');

  if (list.isLoading) return <Spinner />;
  return (
    <>
      <PageHead title="Modelos de contrato" sub="Edite o texto e use variáveis: elas são preenchidas com os dados de cada compra." actions={canEdit && <Button variant="primary" icon="plus" onClick={create}>Novo modelo</Button>} />
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(260px,100%),1fr))', alignItems: 'start' }}>
        <Card title="Modelos">
          {list.data?.map((t) => (
            <button key={t.id} className="tpl-it" aria-current={t.id === current} onClick={() => { setSel(t.id); setPreviewing(false); }}>
              <b>{t.name}</b><small>{t.isDefault ? 'Padrão · ' : ''}versão {t.version} · {fDate(t.updatedAt)}</small>
            </button>
          ))}
          {shared.data?.map((t) => (
            <button key={t.id} className="tpl-it tpl-s" aria-current={`p:${t.id}` === current} onClick={() => setSel(`p:${t.id}`)}>
              <span className="tpl-sug">Sugerido</span>
              <b>{t.name}</b><small>{t.description || `versão ${t.version} · ${fDate(t.updatedAt)}`}{t.copyId ? ' · já copiado' : ''}</small>
            </button>
          ))}
        </Card>
        <section className="card" style={{ gridColumn: 'span 3', minWidth: 'min(100%, 520px)' }}>
          {picked ? (
            <Suggested t={picked} canEdit={canEdit} busy={busy}
              onUse={(asDefault) => run(async () => {
                const r = await api<{ id: string }>(`/api/templates/platform/${picked.id}/use`, { method: 'POST' });
                if (asDefault) await api(`/api/templates/${r.id}/default`, { method: 'POST' });
                setSel(r.id);
                setPreviewing(false);
              }, asDefault ? 'Definido como padrão da sua loja' : 'Copiado para a sua loja. Agora você pode editar.')} />
          ) : !tpl.data ? <Spinner /> : (
            <>
              <TextField label="Nome do modelo" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
              <div className="card-h" style={{ marginBottom: 8 }}>
                <span className="label" style={{ margin: 0 }}>{previewing ? 'Pré-visualização com dados de exemplo' : 'Clique numa variável para inserir no cursor'}</span>
                <Button size="sm" icon={previewing ? 'edit' : 'doc'} onClick={() => setPreviewing(!previewing)}>{previewing ? 'Editar' : 'Pré-visualizar'}</Button>
              </div>
              {previewing ? (
                <div className="paper">{sampleText(body)}</div>
              ) : (
                <>
                  <div className="vars">{vars.data && Object.entries(vars.data).map(([k, l]) => <button key={k} className="var" title={`{{${k}}}`} onClick={() => insertVar(k)} disabled={!canEdit}>{l}</button>)}</div>
                  <TextArea ref={ta} rows={24} value={body} onChange={(e) => setBody(e.target.value)} readOnly={!canEdit} aria-label="Texto do modelo" spellCheck />
                </>
              )}
              {canEdit && (
                <div className="row" style={{ marginTop: 14 }}>
                  <Button variant="primary" loading={busy} onClick={() => run(() => api(`/api/templates/${current}`, { method: 'PUT', body: { name, body } }), 'Modelo salvo (nova versão)')}>Salvar modelo</Button>
                  {!tpl.data.isDefault && <Button onClick={() => run(() => api(`/api/templates/${current}/default`, { method: 'POST' }), 'Definido como padrão')}>Definir como padrão</Button>}
                  <Button onClick={() => run(async () => { const t = await api<Tpl>('/api/templates', { body: { name: `${name} (cópia)`, body } }); setSel(t.id); }, 'Modelo duplicado')}>Duplicar</Button>
                  {!tpl.data.isDefault && <Button variant="danger" onClick={() => setDel(true)}>Excluir</Button>}
                </div>
              )}
              <p className="hint">Contratos já gerados não mudam: cada um guarda o texto final e a versão usada. Revise as cláusulas com o jurídico da loja.</p>
            </>
          )}
        </section>
      </div>
      {del && current && (
        <Confirm danger message={`Excluir o modelo "${name}"? Contratos já gerados não são afetados.`} confirmLabel="Excluir" onClose={() => setDel(false)}
          onConfirm={async () => { await api(`/api/templates/${current}`, { method: 'DELETE' }); setSel(null); refresh(); toast('Modelo excluído'); }} />
      )}
    </>
  );
}

function Suggested({ t, canEdit, busy, onUse }: { t: Shared; canEdit: boolean; busy: boolean; onUse: (asDefault: boolean) => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['template', 'platform', t.id], queryFn: () => api<{ body: string }>(`/api/templates/platform/${t.id}`) });
  return (
    <>
      <div className="card-h" style={{ marginBottom: 10 }}><h3 style={{ margin: 0 }}>{t.name}</h3><span className="tpl-sug in">Sugerido</span></div>
      {t.description && <p style={{ marginTop: 0 }}>{t.description}</p>}
      {q.isError ? <p className="hint">Este modelo não está mais disponível.</p> : q.data ? <div className="paper">{sampleText(q.data.body)}</div> : <Spinner />}
      <div className="row" style={{ marginTop: 14 }}>
        {canEdit && <Button variant="primary" loading={busy} onClick={() => onUse(false)}>{t.copyId ? 'Copiar de novo' : 'Copiar e editar'}</Button>}
        {canEdit && <Button loading={busy} onClick={() => onUse(true)}>Usar como padrão</Button>}
        <Button icon="download" onClick={() => download(`/api/templates/platform/${t.id}/file`, t.fileName).catch((e) => toast(e instanceof ApiError ? e.message : 'Erro ao baixar', true))}>Baixar original</Button>
      </div>
      <p className="hint">Pré-visualização com dados de exemplo. Também dá para escolher este modelo direto na compra, em “Modelo”.</p>
    </>
  );
}
