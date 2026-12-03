import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, download } from '../../lib/api';
import { fDate } from '../../lib/format';
import { fillBlanks, missingEssentials, sampleText, unknownVars } from '../../lib/templates';
import { Alert, Badge, Button, Card, Confirm, DataTable, Modal, PageHead, Spinner, TextArea, TextField, Toggle, useToast } from '../../components/ui';
import { Icon } from '../../components/Icon';

interface Item { id: string; name: string; description: string; active: boolean; version: number; fileName: string; fileKind: string; fileSize: number; updatedAt: string; missing: Array<{ key: string; label: string }>; unknown: string[]; contracts: number; copies: number }
interface Full extends Item { body: string }
interface Uploaded { id: string; warnings: string[] }

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`);
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Não foi possível concluir. Tente de novo.');
const ACCEPT = '.docx,.pdf,.txt';

export default function ContractTemplates() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['platform-templates'], queryFn: () => api<Item[]>('/api/admin/templates') });
  const [add, setAdd] = useState(false);
  const [edit, setEdit] = useState<{ id: string; warnings: string[] } | null>(null);
  const [del, setDel] = useState<Item | null>(null);
  const [pub, setPub] = useState<Item | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['platform-templates'] }); qc.invalidateQueries({ queryKey: ['platform-template'] }); };
  const get = (t: { id: string; fileName: string }) => download(`/api/admin/templates/${t.id}/file`, t.fileName).catch((e) => toast(errText(e), true));

  if (edit) return <Editor id={edit.id} warnings={edit.warnings} onClose={() => { setEdit(null); refresh(); }} />;
  if (q.isError) return <Alert tone="bad" icon="alert" title="Não foi possível carregar os modelos" />;
  return (
    <>
      <PageHead title="Contratos" sub="Modelos que as lojas podem escolher. Envie o arquivo, revise o texto e publique." actions={<Button variant="primary" icon="plus" onClick={() => setAdd(true)}>Novo modelo</Button>} />
      {!q.data ? <Spinner /> : q.data.length === 0 ? (
        <Card>
          <div className="ct-empty"><span className="p"><Icon name="doc" /></span><h3>Nenhum modelo ainda</h3><p>Envie um contrato em Word, PDF ou texto. Depois de revisado e publicado, ele aparece para todas as lojas na hora de comprar um aparelho.</p><Button variant="primary" icon="plus" onClick={() => setAdd(true)}>Enviar o primeiro</Button></div>
        </Card>
      ) : (
        <Card>
          <DataTable rows={q.data} onRowClick={(t) => setEdit({ id: t.id, warnings: [] })} columns={[
            { key: 'n', label: 'Modelo', render: (t) => <><b>{t.name}</b>{t.description && <span className="t2">{t.description}</span>}</> },
            { key: 'f', label: 'Arquivo', render: (t) => <button className="ct-file" onClick={(e) => { e.stopPropagation(); void get(t); }} title="Baixar o original"><i className={t.fileKind}>{t.fileKind.toUpperCase()}</i><span>{t.fileName}<small>{size(t.fileSize)}</small></span></button> },
            { key: 's', label: 'Situação', render: (t) => (t.active ? <Badge tone="ok">Publicado</Badge> : <><Badge tone="warn">Rascunho</Badge>{t.missing.length > 0 && <span className="t2">falta: {t.missing.map((m) => m.label).join(', ')}</span>}</>) },
            { key: 'c', label: 'Contratos', num: true, render: (t) => t.contracts },
            { key: 'k', label: 'Lojas que copiaram', num: true, render: (t) => t.copies },
            { key: 'v', label: 'Versão', render: (t) => <>{t.version}<span className="t2">{fDate(t.updatedAt)}</span></> },
            { key: 'a', label: 'Ação', render: (t) => <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }} onClick={(e) => e.stopPropagation()}>{!t.active && <Button size="sm" variant="primary" onClick={() => setPub(t)}>Publicar</Button>}<Button size="sm" icon="edit" onClick={() => setEdit({ id: t.id, warnings: [] })}>Editar</Button><Button size="sm" onClick={() => setDel(t)}>Excluir</Button></div> },
          ]} />
        </Card>
      )}
      {add && <UploadModal title="Novo modelo de contrato" cta="Enviar e revisar" withName onClose={() => setAdd(false)} send={(f) => api<Uploaded>('/api/admin/templates', { form: f })} onDone={(r) => { setAdd(false); refresh(); setEdit({ id: r.id, warnings: r.warnings }); }} />}
      {pub && (
        <Confirm title="Publicar para as lojas" confirmLabel={pub.missing.length ? 'Publicar mesmo assim' : 'Publicar'} onClose={() => setPub(null)}
          message={pub.missing.length ? `"${pub.name}" não traz: ${pub.missing.map((m) => m.label).join(', ')}. Esses dados não saem preenchidos no documento. Publicar mesmo assim?` : `"${pub.name}" passa a aparecer como sugerido para todas as lojas.`}
          onConfirm={async () => {
            try {
              const full = await api<Full>(`/api/admin/templates/${pub.id}`);
              await api(`/api/admin/templates/${pub.id}`, { method: 'PUT', body: { name: full.name, description: full.description, body: full.body, active: true, force: true } });
              toast('Publicado. Já aparece para as lojas.');
            } catch (e) { toast(errText(e), true); }
            setPub(null);
            refresh();
          }} />
      )}
      {del && (
        <Confirm danger title="Excluir modelo" confirmLabel="Excluir" onClose={() => setDel(null)}
          message={`Excluir "${del.name}"? Ele some da lista das lojas.${del.contracts ? ` Os ${del.contracts} contratos já gerados não mudam.` : ''}${del.copies ? ` As ${del.copies} cópias feitas pelas lojas continuam com elas.` : ''}`}
          onConfirm={async () => { try { await api(`/api/admin/templates/${del.id}`, { method: 'DELETE' }); toast('Modelo excluído'); } catch (e) { toast(errText(e), true); } setDel(null); refresh(); }} />
      )}
    </>
  );
}

function UploadModal({ title, cta, withName, send, onDone, onClose, note }: { title: string; cta: string; withName?: boolean; send: (f: FormData) => Promise<Uploaded>; onDone: (r: Uploaded) => void; onClose: () => void; note?: string }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pick = (f?: File | null) => {
    if (!f) return;
    setErr('');
    if (f.size > 6 * 1024 * 1024) return setErr('Arquivo grande demais (máximo 6 MB).');
    setFile(f);
    if (withName && !name.trim()) setName(f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').slice(0, 100));
  };
  const go = async () => {
    if (!file) return;
    setBusy(true);
    setErr('');
    const form = new FormData();
    // Os campos de texto vão antes do arquivo: o servidor lê na ordem em que chegam.
    if (withName) form.append('name', name.trim());
    form.append('file', file);
    try {
      onDone(await send(form));
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); };
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!file || (withName && name.trim().length < 3)} onClick={go}>{cta}</Button></>}>
      {note && <p className="hint" style={{ marginTop: 0 }}>{note}</p>}
      {withName && <TextField label="Nome do modelo" maxLength={100} placeholder="Ex.: Compra de iPhone seminovo" value={name} onChange={(e) => setName(e.target.value)} />}
      <div className={`ct-drop${over ? ' over' : ''}${file ? ' has' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <Icon name={file ? 'check' : 'doc'} />
        <b>{file ? file.name : 'Arraste o contrato aqui'}</b>
        <span>{file ? size(file.size) : 'Word (.docx), PDF com texto ou .txt, até 6 MB'}</span>
        <Button size="sm" onClick={() => input.current?.click()}>{file ? 'Trocar arquivo' : 'Escolher arquivo'}</Button>
        <input ref={input} type="file" accept={ACCEPT} hidden aria-label="Arquivo do contrato" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {err && <Alert tone="bad" icon="alert" title={err} />}
      <p className="hint">O arquivo original fica guardado e cifrado. O contrato das lojas é gerado a partir do texto, no formato do sistema, com QR Code e assinatura.</p>
    </Modal>
  );
}

