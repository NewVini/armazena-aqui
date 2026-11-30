import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { brl, storage } from '../lib/format';
import { Button, Card, DataTable, PageHead, Spinner, useToast } from '../components/ui';
import { HBars } from '../components/charts';

interface Catalog {
  models: Array<{ name: string; basePrice: number; defaultBasePrice: number; storages: number[] }>;
  storageFactors: number[];
  conditions: Record<string, { label: string; factor: number }>;
}

export default function Pricing() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['catalog'], queryFn: () => api<Catalog>('/api/catalog/models') });
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data) setPrices(Object.fromEntries(q.data.models.map((m) => [m.name, m.basePrice])));
  }, [q.data]);
  if (!q.data) return <Spinner />;
  const c = q.data;
  const dirty = c.models.filter((m) => prices[m.name] !== m.basePrice);

  const save = async () => {
    setBusy(true);
    try {
      await api('/api/catalog/prices', { method: 'PUT', body: { prices: dirty.map((m) => ({ model: m.name, basePrice: prices[m.name] ?? 0 })) } });
      toast('Tabela de preços salva');
      qc.invalidateQueries({ queryKey: ['catalog'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro ao salvar', true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Tabela de preços" sub="Valor base de compra (menor capacidade, estado excelente). Capacidade, condição e bateria ajustam a sugestão." actions={<Button variant="primary" disabled={!dirty.length} loading={busy} onClick={save}>Salvar {dirty.length ? `(${dirty.length})` : ''}</Button>} />
      <div className="grid gm">
        <Card>
          <DataTable
            rows={c.models.map((m) => ({ ...m, id: m.name }))}
            columns={[
              { key: 'm', label: 'Modelo', render: (m) => <><b>{m.name}</b><span className="t2">{m.storages.map(storage).join(' · ')}</span></> },
              {
                key: 'p', label: 'Valor base (R$)', num: true,
                render: (m) => <input className="input" style={{ maxWidth: 140, textAlign: 'right' }} type="number" min={0} step={50} aria-label={`Valor base ${m.name}`} value={prices[m.name] ?? 0} onChange={(e) => setPrices((p) => ({ ...p, [m.name]: Number(e.target.value) }))} />,
              },
              { key: 'e', label: 'Exemplo: bom estado, 2ª capacidade', num: true, render: (m) => brl(Math.round(((prices[m.name] ?? 0) * (c.storageFactors[1] ?? 1) * (c.conditions.B?.factor ?? 1)) / 50) * 50) },
            ]}
          />
        </Card>
        <Card title="Como o preço é sugerido" className="sticky">
          <div className="label">Capacidade</div>
          <HBars rows={c.storageFactors.map((f, i) => ({ label: `${i + 1}ª opção`, value: f }))} format={(v) => `×${v.toFixed(2).replace('.', ',')}`} />
          <div className="sep" />
          <div className="label">Condição</div>
          <HBars rows={Object.values(c.conditions).map((v) => ({ label: v.label, value: v.factor }))} format={(v) => `×${v.toFixed(2).replace('.', ',')}`} />
          <div className="sep" />
          <p className="hint" style={{ margin: 0 }}>Bateria abaixo de 80%: −10%. Bateria de 95% ou mais: +4%. Arredondado de R$ 50 em R$ 50.</p>
        </Card>
      </div>
    </>
  );
}
