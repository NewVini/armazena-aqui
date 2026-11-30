import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { brl, brlK, pct, PURCHASE_STATUS } from '../lib/format';
import { Card, DataTable, Kpi, PageHead, Spinner } from '../components/ui';
import { HBars, MonthBars } from '../components/charts';

interface BI {
  kpis: { count: number; total: number; avgTicket: number; potentialMargin: number; signRate: number; avgMinutesToSign: number; sellThrough: number };
  series: Array<{ month: string; count: number; value: number }>;
  byModel: Array<{ model: string; count: number; value: number; avgBattery: number }>;
  byCondition: Array<{ label: string; value: number }>;
  byPayment: Array<{ label: string; value: number }>;
  byUser: Array<{ label: string; value: number; count: number }>;
  byStatus: Array<{ label: string; value: number }>;
  battery: Array<{ label: string; value: number }>;
  users: Array<{ id: string; name: string }>;
}

export default function Reports() {
  const [days, setDays] = useState(90);
  const [userId, setUserId] = useState('');
  const q = useQuery({
    queryKey: ['bi', days, userId],
    queryFn: () => api<BI>(`/api/reports/bi?${new URLSearchParams({ days: String(days), ...(userId && { userId }) })}`),
    placeholderData: keepPreviousData,
  });
  const d = q.data;
  return (
    <>
      <PageHead title="Relatórios e BI" sub="Compra, assinatura e estoque. Filtre por período e atendente." />
      <div className="toolbar" style={{ maxWidth: 640 }}>
        <select className="select" aria-label="Período" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={30}>Últimos 30 dias</option><option value={90}>Últimos 90 dias</option><option value={180}>Últimos 6 meses</option><option value={0}>Todo o período</option>
        </select>
        <select className="select" aria-label="Atendente" value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Todos os atendentes</option>
          {d?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      {!d ? <Spinner /> : (
        <div style={{ opacity: q.isFetching ? 0.6 : 1, transition: 'opacity .2s' }}>
          <div className="grid g4">
            <Kpi label="Aparelhos comprados" value={d.kpis.count} delta={<div className="delta">{pct(d.kpis.sellThrough)} já revendidos</div>} />
            <Kpi label="Valor investido" value={brlK(d.kpis.total)} delta={<div className="delta">ticket médio {brl(d.kpis.avgTicket)}</div>} />
            <Kpi label="Margem potencial" value={brlK(d.kpis.potentialMargin)} delta={<div className="delta">estimativa com revenda a +22%</div>} />
            <Kpi label="Taxa de assinatura" value={pct(d.kpis.signRate)} delta={<div className="delta">tempo médio de {d.kpis.avgMinutesToSign.toFixed(0)} min</div>} />
          </div>
          <div className="grid gm mt">
            <Card title="Compras por mês (quantidade)"><MonthBars data={d.series} metric="count" /></Card>
            <Card title="Por condição"><HBars rows={d.byCondition} /><div className="sep" /><h3 style={{ fontSize: 16, marginBottom: 10 }}>Por forma de pagamento</h3><HBars rows={d.byPayment} /></Card>
          </div>
          <div className="grid g3 mt">
            <Card title="Valor por atendente"><HBars rows={d.byUser} format={brlK} /></Card>
            <Card title="Saúde da bateria"><HBars rows={d.battery} /></Card>
            <Card title="Situação do estoque"><HBars rows={d.byStatus.map((s) => ({ label: PURCHASE_STATUS[s.label]?.label ?? s.label, value: s.value }))} /></Card>
          </div>
          <Card title="Desempenho por modelo" className="mt">
            <DataTable
              rows={d.byModel.map((m) => ({ ...m, id: m.model }))}
              columns={[
                { key: 'm', label: 'Modelo', render: (r) => <b>{r.model}</b> },
                { key: 'n', label: 'Qtde.', num: true, render: (r) => r.count },
                { key: 'v', label: 'Valor investido', num: true, render: (r) => brl(r.value) },
                { key: 't', label: 'Ticket médio', num: true, render: (r) => brl(r.value / r.count) },
                { key: 'b', label: 'Bateria média', num: true, render: (r) => `${r.avgBattery.toFixed(0)}%` },
              ]}
              empty="Sem dados no período."
            />
          </Card>
        </div>
      )}
    </>
  );
}
