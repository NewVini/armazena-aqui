import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { brl, fDate, maskDocument, maskPhone } from '../../lib/format';
import { Alert, Badge, Button, Card, DataTable, Kpi, Modal, PageHead, SelectField, Spinner, TextField, copyText, useToast } from '../../components/ui';

interface T { id: string; name: string; slug: string; city: string; contactPhone: string | null; source: string | null; subscriptionStatus: string | null; plan: 'ESSENCIAL' | 'PRO' | 'REDE'; status: string; createdAt: string; users: number; purchasesThisMonth: number; monthlyPrice: number }
const STATUS: Record<string, { label: string; tone: 'ok' | 'brand' | 'bad' | 'warn' }> = { ACTIVE: { label: 'Ativa', tone: 'ok' }, TRIAL: { label: 'Teste', tone: 'brand' }, PAST_DUE: { label: 'Inadimplente', tone: 'bad' }, SUSPENDED: { label: 'Suspensa', tone: 'warn' } };
const PLANS = { ESSENCIAL: 'Essencial', PRO: 'Pro', REDE: 'Rede' } as const;

export default function Tenants() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin-tenants'], queryFn: () => api<{ items: T[]; metrics: { active: number; trial: number; pastDue: number; mrr: number } }>('/api/admin/tenants') });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ email: string; pass: string } | null>(null);
  const patch = async (id: string, body: Partial<Pick<T, 'plan' | 'status'>>) => {
    try {
      await api(`/api/admin/tenants/${id}`, { method: 'PATCH', body });
      toast('Loja atualizada');
      qc.invalidateQueries({ queryKey: ['admin-tenants'] });
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    }
  };
  if (!q.data) return <Spinner />;
  const m = q.data.metrics;
  return (
    <>
      <PageHead title="Lojas (SaaS)" sub="Lojistas assinantes, planos e uso da plataforma." actions={<Button variant="primary" icon="plus" onClick={() => setCreating(true)}>Nova loja</Button>} />
      <div className="grid g4">
        <Kpi label="Lojas ativas" value={m.active} />
        <Kpi label="Receita recorrente (MRR)" value={brl(m.mrr)} />
        <Kpi label="Em período de teste" value={m.trial} />
        <Kpi label="Inadimplentes" value={m.pastDue} />
      </div>
      <Card className="mt">
        <DataTable
          rows={q.data.items}
          columns={[
            { key: 'n', label: 'Loja', render: (t) => <><b>{t.name}</b>{t.source === 'site' && <> <Badge tone="brand">Cadastro pelo site</Badge></>}<span className="t2">{[t.city, t.contactPhone && `WhatsApp ${maskPhone(t.contactPhone)}`].filter(Boolean).join(' · ')}</span></> },
            { key: 'p', label: 'Plano', render: (t) => <select className="select" aria-label={`Plano de ${t.name}`} value={t.plan} onChange={(e) => patch(t.id, { plan: e.target.value as T['plan'] })}>{Object.entries(PLANS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> },
            { key: 'u', label: 'Usuários', num: true, render: (t) => t.users },
            { key: 'c', label: 'Compras no mês', num: true, render: (t) => t.purchasesThisMonth },
            { key: 'd', label: 'Cliente desde', render: (t) => fDate(t.createdAt) },
            { key: 's', label: 'Status', render: (t) => <><Badge tone={STATUS[t.status]?.tone}>{STATUS[t.status]?.label}</Badge>{t.subscriptionStatus && <span className="t2">Mercado Pago: {({ authorized: 'assinatura ativa', pending: 'aguardando pagamento', paused: 'pausada', cancelled: 'cancelada' } as Record<string, string>)[t.subscriptionStatus] ?? t.subscriptionStatus}</span>}</> },
            { key: 'a', label: 'Ação', render: (t) => <select className="select" aria-label={`Status de ${t.name}`} value={t.status} onChange={(e) => patch(t.id, { status: e.target.value })}>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select> },
          ]}
        />
      </Card>
      {creating && <NewTenant onClose={() => setCreating(false)} onCreated={(email, pass) => { setCreating(false); setCreated({ email, pass }); qc.invalidateQueries({ queryKey: ['admin-tenants'] }); }} />}
      {created && (
        <Modal title="Loja criada" onClose={() => setCreated(null)} footer={<Button variant="primary" onClick={() => setCreated(null)}>Entendi</Button>}>
          <Alert tone="warn" icon="key" title="Senha temporária do responsável (exibida uma única vez)" />
          <dl className="dl" style={{ marginTop: 16 }}><dt>E-mail</dt><dd>{created.email}</dd><dt>Senha</dt><dd className="mono">{created.pass}</dd></dl>
          <Button size="sm" icon="copy" style={{ marginTop: 12 }} onClick={() => copyText(created.pass, toast, 'Senha copiada')}>Copiar senha</Button>
        </Modal>
      )}
    </>
  );
}

function NewTenant({ onClose, onCreated }: { onClose: () => void; onCreated: (email: string, pass: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', slug: '', legalName: '', cnpj: '', address: '', city: '', plan: 'PRO', ownerName: '', ownerEmail: '' });
  const [busy, setBusy] = useState(false);
  const up = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api<{ owner: { email: string; temporaryPassword: string } }>('/api/admin/tenants', {
        body: { name: f.name, slug: f.slug, legalName: f.legalName, cnpj: f.cnpj, address: f.address, city: f.city, plan: f.plan, owner: { name: f.ownerName, email: f.ownerEmail } },
      });
      onCreated(r.owner.email, r.owner.temporaryPassword);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro', true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Nova loja" onClose={onClose} footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" loading={busy} onClick={submit}>Criar loja</Button></>}>
      <div className="fgrid">
        <TextField label="Nome da loja" span value={f.name} onChange={(e) => { up('name', e.target.value); up('slug', e.target.value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)); }} />
        <TextField label="Identificador" value={f.slug} onChange={(e) => up('slug', e.target.value)} hint="Letras minúsculas, números e hífen." />
        <SelectField label="Plano" value={f.plan} onChange={(e) => up('plan', e.target.value)}>{Object.entries(PLANS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</SelectField>
        <TextField label="Razão social" span value={f.legalName} onChange={(e) => up('legalName', e.target.value)} />
        <TextField label="CPF ou CNPJ" value={f.cnpj} onChange={(e) => up('cnpj', maskDocument(e.target.value))} />
        <TextField label="Cidade/UF" value={f.city} onChange={(e) => up('city', e.target.value)} />
        <TextField label="Endereço" span value={f.address} onChange={(e) => up('address', e.target.value)} />
        <TextField label="Responsável" value={f.ownerName} onChange={(e) => up('ownerName', e.target.value)} />
        <TextField label="E-mail do responsável" type="email" value={f.ownerEmail} onChange={(e) => up('ownerEmail', e.target.value)} />
      </div>
      <p className="hint">A loja começa com 14 dias de teste, modelo de contrato padrão e tabela de preços inicial.</p>
    </Modal>
  );
}
