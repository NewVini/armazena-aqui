import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { applyBrandColors, hasCustomColors, useBranding } from '../../lib/branding';
import { restorePlatformTheme } from '../../lib/theme';
import { initials, maskDocument, onColor } from '../../lib/format';
import { Badge, Button, Card, Confirm, Field, Modal, PageHead, TextField, Toggle, useToast } from '../../components/ui';
import type { StoreEntity } from '../../lib/branding';

const PRESETS: Array<[string, string]> = [['Laranja (padrão)', '#FF7A00'], ['Azul', '#2563EB'], ['Verde', '#0F8F4E'], ['Roxo', '#7C3AED'], ['Rosa', '#DB2777'], ['Grafite', '#27272A']];

export default function BrandingPage() {
  const b = useBranding();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ displayName: b.displayName, primaryColor: b.primaryColor, accentColor: b.accentColor, company: { legalName: b.company.legalName, cnpj: b.company.cnpj, address: b.company.address, city: b.company.city }, settings: { requireSellerDocument: b.settings?.requireSellerDocument ?? false } });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setForm({ displayName: b.displayName, primaryColor: b.primaryColor, accentColor: b.accentColor, company: { legalName: b.company.legalName, cnpj: b.company.cnpj, address: b.company.address, city: b.company.city }, settings: { requireSellerDocument: b.settings?.requireSellerDocument ?? false } });
  }, [b]);
  // Pré-visualização ao vivo; ao sair sem salvar, as cores salvas voltam.
  useEffect(() => {
    applyBrandColors(form.primaryColor, form.accentColor);
    return () => (hasCustomColors(b) ? applyBrandColors(b.primaryColor, b.accentColor) : restorePlatformTheme());
  }, [form.primaryColor, form.accentColor, b.primaryColor, b.accentColor]);

  const co = (k: keyof typeof form.company, v: string) => setForm((f) => ({ ...f, company: { ...f.company, [k]: v } }));
  const save = async () => {
    setBusy(true);
    try {
      await api('/api/branding', { method: 'PUT', body: form });
      toast('Marca salva');
      qc.invalidateQueries({ queryKey: ['branding'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file: File) => {
    const fd = new FormData();
    fd.append('logo', file);
    try {
      await api('/api/branding/logo', { form: fd });
      toast('Logo atualizado');
      qc.invalidateQueries({ queryKey: ['branding'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro no envio', true);
    }
  };

  return (
    <>
      <PageHead title="Marca e aparência" sub="Nome, logo e cores. Aparecem em todo o sistema e na tela de assinatura do cliente."
        actions={<><Button onClick={() => setForm((f) => ({ ...f, primaryColor: '#FF7A00', accentColor: '#1F2937' }))}>Usar cores da plataforma</Button><Button variant="primary" loading={busy} onClick={save}>Salvar</Button></>} />
      <div className="grid gm">
        <Card title="Identidade">
          <TextField label="Nome exibido" value={form.displayName} maxLength={60} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
          <Field label="Logo" hint="PNG, JPG ou WEBP quadrado, até 2 MB. Sem logo, usamos as iniciais.">
            <div className="row">
              <span className="mark" style={{ width: 64, height: 64, borderRadius: 16, fontSize: 22 }}>{b.logoUrl ? <img src={b.logoUrl} alt="Logo atual" /> : initials(form.displayName)}</span>
              <label className="btn">Enviar imagem<input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>
              {b.logoUrl && <Button variant="danger" onClick={() => api('/api/branding/logo', { method: 'DELETE' }).then(() => qc.invalidateQueries({ queryKey: ['branding'] }))}>Remover</Button>}
            </div>
          </Field>
          <Field label="Cor principal">
            <div className="sw">
              {PRESETS.map(([l, c]) => <button key={c} className="swb" style={{ background: c }} aria-label={l} title={l} aria-pressed={form.primaryColor.toLowerCase() === c.toLowerCase()} onClick={() => setForm({ ...form, primaryColor: c })} />)}
              <input type="color" aria-label="Cor personalizada" value={form.primaryColor} onChange={(e) => setForm({ ...form, primaryColor: e.target.value })} />
            </div>
          </Field>
          <Field label="Cor de apoio (avatares, botões escuros)">
            <input type="color" aria-label="Cor de apoio" value={form.accentColor} onChange={(e) => setForm({ ...form, accentColor: e.target.value })} />
          </Field>
          <div className="sep" />
          <h3 style={{ fontSize: 16, marginBottom: 12 }}>Dados da empresa (usados nos contratos)</h3>
          <div className="fgrid">
            <TextField label="Razão social" span value={form.company.legalName} onChange={(e) => co('legalName', e.target.value)} />
            <TextField label="CPF ou CNPJ" value={form.company.cnpj} onChange={(e) => co('cnpj', maskDocument(e.target.value))} />
            <TextField label="Cidade/UF (foro)" value={form.company.city} onChange={(e) => co('city', e.target.value)} />
            <TextField label="Endereço" span value={form.company.address} onChange={(e) => co('address', e.target.value)} />
          </div>
          <StoreEntities list={b.entities ?? []} principal={b.company.legalName} />
          <div className="sep" />
          <h3 style={{ fontSize: 16, marginBottom: 4 }}>Regras da compra</h3>
          <Toggle
            label="Exigir documento de identidade do vendedor"
            hint="Sem a foto do RG ou da CNH (ou um documento já arquivado do mesmo vendedor), a compra não é gerada."
            checked={form.settings.requireSellerDocument}
            onChange={(v) => setForm((f) => ({ ...f, settings: { requireSellerDocument: v } }))}
          />
        </Card>
        <Card title="Pré-visualização" className="sticky">
          <div style={{ border: '1px solid var(--line)', borderRadius: 18, overflow: 'hidden', background: 'var(--bg)' }}>
            <div className="logo" style={{ background: 'var(--surface)', padding: '12px 14px', borderBottom: '1px solid var(--line)' }}>
              <span className="mark">{b.logoUrl ? <img src={b.logoUrl} alt="" /> : initials(form.displayName)}</span>{form.displayName}
            </div>
            <div className="hero" style={{ margin: 14, padding: 18 }}><div><small>Investido em aparelhos neste mês</small><div className="big" style={{ fontSize: 28 }}>R$ 81.400,00</div></div></div>
            <div className="row" style={{ padding: '0 14px 16px' }}><Button variant="primary" size="sm">Nova compra</Button><Button variant="dark" size="sm">Contratos</Button><Badge tone="brand">Em estoque</Badge></div>
          </div>
          <p className="hint">Texto sobre a cor principal: {onColor(form.primaryColor) === '#ffffff' ? 'branco' : 'escuro'} (escolhido automaticamente para manter o contraste).</p>
        </Card>
      </div>
    </>
  );
}

/** Outras empresas da loja (CNPJ) ou CPF que podem constar como compradora no contrato. */
function StoreEntities({ list, principal }: { list: StoreEntity[]; principal: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [edit, setEdit] = useState<StoreEntity | 'new' | null>(null);
  const [removing, setRemoving] = useState<StoreEntity | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['branding'] });
  return (
    <>
      <div className="sep" />
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ fontSize: 16 }}>Outras empresas da loja</h3>
          <p className="hint" style={{ margin: '2px 0 0' }}>Mais de um CNPJ, ou compra em nome de pessoa física (CPF). Na hora do contrato, o atendente escolhe qual consta como comprador.</p>
        </div>
        <Button size="sm" icon="plus" onClick={() => setEdit('new')}>Adicionar CNPJ ou CPF</Button>
      </div>
      {list.length > 0 && (
        <div className="list" style={{ marginTop: 8 }}>
          <div className="li"><div className="tx"><b>{principal || 'Dados principais'}</b><span className="t2">Principal (acima) · usado quando nenhuma outra é escolhida</span></div><Badge tone="brand">Principal</Badge></div>
          {list.map((e) => (
            <div className="li" key={e.id}>
              <div className="tx"><b>{e.legalName}</b><span className="t2">{e.document.replace(/\D/g, '').length === 11 ? 'CPF' : 'CNPJ'} {e.document} · {e.city}</span></div>
              <Button size="sm" icon="edit" onClick={() => setEdit(e)}>Editar</Button>
              <Button size="sm" variant="ghost" icon="x" aria-label={`Remover ${e.legalName}`} onClick={() => setRemoving(e)} />
            </div>
          ))}
        </div>
      )}
      {edit && <EntityModal entity={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void refresh(); }} />}
      {removing && (
        <Confirm
          title="Remover empresa"
          danger
          confirmLabel="Remover"
          message={`${removing.legalName} deixa de aparecer como opção de comprador. Contratos já gerados não mudam.`}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            try {
              await api(`/api/branding/entities/${removing.id}`, { method: 'DELETE' });
              toast('Empresa removida');
              await refresh();
            } catch (e) {
              toast(e instanceof ApiError ? e.message : 'Erro ao remover', true);
            }
          }}
        />
      )}
    </>
  );
}

