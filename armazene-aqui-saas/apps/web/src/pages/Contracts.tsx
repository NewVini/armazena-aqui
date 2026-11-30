import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { api, apiBlob, ApiError, download } from '../lib/api';
import { brl, CONTRACT_STATUS, fDateTime, IMEI_STATUS, storage } from '../lib/format';
import { Badge, Button, Confirm, DataTable, Modal, PageHead, Pagination, Spinner, copyText, useToast, type Column } from '../components/ui';
import { Icon } from '../components/Icon';
import { useDebounced } from '../lib/hooks';

interface ContractRow {
  id: string; number: string; status: string; createdAt: string; signedAt: string | null; expired: boolean;
  template: { name: string } | null;
  purchase: { model: string; storageGb: number; imei: string; price: number; seller: { name: string; cpfMasked: string } };
}
interface ContractDetail {
  id: string; number: string; status: string; templateName: string | null; createdAt: string; signedAt: string | null; viewedAt: string | null;
  signTokenExpiresAt: string | null; faceScore: number | null; signerIp: string | null; textSha256: string; evidenceSha256: string | null; hasSelfie: boolean; text: string;
  purchase: { code: number; model: string; storageGb: number; imei: string; price: number; imeiStatus: string; imeiProtocol: string | null; seller: { name: string; cpfMasked: string } };
  trail: Array<{ action: string; actorType: string; createdAt: string; meta: Record<string, unknown> | null }>;
}

const ACTION_LABEL: Record<string, string> = {
  'contract.created': 'Contrato gerado',
  'contract.link_opened': 'Link aberto pelo cliente',
  'contract.face_rejected': 'Validação facial recusada',
  'contract.signed': 'Assinatura concluída com validação facial',
  'contract.canceled': 'Contrato cancelado',
  'contract.link_regenerated': 'Novo link de assinatura gerado',
};

const TABS = [['', 'Todos'], ['PENDING', 'Aguardando'], ['SIGNED', 'Assinados'], ['CANCELED', 'Cancelados']] as const;

