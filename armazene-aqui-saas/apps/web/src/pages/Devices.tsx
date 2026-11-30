import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, download } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDebounced } from '../lib/hooks';
import { brl, CONTRACT_STATUS, fDate, fDateTime, IMEI_STATUS, PURCHASE_STATUS, storage } from '../lib/format';
import { Badge, Button, DataTable, Modal, PageHead, Pagination, SelectField, Spinner, useToast, type Column } from '../components/ui';
import { ContractModal } from './Contracts';

export interface PurchaseRow {
  id: string; code: number; model: string; storageGb: number; color: string; imei: string; price: number; status: string; createdAt: string;
  seller: { name: string; cpfMasked: string };
}

export function PurchaseTable({ rows, onOpen, sort, onSort }: { rows: PurchaseRow[]; onOpen?: (id: string) => void; sort?: { key: string; dir: 'asc' | 'desc' }; onSort?: (k: string) => void }) {
  const cols: Column<PurchaseRow>[] = [
    { key: 'code', label: 'Código', render: (p) => <b>AQ{p.code}</b> },
    { key: 'model', label: 'Aparelho', sortKey: 'model', render: (p) => <>{p.model}<span className="t2">{storage(p.storageGb)} · {p.color}</span></> },
    { key: 'imei', label: 'IMEI', render: (p) => <span className="mono">{p.imei}</span> },
    { key: 'seller', label: 'Vendedor', render: (p) => <>{p.seller.name}<span className="t2">{p.seller.cpfMasked}</span></> },
    { key: 'price', label: 'Valor', num: true, sortKey: 'price', render: (p) => brl(p.price) },
    { key: 'date', label: 'Data', sortKey: 'createdAt', render: (p) => fDate(p.createdAt) },
    { key: 'st', label: 'Situação', render: (p) => <Badge tone={PURCHASE_STATUS[p.status]?.tone}>{PURCHASE_STATUS[p.status]?.label}</Badge> },
  ];
  return <DataTable rows={rows} columns={cols} onRowClick={onOpen ? (r) => onOpen(r.id) : undefined} sort={sort} onSort={onSort} empty="Nenhum aparelho encontrado com esses filtros." />;
}