function EntityModal({ entity, onClose, onSaved }: { entity: StoreEntity | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ legalName: entity?.legalName ?? '', document: entity?.document ?? '', address: entity?.address ?? '', city: entity?.city ?? '' });
  const [busy, setBusy] = useState(false);
  const isCpf = f.document.replace(/\D/g, '').length <= 11;
  const submit = async () => {
    setBusy(true);
    try {
      if (entity) await api(`/api/branding/entities/${entity.id}`, { method: 'PATCH', body: f });
      else await api('/api/branding/entities', { body: f });
      toast(entity ? 'Empresa atualizada' : 'Empresa adicionada');
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? (e.details ? 'Confira os dados: CPF ou CNPJ inválido ou campo vazio.' : e.message) : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={entity ? 'Editar empresa' : 'Adicionar CNPJ ou CPF'} onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} onClick={submit}>Salvar</Button></>}>
      <div className="fgrid">
        <TextField label="CPF ou CNPJ" inputMode="numeric" value={f.document} onChange={(e) => setF({ ...f, document: maskDocument(e.target.value) })} />
        <TextField label={isCpf ? 'Nome completo' : 'Razão social'} value={f.legalName} maxLength={160} onChange={(e) => setF({ ...f, legalName: e.target.value })} />
        <TextField label="Endereço" span value={f.address} maxLength={200} onChange={(e) => setF({ ...f, address: e.target.value })} />
        <TextField label="Cidade/UF" value={f.city} maxLength={80} onChange={(e) => setF({ ...f, city: e.target.value })} />
      </div>
    </Modal>
  );
}