export default function Contracts() {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const dq = useDebounced(q, 300);
  const list = useQuery({
    queryKey: ['contracts', { status, q: dq, page }],
    queryFn: () => api<{ total: number; counts: Record<string, number>; items: ContractRow[] }>(`/api/contracts?${new URLSearchParams({ ...(status && { status }), ...(dq && { q: dq }), page: String(page), pageSize: '20' })}`),
    placeholderData: keepPreviousData,
  });
  const counts = list.data?.counts ?? {};
  const all = Object.values(counts).reduce((a, b) => a + b, 0);

  const cols: Column<ContractRow>[] = [
    { key: 'n', label: 'Contrato', render: (c) => <><b>{c.number}</b><span className="t2">{c.template?.name}</span></> },
    { key: 's', label: 'Vendedor', render: (c) => <>{c.purchase.seller.name}<span className="t2">{c.purchase.seller.cpfMasked}</span></> },
    { key: 'a', label: 'Aparelho', render: (c) => <>{c.purchase.model} {storage(c.purchase.storageGb)}<span className="t2 mono">{c.purchase.imei}</span></> },
    { key: 'v', label: 'Valor', num: true, render: (c) => brl(c.purchase.price) },
    { key: 'd', label: 'Criado em', render: (c) => fDateTime(c.createdAt) },
    { key: 'st', label: 'Status', render: (c) => c.expired ? <Badge tone="warn">Link expirado</Badge> : <Badge tone={CONTRACT_STATUS[c.status]?.tone}>{CONTRACT_STATUS[c.status]?.label}</Badge> },
  ];

  return (
    <>
      <PageHead title="Contratos" sub="Todos os contratos gerados, com status, selfie e trilha de auditoria." />
      <section className="card">
        <div className="chips" style={{ marginBottom: 14 }} role="tablist">
          {TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={status === k} className={`chip${status === k ? ' on' : ''}`} onClick={() => { setStatus(k); setPage(1); }}>
              {l} <b>{k ? counts[k] ?? 0 : all}</b>
            </button>
          ))}
        </div>
        <div className="toolbar"><input className="input grow" type="search" placeholder="Buscar por nº, vendedor ou IMEI" aria-label="Buscar contratos" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
        {list.isLoading ? <Spinner /> : <DataTable rows={list.data?.items ?? []} columns={cols} onRowClick={(r) => setOpen(r.id)} empty="Nenhum contrato encontrado." />}
        {list.data && <Pagination page={page} pageSize={20} total={list.data.total} onPage={setPage} />}
      </section>
      {open && <ContractModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function ContractModal({ id, onClose }: { id: string; onClose: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [selfie, setSelfie] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({ queryKey: ['contract', id], queryFn: () => api<ContractDetail>(`/api/contracts/${id}`) });
  const c = q.data;

  useEffect(() => {
    if (!c?.hasSelfie) return;
    let url: string | null = null;
    apiBlob(`/api/contracts/${id}/selfie`).then((b) => { url = URL.createObjectURL(b); setSelfie(url); }).catch(() => undefined);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [c?.hasSelfie, id]);

  const refresh = () => { qc.invalidateQueries({ queryKey: ['contracts'] }); qc.invalidateQueries({ queryKey: ['contract', id] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const newLink = useMutation({
    mutationFn: () => api<{ signUrl: string }>(`/api/contracts/${id}/link`, { method: 'POST' }),
    onSuccess: (r) => { setLink(r.signUrl); refresh(); },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Erro', true),
  });

  return (
    <Modal
      title={c ? `Contrato ${c.number}` : 'Contrato'}
      onClose={onClose}
      wide
      footer={c && (
        <>
          <Button icon="copy" onClick={() => copyText(c.text, toast, 'Texto copiado')}>Copiar texto</Button>
          <Button icon="download" onClick={() => download(`/api/contracts/${id}/pdf`, `contrato-${c.number}.pdf`).catch(() => toast('Erro ao gerar o PDF', true))}>Baixar PDF</Button>
          {c.status === 'PENDING' && (
            <>
              <Button variant="danger" onClick={() => setConfirm(true)}>Cancelar contrato</Button>
              <Button variant="primary" icon="qr" loading={newLink.isPending} onClick={() => newLink.mutate()}>Gerar novo link</Button>
            </>
          )}
        </>
      )}
    >
      {!c ? <Spinner /> : (
        <div className="grid gm">
          <div className="paper">{c.text}</div>
          <div className="grid" style={{ gap: 14 }}>
            {selfie ? <img className="selfie" src={selfie} alt="Selfie da validação facial" /> : <div className="selfie-ph">{c.status === 'SIGNED' ? 'Selfie não disponível' : 'A selfie aparece aqui depois da assinatura'}</div>}
            <dl className="dl">
              <dt>Status</dt><dd><Badge tone={CONTRACT_STATUS[c.status]?.tone}>{CONTRACT_STATUS[c.status]?.label}</Badge></dd>
              <dt>Vendedor</dt><dd>{c.purchase.seller.name}</dd>
              <dt>CPF</dt><dd>{c.purchase.seller.cpfMasked}</dd>
              <dt>Aparelho</dt><dd>{c.purchase.model} {storage(c.purchase.storageGb)}</dd>
              <dt>IMEI</dt><dd className="mono">{c.purchase.imei}</dd>
              <dt>Consulta IMEI</dt><dd><Badge tone={IMEI_STATUS[c.purchase.imeiStatus]?.tone}>{IMEI_STATUS[c.purchase.imeiStatus]?.label}</Badge></dd>
              <dt>Valor</dt><dd>{brl(c.purchase.price)}</dd>
              {c.faceScore != null && <><dt>Similaridade facial</dt><dd>{(c.faceScore * 100).toFixed(1).replace('.', ',')}%</dd></>}
              {c.signerIp && <><dt>IP do signatário</dt><dd>{c.signerIp}</dd></>}
              <dt>Hash do texto</dt><dd className="mono" style={{ fontSize: 12 }}>{c.textSha256.slice(0, 24)}…</dd>
            </dl>
            <div>
              <div className="label">Trilha de auditoria</div>
              <div className="tl">
                {c.trail.map((t, i) => (
                  <div key={i}><span className="d" /><span>{ACTION_LABEL[t.action] ?? t.action}{typeof t.meta?.by === 'string' ? ` por ${t.meta.by}` : ''}<small>{fDateTime(t.createdAt)}</small></span></div>
                ))}
              </div>
            </div>
            {link && (
              <div className="qrbox">
                <QRCodeSVG value={link} size={220} marginSize={2} />
                <div className="linkbox mono">{link}</div>
                <Button size="sm" icon="copy" onClick={() => copyText(link, toast, 'Link copiado')}>Copiar link</Button>
              </div>
            )}
            {c.status === 'PENDING' && !link && <p className="hint"><Icon name="qr" /> Por segurança, o link original não fica salvo. Gere um novo link para reenviar (o anterior deixa de funcionar).</p>}
          </div>
        </div>
      )}
      {confirm && c && (
        <Confirm
          danger
          message={`Cancelar o contrato ${c.number}? O link de assinatura deixa de funcionar e a compra é cancelada.`}
          confirmLabel="Cancelar contrato"
          onClose={() => setConfirm(false)}
          onConfirm={async () => { await api(`/api/contracts/${id}/cancel`, { body: {} }); toast('Contrato cancelado'); refresh(); }}
        />
      )}
    </Modal>
  );
}