export default function Devices() {
  const { can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [status, setStatus] = useState('');
  const [model, setModel] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'createdAt', dir: 'desc' });
  const [open, setOpen] = useState<string | null>(null);
  const dq = useDebounced(q, 300);
  const qs = new URLSearchParams({ ...(dq && { q: dq }), ...(status && { status }), ...(model && { model }), page: String(page), pageSize: '20', sort: sort.key, dir: sort.dir });
  const list = useQuery({
    queryKey: ['purchases', qs.toString()],
    queryFn: () => api<{ total: number; totalValue: number; items: PurchaseRow[] }>(`/api/purchases?${qs}`),
    placeholderData: keepPreviousData,
  });
  const cat = useQuery({ queryKey: ['catalog'], queryFn: () => api<{ models: Array<{ name: string }> }>('/api/catalog/models'), staleTime: 5 * 60_000 });

  return (
    <>
      <PageHead
        title="Aparelhos"
        sub="Base de dados de todos os aparelhos comprados."
        actions={can('MANAGER') && <Button icon="download" onClick={() => download(`/api/purchases/export.csv?${new URLSearchParams({ ...(dq && { q: dq }), ...(status && { status }), ...(model && { model }) })}`, 'aparelhos.csv').catch(() => toast('Erro ao exportar', true))}>Exportar CSV</Button>}
      />
      <section className="card">
        <div className="toolbar">
          <input className="input grow" type="search" placeholder="Buscar IMEI, código, modelo, vendedor ou CPF" aria-label="Buscar aparelhos" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); setParams(e.target.value ? { q: e.target.value } : {}, { replace: true }); }} />
          <select className="select" aria-label="Situação" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">Todas as situações</option>
            {Object.entries(PURCHASE_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <select className="select" aria-label="Modelo" value={model} onChange={(e) => { setModel(e.target.value); setPage(1); }}>
            <option value="">Todos os modelos</option>
            {cat.data?.models.map((m) => <option key={m.name}>{m.name}</option>)}
          </select>
        </div>
        {list.isLoading ? <Spinner /> : (
          <PurchaseTable rows={list.data?.items ?? []} onOpen={setOpen} sort={sort} onSort={(k) => setSort((s) => ({ key: k, dir: s.key === k && s.dir === 'desc' ? 'asc' : 'desc' }))} />
        )}
        {list.data && <Pagination page={page} pageSize={20} total={list.data.total} onPage={setPage} extra={<> · {brl(list.data.totalValue)}</>} />}
      </section>
      {open && <PurchaseModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface PurchaseDetail {
  id: string; code: number; model: string; storageGb: number; color: string; imei: string; batteryHealth: number; conditionLabel: string;
  accessories: { box: boolean; cable: boolean; invoice: boolean }; notes: string | null; price: number; paymentLabel: string; status: string; createdAt: string;
  seller: { name: string; cpfMasked: string }; user: { name: string };
  imeiCheck: { status: string; protocol: string | null }; contract: { id: string; number: string; status: string } | null;
}

function PurchaseModal({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [contract, setContract] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['purchase', id], queryFn: () => api<PurchaseDetail>(`/api/purchases/${id}`) });
  const p = q.data;
  const acc = p ? [p.accessories.box && 'caixa', p.accessories.cable && 'cabo', p.accessories.invoice && 'nota fiscal'].filter(Boolean).join(', ') || 'nenhum' : '';
  const changeStatus = async (status: string) => {
    await api(`/api/purchases/${id}/status`, { method: 'PATCH', body: { status } });
    toast('Situação atualizada');
    qc.invalidateQueries({ queryKey: ['purchases'] });
    qc.invalidateQueries({ queryKey: ['purchase', id] });
  };
  return (
    <Modal title={p ? `AQ${p.code} · ${p.model}` : 'Aparelho'} onClose={onClose} footer={p?.contract && <Button variant="primary" icon="doc" onClick={() => setContract(p.contract!.id)}>Abrir contrato</Button>}>
      {!p ? <Spinner /> : (
        <div className="grid g2">
          <dl className="dl">
            <dt>Modelo</dt><dd>{p.model}</dd><dt>Capacidade</dt><dd>{storage(p.storageGb)}</dd><dt>Cor</dt><dd>{p.color}</dd>
            <dt>IMEI</dt><dd className="mono">{p.imei}</dd><dt>Bateria</dt><dd>{p.batteryHealth}%</dd><dt>Condição</dt><dd>{p.conditionLabel}</dd>
            <dt>Acessórios</dt><dd>{acc}</dd><dt>Consulta IMEI</dt><dd><Badge tone={IMEI_STATUS[p.imeiCheck.status]?.tone}>{IMEI_STATUS[p.imeiCheck.status]?.label}</Badge></dd>
            <dt>Protocolo</dt><dd className="mono">{p.imeiCheck.protocol ?? '—'}</dd>
          </dl>
          <div>
            <dl className="dl">
              <dt>Data</dt><dd>{fDateTime(p.createdAt)}</dd><dt>Valor pago</dt><dd>{brl(p.price)}</dd><dt>Pagamento</dt><dd>{p.paymentLabel}</dd>
              <dt>Atendente</dt><dd>{p.user.name}</dd><dt>Vendedor</dt><dd>{p.seller.name}</dd><dt>CPF</dt><dd>{p.seller.cpfMasked}</dd>
              <dt>Contrato</dt><dd>{p.contract ? <Badge tone={CONTRACT_STATUS[p.contract.status]?.tone}>{CONTRACT_STATUS[p.contract.status]?.label}</Badge> : '—'}</dd>
            </dl>
            {['IN_STOCK', 'IN_REVIEW', 'SOLD'].includes(p.status) && (
              <div style={{ marginTop: 16 }}>
                <SelectField label="Situação no estoque" value={p.status} onChange={(e) => void changeStatus(e.target.value)}>
                  <option value="IN_STOCK">Em estoque</option><option value="IN_REVIEW">Em revisão</option><option value="SOLD">Vendido</option>
                </SelectField>
              </div>
            )}
          </div>
          {p.notes && <p className="hint span">Obs.: {p.notes}</p>}
        </div>
      )}
      {contract && <ContractModal id={contract} onClose={() => setContract(null)} />}
    </Modal>
  );
}
