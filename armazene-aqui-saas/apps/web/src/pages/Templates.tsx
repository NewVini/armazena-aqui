import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fDate } from '../lib/format';
import { Button, Card, Confirm, PageHead, Spinner, TextArea, TextField, useToast } from '../components/ui';

interface TplItem { id: string; name: string; isDefault: boolean; version: number; updatedAt: string }
interface Tpl { id: string; name: string; body: string; isDefault: boolean; version: number }

const SAMPLE: Record<string, string> = {
  numero_contrato: 'AQ-2026-00123', data: '28 de novembro de 2026', loja_razao: 'Sua Loja Ltda.', loja_documento: 'CNPJ sob o nº 00.000.000/0001-00', loja_cnpj: '00.000.000/0001-00', loja_endereco: 'Av. Exemplo, 100', loja_cidade: 'Fortaleza/CE',
  vendedor_nome: 'Maria da Silva', vendedor_cpf: '529.982.247-25', vendedor_rg: '2009123456', vendedor_endereco: 'Rua Exemplo, 50, Fortaleza/CE', vendedor_telefone: '(85) 98765-4321', vendedor_email: 'maria@email.com',
  aparelho_modelo: 'iPhone 14 Pro', aparelho_capacidade: '256 GB', aparelho_cor: 'Roxo-profundo', aparelho_imei: '352714000123458', aparelho_bateria: '89%', aparelho_condicao: 'Bom',
  aparelho_acessorios: 'cabo', valor: 'R$ 3.400,00', forma_pagamento: 'Pix', status_imei: 'sem restrição', protocolo_consulta: 'ANT-2026-0001234',
};

export default function Templates() {
  const { can } = useAuth();
  const canEdit = can('MANAGER');
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['templates'], queryFn: () => api<TplItem[]>('/api/templates') });
  const vars = useQuery({ queryKey: ['template-vars'], queryFn: () => api<Record<string, string>>('/api/templates/variables'), staleTime: Infinity });
  const [sel, setSel] = useState<string | null>(null);
  const current = sel ?? list.data?.[0]?.id ?? null;
  const tpl = useQuery({ queryKey: ['template', current], queryFn: () => api<Tpl>(`/api/templates/${current}`), enabled: !!current });
  const [name, setName] = useState('');
  const [body, setBody] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState(false);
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
        </Card>
        <section className="card" style={{ gridColumn: 'span 3', minWidth: 'min(100%, 520px)' }}>
          {!tpl.data ? <Spinner /> : (
            <>
              <TextField label="Nome do modelo" value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
              <div className="card-h" style={{ marginBottom: 8 }}>
                <span className="label" style={{ margin: 0 }}>{previewing ? 'Pré-visualização com dados de exemplo' : 'Clique numa variável para inserir no cursor'}</span>
                <Button size="sm" icon={previewing ? 'edit' : 'doc'} onClick={() => setPreviewing(!previewing)}>{previewing ? 'Editar' : 'Pré-visualizar'}</Button>
              </div>
              {previewing ? (
                <div className="paper">{body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, k: string) => SAMPLE[k] ?? `{{${k}?}}`)}</div>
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