function Editor({ id, warnings: w0, onClose }: { id: string; warnings: string[]; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['platform-template', id], queryFn: () => api<Full>(`/api/admin/templates/${id}`), refetchOnWindowFocus: false });
  const vars = useQuery({ queryKey: ['platform-template-vars'], queryFn: () => api<Record<string, string>>('/api/admin/templates/variables'), staleTime: Infinity });
  const [f, setF] = useState<{ name: string; description: string; body: string; active: boolean } | null>(null);
  const [warnings, setWarnings] = useState(w0);
  const [view, setView] = useState(false);
  const [swap, setSwap] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leave, setLeave] = useState(false);
  const [ask, setAsk] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (q.data) setF({ name: q.data.name, description: q.data.description, body: q.data.body, active: q.data.active });
  }, [q.data]);

  if (!q.data || !f || !vars.data) return <Spinner />;
  const t = q.data;
  const known = vars.data;
  const dirty = f.name !== t.name || f.description !== t.description || f.body !== t.body || f.active !== t.active;
  const missing = missingEssentials(f.body);
  const unknown = unknownVars(f.body, known);
  const blanks = (f.body.match(/_{3,}|\.{6,}/g) ?? []).length;
  const insert = (k: string) => {
    const el = ta.current;
    if (!el) return;
    el.setRangeText(`{{${k}}}`, el.selectionStart, el.selectionEnd, 'end');
    setF({ ...f, body: el.value });
    el.focus();
  };
  const gaps = fillBlanks(f.body).count;
  const save = async (active: boolean, force = false) => {
    setBusy(true);
    try {
      await api(`/api/admin/templates/${id}`, { method: 'PUT', body: { ...f, name: f.name.trim(), active, force: force || (active && t.active) } });
      setWarnings([]);
      await qc.invalidateQueries({ queryKey: ['platform-template', id] });
      toast(active ? (t.active ? 'Modelo salvo. Já vale para as lojas.' : 'Publicado. As lojas já podem escolher.') : t.active ? 'Retirado da lista das lojas' : 'Rascunho salvo');
    } catch (e) {
      toast(errText(e), true);
    } finally {
      setBusy(false);
    }
  };
  const fill = () => {
    const r = fillBlanks(f.body);
    setF({ ...f, body: r.text });
    toast(r.count ? `${r.count} ${r.count === 1 ? 'campo preenchido' : 'campos preenchidos'}. Confira cada um.` : 'Nenhuma lacuna reconhecida. Insira as variáveis à mão.', !r.count);
  };
  return (
    <>
      <PageHead title={f.name || 'Modelo'} sub={t.active ? `Publicado · versão ${t.version} · ${t.contracts ?? 0} contratos` : `Rascunho · versão ${t.version}: ainda não aparece para as lojas`} actions={<><Button icon="back" onClick={() => (dirty ? setLeave(true) : onClose())}>Voltar</Button>{t.active ? <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => save(true)}>Salvar alterações</Button> : <><Button loading={busy} disabled={!dirty} onClick={() => save(false)}>Salvar rascunho</Button><Button variant="primary" icon="check" loading={busy} disabled={!!unknown.length} onClick={() => (missing.length ? setAsk(true) : void save(true))}>Publicar</Button></>}</>} />
      {!t.active && <Alert tone="warn" icon="clock" title="Rascunho: as lojas só veem depois de clicar em Publicar" />}
      {warnings.map((x) => <Alert key={x} tone="warn" icon="alert" title={x} />)}
      <div className="ct-ed">
        <section className="card">
          <div className="card-h" style={{ marginBottom: 8 }}>
            <span className="label" style={{ margin: 0 }}>{view ? 'Como o contrato sai, com dados de exemplo' : 'Selecione a lacuna no texto e clique na variável'}</span>
            <div className="row" style={{ gap: 6 }}>{!view && gaps > 0 && <Button size="sm" onClick={fill}>Preencher {gaps} {gaps === 1 ? 'campo' : 'campos'}</Button>}<Button size="sm" icon={view ? 'edit' : 'doc'} onClick={() => setView(!view)}>{view ? 'Editar' : 'Pré-visualizar'}</Button></div>
          </div>
          {view ? <div className="paper">{sampleText(f.body)}</div> : (
            <>
              <div className="vars">{Object.entries(known).map(([k, l]) => <button key={k} className={`var${f.body.includes(`{{${k}}}`) ? ' on' : missing.includes(k) ? ' need' : ''}`} title={`{{${k}}}`} onClick={() => insert(k)}>{l}</button>)}</div>
              <TextArea ref={ta} rows={26} value={f.body} maxLength={30000} onChange={(e) => setF({ ...f, body: e.target.value })} aria-label="Texto do contrato" spellCheck />
            </>
          )}
        </section>
        <aside className="ct-side">
          <Card title="Dados que o documento preenche">
            <ul className="ct-check">
              {[['vendedor_nome', 'Nome do vendedor'], ['vendedor_cpf', 'CPF do vendedor'], ['aparelho_modelo', 'Modelo do aparelho'], ['aparelho_imei', 'IMEI'], ['valor', 'Valor']].map(([k, l]) => <li key={k} className={missing.includes(k!) ? 'no' : 'yes'}><Icon name={missing.includes(k!) ? 'x' : 'check'} />{l}</li>)}
            </ul>
            {unknown.length > 0 && <Alert tone="bad" icon="alert" title={`Variáveis desconhecidas: ${unknown.join(', ')}`} />}
            {blanks > 0 && <p className="hint">Ainda há {blanks} {blanks === 1 ? 'lacuna' : 'lacunas'} com traços no texto.</p>}
            {t.active && <Toggle label="Disponível para as lojas" hint="Desligado, some da lista de escolha." checked={f.active} onChange={(v) => (v ? setF({ ...f, active: true }) : void save(false))} />}
          </Card>
          <Card title="Dados">
            <TextField label="Nome do modelo" maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <TextField label="Descrição (opcional)" maxLength={200} placeholder="Ex.: para iPhone com garantia de 90 dias" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
          </Card>
          <Card title="Arquivo original">
            <button className="ct-file" onClick={() => download(`/api/admin/templates/${id}/file`, t.fileName).catch((e) => toast(errText(e), true))}><i className={t.fileKind}>{t.fileKind.toUpperCase()}</i><span>{t.fileName}<small>{size(t.fileSize)} · baixar</small></span></button>
            <Button size="sm" icon="refresh" style={{ marginTop: 12 }} onClick={() => setSwap(true)}>Substituir arquivo</Button>
          </Card>
          <p className="hint">Contratos já gerados não mudam: cada um guarda o texto final. Revise as cláusulas com um advogado.</p>
        </aside>
      </div>
      {swap && <UploadModal title="Substituir arquivo" cta="Substituir e revisar" note="O texto atual é trocado pelo do novo arquivo, e o modelo volta para rascunho até você publicar de novo." onClose={() => setSwap(false)} send={(form) => api<Uploaded>(`/api/admin/templates/${id}/file`, { form })} onDone={(r) => { setSwap(false); setWarnings(r.warnings); setView(false); qc.invalidateQueries({ queryKey: ['platform-template', id] }); toast('Arquivo substituído. Revise e publique.'); }} />}
      {ask && <Confirm title="Publicar mesmo assim?" message={`O texto não traz: ${missing.map((m) => known[m] ?? m).join(', ')}. Esses dados não saem preenchidos. Para um contrato, inclua; para um checklist ou recibo, pode publicar assim.`} confirmLabel="Publicar mesmo assim" onClose={() => setAsk(false)} onConfirm={async () => { setAsk(false); await save(true, true); }} />}
      {leave && <Confirm title="Sair sem salvar" message="As alterações deste modelo serão perdidas." confirmLabel="Sair" danger onClose={() => setLeave(false)} onConfirm={onClose} />}
    </>
  );
}
