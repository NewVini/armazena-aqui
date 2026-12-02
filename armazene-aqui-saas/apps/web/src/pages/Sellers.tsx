import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useDebounced } from '../lib/hooks';
import { brl, fDate, maskCpf, PURCHASE_STATUS, storage } from '../lib/format';
import { Badge, DataTable, Modal, PageHead, Pagination, Spinner, type Column } from '../components/ui';
import { DOC_TYPE, DocViewer, openArchived, type ArchivedDoc } from '../components/SellerDocuments';

interface SellerRow { id: string; name: string; cpfMasked: string; city: string; purchases: number; totalPaid: number; lastPurchaseAt: string | null }

export default function Sellers() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const dq = useDebounced(q, 300);
  const list = useQuery({
    queryKey: ['sellers', dq, page],
    queryFn: () => api<{ total: number; items: SellerRow[] }>(`/api/sellers?${new URLSearchParams({ ...(dq && { q: dq }), page: String(page) })}`),
    placeholderData: keepPreviousData,
  });
  const cols: Column<SellerRow>[] = [
    { key: 'n', label: 'Nome', render: (s) => <b>{s.name}</b> },
    { key: 'c', label: 'CPF', render: (s) => s.cpfMasked },
    { key: 'ci', label: 'Cidade', render: (s) => s.city },
    { key: 'p', label: 'Aparelhos', num: true, render: (s) => s.purchases },
    { key: 'v', label: 'Total recebido', num: true, render: (s) => brl(s.totalPaid) },
    { key: 'l', label: 'Última venda', render: (s) => (s.lastPurchaseAt ? fDate(s.lastPurchaseAt) : '—') },
  ];
  return (
    <>
      <PageHead title="Vendedores" sub="Pessoas que venderam aparelhos para a loja. A busca por CPF exige o número completo." />
      <section className="card">
        <div className="toolbar"><input className="input grow" type="search" placeholder="Buscar por nome ou CPF completo" aria-label="Buscar vendedores" value={q} onChange={(e) => { setQ(/^\d/.test(e.target.value) ? maskCpf(e.target.value) : e.target.value); setPage(1); }} /></div>
        {list.isLoading ? <Spinner /> : <DataTable rows={list.data?.items ?? []} columns={cols} onRowClick={(r) => setOpen(r.id)} empty="Nenhum vendedor encontrado." />}
        {list.data && <Pagination page={page} pageSize={25} total={list.data.total} onPage={setPage} />}
      </section>
      {open && <SellerModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface SellerDetail {
  name: string; cpf: string; rg: string | null; phone: string; email: string | null; address: string; city: string; cep: string | null; consentAt: string | null;
  purchases: Array<{ id: string; code: number; model: string; storageGb: number; imei: string; price: number; status: string; createdAt: string }>;
  documents: ArchivedDoc[];
}

function SellerModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['seller', id], queryFn: () => api<SellerDetail>(`/api/sellers/${id}`), gcTime: 0, staleTime: 0 });
  const s = q.data;
  const [view, setView] = useState<ArchivedDoc | null>(null);
  return (
    <Modal title={s?.name ?? 'Vendedor'} onClose={onClose} wide>
      {!s ? <Spinner /> : (
        <>
          <p className="hint" style={{ marginTop: 0 }}>Dados pessoais completos. Este acesso fica registrado na auditoria.</p>
          <dl className="dl">
            <dt>CPF</dt><dd>{maskCpf(s.cpf)}</dd><dt>RG</dt><dd>{s.rg ?? '—'}</dd><dt>Telefone</dt><dd>{s.phone}</dd><dt>E-mail</dt><dd>{s.email ?? '—'}</dd>
            <dt>Endereço</dt><dd>{s.address}, {s.city} {s.cep ?? ''}</dd><dt>Consentimento (LGPD)</dt><dd>{s.consentAt ? fDate(s.consentAt) : 'Pendente'}</dd>
          </dl>
          <div className="sep" />
          <div className="label">Documentos de identidade</div>
          {!s.documents.length ? <p className="hint" style={{ marginTop: 0 }}>Nenhum documento arquivado.</p> : (
            <div className="chips" style={{ marginBottom: 6 }}>
              {s.documents.map((d) => (
                <button key={d.id} className="chip" onClick={() => openArchived(d, setView)}>
                  {DOC_TYPE[d.type]} · {({ FRONT: 'frente', BACK: 'verso', FULL: 'PDF' } as Record<string, string>)[d.side]} <b>{fDate(d.createdAt)}</b>
                </button>
              ))}
            </div>
          )}
          {view && <DocViewer doc={view} onClose={() => setView(null)} />}
          <div className="sep" />
          <div className="label">Aparelhos vendidos à loja</div>
          <DataTable
            rows={s.purchases}
            columns={[
              { key: 'c', label: 'Código', render: (p) => <b>AQ{p.code}</b> },
              { key: 'm', label: 'Aparelho', render: (p) => `${p.model} ${storage(p.storageGb)}` },
              { key: 'i', label: 'IMEI', render: (p) => <span className="mono">{p.imei}</span> },
              { key: 'v', label: 'Valor', num: true, render: (p) => brl(p.price) },
              { key: 'd', label: 'Data', render: (p) => fDate(p.createdAt) },
              { key: 's', label: 'Situação', render: (p) => <Badge tone={PURCHASE_STATUS[p.status]?.tone}>{PURCHASE_STATUS[p.status]?.label}</Badge> },
            ]}
          />
        </>
      )}
    </Modal>
  );
}
