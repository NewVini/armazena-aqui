import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { brl, parseStorage, storage } from '../lib/format';
import { useAuth } from '../lib/auth';
import { Badge, Button, Card, Confirm, DataTable, Empty, Field, Modal, PageHead, Spinner, TextField, useToast } from '../components/ui';
import { HBars } from '../components/charts';

interface Model { name: string; brand: string; basePrice: number; defaultBasePrice: number | null; storages: number[]; colors: string[]; custom: boolean }
interface Catalog {
  models: Model[];
  brands: string[];
  commonStorages: number[];
  storageFactors: number[];
  conditions: Record<string, { label: string; factor: number }>;
}

export default function Pricing() {
  const toast = useToast();
  const qc = useQueryClient();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['catalog'], queryFn: () => api<Catalog>('/api/catalog/models') });
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [brand, setBrand] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Model | 'new' | null>(null);
  const [removing, setRemoving] = useState<Model | null>(null);
  useEffect(() => {
    if (q.data) setPrices(Object.fromEntries(q.data.models.map((m) => [m.name, m.basePrice])));
  }, [q.data]);
  if (!q.data) return <Spinner />;
  const c = q.data;
  const manager = can('MANAGER');
  const dirty = c.models.filter((m) => prices[m.name] !== m.basePrice);
  const brands = [...new Set(c.models.map((m) => m.brand))];
  const rows = c.models.filter((m) => !brand || m.brand === brand);
  const refresh = () => qc.invalidateQueries({ queryKey: ['catalog'] });

  const save = async () => {
    setBusy(true);
    try {
      await api('/api/catalog/prices', { method: 'PUT', body: { prices: dirty.map((m) => ({ model: m.name, basePrice: prices[m.name] ?? 0 })) } });
      toast('Tabela de preços salva');
      await refresh();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead
        title="Tabela de preços"
        sub="Valor base de compra (menor capacidade, estado excelente). Capacidade, condição e bateria ajustam a sugestão. Edite os nomes ou adicione aparelhos de qualquer marca."
        actions={manager && (
          <>
            <Button icon="plus" onClick={() => setEditing('new')}>Adicionar aparelho</Button>
            <Button variant="primary" disabled={!dirty.length} loading={busy} onClick={save}>Salvar valores {dirty.length ? `(${dirty.length})` : ''}</Button>
          </>
        )}
      />
      <div className="grid gm">
        <Card>
          {brands.length > 1 && (
            <div className="chips" role="group" aria-label="Filtrar por marca" style={{ marginBottom: 10 }}>
              <button className="chip" aria-pressed={!brand} onClick={() => setBrand('')}>Todas <b>{c.models.length}</b></button>
              {brands.map((b) => <button key={b} className="chip" aria-pressed={brand === b} onClick={() => setBrand(b)}>{b} <b>{c.models.filter((m) => m.brand === b).length}</b></button>)}
            </div>
          )}
          {!rows.length ? <Empty>Nenhum aparelho na tabela. Use "Adicionar aparelho".</Empty> : (
            <DataTable
              rows={rows.map((m) => ({ ...m, id: m.name }))}
              columns={[
                { key: 'm', label: 'Modelo', render: (m) => <><b>{m.name}</b>{m.brand !== 'Apple' && <> <Badge>{m.brand}</Badge></>}<span className="t2">{m.storages.length ? m.storages.map(storage).join(' · ') : 'capacidade livre'}</span></> },
                {
                  key: 'p', label: 'Valor base (R$)', num: true,
                  render: (m) => <input className="input" style={{ maxWidth: 140, textAlign: 'right' }} type="number" min={0} step={50} disabled={!manager} aria-label={`Valor base ${m.name}`} value={prices[m.name] ?? 0} onChange={(e) => setPrices((p) => ({ ...p, [m.name]: Number(e.target.value) }))} />,
                },
                { key: 'e', label: 'Exemplo: bom estado, 2ª capacidade', num: true, render: (m) => brl(Math.round(((prices[m.name] ?? 0) * (c.storageFactors[1] ?? 1) * (c.conditions.B?.factor ?? 1)) / 50) * 50) },
                ...(manager ? [{ key: 'a', label: 'Ações', render: (m: Model & { id: string }) => <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><Button size="sm" icon="edit" aria-label={`Editar ${m.name}`} onClick={() => setEditing(m)}>Editar</Button><Button size="sm" variant="ghost" icon="x" aria-label={`Remover ${m.name}`} onClick={() => setRemoving(m)} /></div> }] : []),
              ]}
            />
          )}
        </Card>
        <Card title="Como o preço é sugerido" className="sticky">
          <div className="label">Capacidade</div>
          <HBars rows={c.storageFactors.map((f, i) => ({ label: `${i + 1}ª opção`, value: f }))} format={(v) => `×${v.toFixed(2).replace('.', ',')}`} />
          <div className="sep" />
          <div className="label">Condição</div>
          <HBars rows={Object.values(c.conditions).map((v) => ({ label: v.label, value: v.factor }))} format={(v) => `×${v.toFixed(2).replace('.', ',')}`} />
          <div className="sep" />
          <p className="hint" style={{ margin: 0 }}>Bateria abaixo de 80%: −10%. Bateria de 95% ou mais: +4%. Arredondado de R$ 50 em R$ 50. Aparelho fora da tabela pode ser comprado normalmente: o valor é informado na hora.</p>
        </Card>
      </div>
      {editing && <ModelModal model={editing === 'new' ? null : editing} brands={c.brands} common={c.commonStorages} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await refresh(); }} />}
      {removing && (
        <Confirm
          title="Remover aparelho"
          danger
          confirmLabel="Remover"
          message={`${removing.name} sai da sua tabela de preços. Compras antigas desse aparelho não mudam.`}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            try {
              await api('/api/catalog/models/remove', { body: { model: removing.name } });
              toast(`${removing.name} removido`);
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

function ModelModal({ model, brands, common, onClose, onSaved }: { model: Model | null; brands: string[]; common: number[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const known = brands.filter((b) => b !== 'Outra');
  const [f, setF] = useState({
    name: model?.name ?? '',
    brand: model?.brand ?? 'Apple',
    storages: model?.storages ?? [128, 256],
    basePrice: model?.basePrice ?? 0,
    extra: '',
  });
  const [busy, setBusy] = useState(false);
  const custom = !known.includes(f.brand);
  const toggle = (s: number) => setF((x) => ({ ...x, storages: x.storages.includes(s) ? x.storages.filter((y) => y !== s) : [...x.storages, s].sort((a, b) => a - b) }));
  const submit = async () => {
    setBusy(true);
    try {
      const body = { name: f.name.trim(), brand: f.brand.trim(), storages: f.storages, basePrice: f.basePrice };
      if (model) await api('/api/catalog/models', { method: 'PATCH', body: { model: model.name, ...body } });
      else await api('/api/catalog/models', { body });
      toast(model ? 'Aparelho atualizado' : 'Aparelho adicionado à tabela');
      onSaved();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={model ? `Editar ${model.name}` : 'Adicionar aparelho'} onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} disabled={f.name.trim().length < 2 || f.brand.trim().length < 2} onClick={submit}>Salvar</Button></>}>
      <div className="fgrid">
        <Field label="Marca" span>
          <div className="chips" role="radiogroup" aria-label="Marca">
            {known.map((b) => <button key={b} type="button" className="chip" role="radio" aria-checked={f.brand === b} onClick={() => setF({ ...f, brand: b })}>{b}</button>)}
            <button type="button" className="chip" role="radio" aria-checked={custom} onClick={() => setF({ ...f, brand: custom ? f.brand : '' })}>Outra</button>
          </div>
        </Field>
        {custom && <TextField label="Nome da marca" maxLength={30} value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} />}
        <TextField label="Nome do aparelho" span maxLength={80} placeholder={f.brand === 'Apple' ? 'Ex.: iPhone 13 mini' : 'Ex.: Galaxy S23'} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} hint={model && !model.custom ? 'Renomear não muda as compras já feitas.' : undefined} />
        <Field label="Capacidades" span hint="A primeira é a de menor valor; as seguintes somam o ajuste de capacidade.">
          <div className="chips">
            {[...new Set([...common, ...f.storages])].sort((a, b) => a - b).map((s) => (
              <label key={s} className={`chip${f.storages.includes(s) ? ' on' : ''}`}><input type="checkbox" checked={f.storages.includes(s)} onChange={() => toggle(s)} />{storage(s)}</label>
            ))}
            <input className="input" style={{ width: 120, minHeight: 40 }} placeholder="Outra: 48 GB" aria-label="Outra capacidade" value={f.extra}
              onChange={(e) => setF({ ...f, extra: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') { const gb = parseStorage(f.extra); if (gb && !f.storages.includes(gb)) toggle(gb); setF((x) => ({ ...x, extra: '' })); } }} />
          </div>
        </Field>
        <TextField label="Valor base (R$)" type="number" min={0} step={50} value={f.basePrice} onChange={(e) => setF({ ...f, basePrice: Math.max(0, Number(e.target.value) || 0) })} hint="Menor capacidade, estado excelente." />
      </div>
    </Modal>
  );
}
