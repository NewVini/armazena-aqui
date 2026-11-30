import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { brl } from '../lib/format';
import { Icon } from '../components/Icon';
import { Alert, Card, Delta, Kpi, Spinner } from '../components/ui';
import { useBranding } from '../lib/branding';
import { Donut, HBars, MonthBars } from '../components/charts';
import { PurchaseTable, type PurchaseRow } from './Devices';
import { ContractModal } from './Contracts';

interface DashboardData {
  month: { count: number; value: number };
  prevMonth: { count: number; value: number };
  pendingContracts: number;
  pendingList: Array<{ id: string; number: string; model: string; price: number; sellerName: string }>;
  blocked: { month: number; prevMonth: number };
  topModels: Array<{ label: string; value: number }>;
  imeiChecks: Record<string, number>;
  recent: PurchaseRow[];
  series: Array<{ month: string; count: number; value: number }>;
}

export default function Dashboard() {
  const { user, can } = useAuth();
  const brand = useBranding();
  const welcome = !!(useLocation().state as { welcome?: boolean } | null)?.welcome;
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashboardData>('/api/reports/dashboard'), refetchInterval: 60_000 });
  if (q.isLoading || !q.data) return <Spinner />;
  const d = q.data;
  const ticket = d.month.count ? d.month.value / d.month.count : 0;
  const ticketPrev = d.prevMonth.count ? d.prevMonth.value / d.prevMonth.count : 0;
  const k = d.imeiChecks;
  const checks = (k.REGULAR ?? 0) + (k.BLOCKED ?? 0) + (k.INVALID ?? 0) + (k.UNAVAILABLE ?? 0);

  // Loja criada pelo site ainda sem endereço: o contrato usa esses dados como comprador.
  const missingCompany = brand.company.name !== '' && (!brand.company.address || brand.company.address.trim().length < 5);

  return (
    <>
      {welcome && <Alert tone="ok" icon="check" title="Conta criada. Bem-vindo ao Contrato Salvo!">Sua loja já está pronta para registrar a primeira compra.</Alert>}
      {missingCompany && can('MANAGER') && (
        <Alert tone="warn" icon="alert" title="Complete os dados da empresa">
          O endereço da loja aparece no contrato como comprador. <Link to="/config/marca" style={{ fontWeight: 600 }}>Preencher agora</Link>
        </Alert>
      )}
      <section className="hero">
        <div>
          <div style={{ fontWeight: 600, opacity: 0.92 }}>Olá, {user?.name.split(' ')[0]}. Investido em aparelhos neste mês</div>
          <div className="big">{brl(d.month.value)}</div>
          <div style={{ fontSize: 14, opacity: 0.9 }}>
            {d.month.count} aparelhos comprados · {d.pendingContracts} {d.pendingContracts === 1 ? 'contrato aguardando' : 'contratos aguardando'} assinatura
          </div>
        </div>
        <nav className="qa" aria-label="Atalhos">
          <Link to="/compras/nova"><span className="c"><Icon name="plus" /></span>Nova compra</Link>
          <Link to="/imei"><span className="c"><Icon name="shield" /></span>Consultar IMEI</Link>
          <Link to="/contratos"><span className="c"><Icon name="doc" /></span>Contratos</Link>
          <Link to="/relatorios"><span className="c"><Icon name="chart" /></span>Relatórios</Link>
        </nav>
      </section>

      <div className="grid g4">
        <Kpi icon="phone" label="Aparelhos no mês" value={d.month.count} delta={<Delta cur={d.month.count} prev={d.prevMonth.count} />} />
        <Kpi icon="wallet" label="Ticket médio" value={brl(ticket)} delta={<Delta cur={ticket} prev={ticketPrev} />} />
        <Kpi icon="clock" label="Aguardando assinatura" value={d.pendingContracts} delta={<div className="delta">contratos enviados</div>} />
        <Kpi icon="alert" label="IMEIs barrados no mês" value={d.blocked.month} delta={<div className="delta">{d.blocked.prevMonth} no mês anterior</div>} />
      </div>

      <div className="grid gm mt">
        <Card title="Valor investido por mês"><MonthBars data={d.series} metric="value" /></Card>
        <Card title="Aguardando assinatura" action={<Link className="link" to="/contratos">Ver todos</Link>}>
          <div className="list">
            {d.pendingList.length ? d.pendingList.map((c) => (
              <div className="li" key={c.id}>
                <span className="ic2"><Icon name="qr" /></span>
                <div className="tx"><b>{c.sellerName}</b><span className="t2">{c.model} · {brl(c.price)}</span></div>
                <button className="btn sm" onClick={() => setOpen(c.id)}>Abrir</button>
              </div>
            )) : <p className="empty">Nenhum contrato pendente.</p>}
          </div>
        </Card>
      </div>

      <div className="grid g2 mt">
        <Card title="Modelos mais comprados (90 dias)"><HBars rows={d.topModels} /></Card>
        <Card title="Consultas de IMEI (90 dias)">
          <Donut
            center={{ value: String(checks), label: 'consultas' }}
            parts={[
              { label: 'Regulares', value: k.REGULAR ?? 0, color: 'var(--ok)' },
              { label: 'Bloqueados', value: k.BLOCKED ?? 0, color: 'var(--bad)' },
              { label: 'Inválidos ou indisponíveis', value: (k.INVALID ?? 0) + (k.UNAVAILABLE ?? 0), color: 'var(--warn)' },
            ]}
          />
        </Card>
      </div>

      <Card title="Últimas compras" action={<Link className="link" to="/aparelhos">Ver base completa</Link>} className="mt">
        <PurchaseTable rows={d.recent} />
      </Card>
      {open && <ContractModal id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
