import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../lib/api';
import { brl, fDate } from '../../lib/format';
import { Alert, Badge, Button, Card, PageHead, Spinner, useToast } from '../../components/ui';
import { useAuth } from '../../lib/auth';

interface Status { enabled: boolean; price: number; reason: string; status: string; trialEndsAt: string | null; subscriptionStatus: string | null; subscriptionAt: string | null }

const SUB: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  authorized: { label: 'Ativa', tone: 'ok' },
  pending: { label: 'Aguardando pagamento', tone: 'warn' },
  paused: { label: 'Pausada', tone: 'bad' },
  cancelled: { label: 'Cancelada', tone: 'bad' },
};

export default function Billing() {
  const toast = useToast();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['billing'], queryFn: () => api<Status>('/api/billing/status'), refetchInterval: 15_000 });
  const [busy, setBusy] = useState(false);
  if (!q.data) return <Spinner />;
  const s = q.data;
  const sub = s.subscriptionStatus ? SUB[s.subscriptionStatus] : null;
  const active = s.subscriptionStatus === 'authorized';
  const trialLeft = s.trialEndsAt ? Math.ceil((new Date(s.trialEndsAt).getTime() - Date.now()) / 86_400_000) : null;

  const subscribe = async () => {
    setBusy(true);
    try {
      const r = await api<{ url: string }>('/api/billing/subscribe', { method: 'POST' });
      window.location.href = r.url;
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Erro ao abrir o pagamento', true);
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Assinatura" sub="Plano da sua loja no Contrato Salvo." />
      <div className="grid gm">
        <Card>
          <div className="bill">
            <div>
              <span className="muted">{s.reason}</span>
              <div className="bill-price"><b>{brl(s.price)}</b><span>/mês</span></div>
              <div className="row" style={{ gap: 8 }}>
                {sub ? <Badge tone={sub.tone}>{sub.label}</Badge> : <Badge>Sem assinatura</Badge>}
                {s.status === 'TRIAL' && trialLeft !== null && <Badge tone={trialLeft > 3 ? 'brand' : 'warn'}>{trialLeft > 0 ? `Teste grátis: ${trialLeft} dia(s)` : 'Teste grátis encerrado'}</Badge>}
                {s.status === 'PAST_DUE' && <Badge tone="bad">Pagamento pendente</Badge>}
              </div>
            </div>
            {!active && can('OWNER') && (
              <Button variant="primary" icon="wallet" loading={busy} disabled={!s.enabled} onClick={subscribe}>{s.subscriptionStatus === 'pending' ? 'Concluir pagamento' : 'Assinar com Mercado Pago'}</Button>
            )}
          </div>
          {!s.enabled && <Alert tone="warn" icon="clock" title="A assinatura online ainda não está disponível">Enquanto isso, sua loja continua usando o sistema normalmente.</Alert>}
          {active && <Alert tone="ok" icon="check" title="Assinatura ativa">A cobrança é renovada todo mês no Mercado Pago. Você gerencia o cartão e cancela pela sua conta do Mercado Pago.</Alert>}
          {!can('OWNER') && !active && <p className="hint">Só o proprietário da loja pode assinar.</p>}
        </Card>
        <Card title="Como funciona">
          <ul className="bill-list">
            <li>Pagamento com cartão de crédito ou saldo do Mercado Pago.</li>
            <li>Cobrança mensal automática, sem fidelidade.</li>
            <li>A situação desta página atualiza sozinha depois do pagamento.</li>
            {s.subscriptionAt && <li>Última atualização: {fDate(s.subscriptionAt)}.</li>}
          </ul>
        </Card>
      </div>
    </>
  );
}
