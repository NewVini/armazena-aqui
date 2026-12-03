import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { brl, fDateTime, PAYMENT_LABEL } from '../../lib/format';
import { Alert, Button, Spinner } from '../../components/ui';
import { Icon, type IconName } from '../../components/Icon';
import { Bars3D, Count, Delta, Donut3D, Funnel3D, Gauge, num, Panel as Box, Ribbon, Seg } from '../../components/neon';

type Situation = 'pagante' | 'teste' | 'atraso' | 'suspensa' | 'cortesia';
type D = number | null;
interface Dash {
  keys: string[];
  hourly: boolean;
  status: { mercadoPago: boolean; imei: string; face: string };
  kpis: { received: number; receivedD: D; stores: number; storesD: D; volume: number; volumeD: D; ticket: number; ticketD: D; purchases: number; purchasesD: D; contracts: number; contractsD: D; contractsCreated: number; pending: number; mrr: number; potential: number; totalStores: number; active: number; paying: number; trials: number; trialsEnding: number; users: number; users2fa: number; imei: number; imeiBad: number; canceled: number };
  series: Record<'received' | 'volume' | 'purchases' | 'contracts' | 'stores' | 'ticket', number[]>;
  funnel: Array<{ label: string; n: number }>;
  models: Array<{ name: string; n: number }>;
  hours: number[];
  situations: Array<{ id: Situation; count: number }>;
  payments: Array<{ method: string; value: number }>;
  stock: { units: number; value: number };
  topStores: Array<{ id: string; name: string; purchases: number; value: number }>;
  trials: Array<{ id: string; name: string; daysLeft: number; total: number; purchases: number }>;
  feed: Array<{ id: string; at: string; kind: string; label: string; store: string }>;
  generatedAt: string;
}

const SIT: Record<Situation, [string, string]> = { pagante: ['Pagantes', '#0aac23'], teste: ['Em teste', '#338ced'], atraso: ['Em atraso', '#fbb315'], suspensa: ['Suspensas', '#dc3c3d'], cortesia: ['Cortesia', '#8b93a3'] };
const PAY_COLORS = ['#e76624', '#338ced', '#00a888'];
const FEED_ICON: Record<string, IconName> = { 'tenant.signup': 'store', 'tenant.created': 'store', 'billing.checkout_started': 'wallet', 'billing.subscription_updated': 'wallet', 'contract.signed': 'check', 'imei.blocked_detected': 'alert' };
const PERIODS = [[1, 'Hoje'], [7, '7 dias'], [30, '30 dias']] as const;
const SHOW_MS = 4500;
const brl0 = (n: number) => (Math.abs(n) >= 10_000 ? brl(Math.round(n)).replace(/,00$/, '') : brl(n));
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  return m < 1 ? 'agora' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};

function Clock() {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setT(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <time className="nx-clock">{t.toLocaleTimeString('pt-BR')}</time>;
}

export default function Panel() {
  const { user } = useAuth();
  const [days, setDays] = useState(7);
  const [demo, setDemo] = useState(false);
  const q = useQuery({ queryKey: ['dash', days, demo], queryFn: () => api<Dash>(`/api/admin/dashboard?days=${days}&demo=${demo ? 1 : 0}`), refetchInterval: 20_000, placeholderData: (p) => p });
  const wrap = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState<number | null>(null);
  const d = q.data;

  // Apresentação: tela cheia, com destaque passando de cartão em cartão.
  useEffect(() => {
    const on = () => { if (!document.fullscreenElement) setShow(null); };
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  useEffect(() => {
    const cards = wrap.current?.querySelectorAll<HTMLElement>('.nx-card');
    cards?.forEach((c) => c.classList.remove('focus'));
    if (show === null || !cards?.length) return;
    const el = cards[show % cards.length]!;
    el.classList.add('focus');
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const id = setTimeout(() => setShow(show + 1), SHOW_MS);
    return () => clearTimeout(id);
  }, [show]);

  if (q.isError && !d) return <Alert tone="bad" icon="alert" title="Não foi possível carregar o painel">Tente de novo em instantes.</Alert>;
  if (!d) return <Spinner />;
  const k = d.kpis;
  const s = d.series;
  const lab = d.keys.map((x) => (d.hourly ? `${Number(x.slice(11))}h` : `${x.slice(8, 10)}/${x.slice(5, 7)}`));
  const titles = d.keys.map((x) => (d.hourly ? `${Number(x.slice(11))}h às ${Number(x.slice(11)) + 1}h` : new Date(`${x}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: 'UTC' })));
  const peak = Math.max(...d.hours);
  const topPay = d.payments.slice(0, 3);
  const restPay = d.payments.slice(3).reduce((a, p) => a + p.value, 0);
  const pays = [...topPay.map((p, i) => ({ label: PAYMENT_LABEL[p.method] ?? p.method, value: p.value, color: PAY_COLORS[i]! })), ...(restPay ? [{ label: 'Outras', value: restPay, color: '#8b93a3' }] : [])];
  const maxModel = Math.max(1, ...d.models.map((m) => m.n));
  const maxStore = Math.max(1, ...d.topStores.map((t) => t.value));
  const period = PERIODS.find(([n]) => n === days)![1].toLowerCase();

  const exportCsv = () => {
    const cell = (v: unknown) => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    const rows = [['periodo', 'compras', 'volume', 'contratos assinados', 'novas lojas', 'recebido'], ...d.keys.map((x, i) => [x, s.purchases[i], s.volume[i], s.contracts[i], s.stores[i], s.received[i]]), [], ['situacao', 'lojas'], ...d.situations.map((x) => [SIT[x.id][0], x.count]), [], ['modelo', 'compras'], ...d.models.map((m) => [m.name, m.n]), [], ['loja', 'compras', 'valor'], ...d.topStores.map((t) => [t.name, t.purchases, t.value])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`﻿${rows.map((r) => r.map(cell).join(';')).join('\n')}`], { type: 'text/csv;charset=utf-8' }));
    a.download = `painel-${days}d-${new Date().toLocaleDateString('sv-SE')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const start = () => {
    setShow(0);
    void wrap.current?.requestFullscreen?.().catch(() => undefined);
  };
  const stop = () => {
    setShow(null);
    if (document.fullscreenElement) void document.exitFullscreen();
  };
  const big = (title: string, value: number, f: (n: number) => string, delta: D, data: number[], sub?: string) => (
    <Box className="nx-kpi" spot>
      <span className="nx-l">{title}</span>
      <b className="nx-v"><Count value={value} format={f} /></b>
      {sub ? <span className="nx-sub">{sub}</span> : <Delta value={delta} />}
      <Ribbon data={data} />
    </Box>
  );

  return (
    <div className={`nx${show !== null ? ' showing' : ''}`} ref={wrap}>
      <div className="nx-head">
        <div><span className="nx-hi">Olá, {user?.name.split(' ')[0]}</span><h1>Centro de comando</h1></div>
        <div className="nx-tools">
          <span className={`nx-chip ${d.status.mercadoPago ? 'ok' : 'off'}`}><i />Mercado Pago {d.status.mercadoPago ? 'ligado' : 'desligado'}</span>
          <span className={`nx-chip ${d.status.imei === 'mock' ? 'warn' : 'ok'}`}><i />IMEI {d.status.imei === 'mock' ? 'simulado' : d.status.imei === 'manual' ? 'manual' : 'automático'}</span>
          <span className={`nx-chip ${d.status.face === 'mock' ? 'warn' : 'ok'}`}><i />Biometria {d.status.face === 'mock' ? 'simulada' : 'ativa'}</span>
          <Clock />
          <div className="nx-period" role="radiogroup" aria-label="Período">{PERIODS.map(([n, l]) => <button key={n} role="radio" aria-checked={days === n} onClick={() => setDays(n)}>{l}</button>)}</div>
          {show === null ? <Button onClick={start}>▶ Apresentação</Button> : <Button onClick={stop}>Encerrar</Button>}
          <Button icon="download" onClick={exportCsv}>Exportar</Button>
        </div>
      </div>

      <div className="nx-top">
        <Box dark className="nx-hero">
          <Gauge value={k.totalStores ? k.active / k.totalStores : 0} label="ATIVAÇÃO" />
          <p><b>{num(k.active)}</b> de <b>{num(k.totalStores)}</b> lojas já fizeram a primeira compra</p>
        </Box>
        <div className="nx-four">
          {big('Receita recebida', k.received, brl0, k.receivedD, s.received)}
          {big('Novas lojas', k.stores, (n) => num(Math.round(n)), k.storesD, s.stores)}
          {big('Volume comprado pelas lojas', k.volume, brl0, k.volumeD, s.volume)}
          {big('Ticket médio por aparelho', k.ticket, brl0, k.ticketD, s.ticket.filter((v) => v > 0))}
        </div>
      </div>

      <div className="nx-six">
        <Box spot><span className="nx-l">Assinantes</span><b className="nx-m"><Count value={k.paying} /></b><Seg value={k.totalStores ? k.paying / k.totalStores : 0} label="Assinantes sobre o total de lojas" /></Box>
        <Box spot><span className="nx-l">Receita por mês</span><b className="nx-m"><Count value={k.mrr} format={brl0} /></b><small>até {brl0(k.potential)} com os testes</small></Box>
        <Box spot><span className="nx-l">Em teste</span><b className="nx-m"><Count value={k.trials} /></b><small>{k.trialsEnding ? `${num(k.trialsEnding)} ${k.trialsEnding === 1 ? 'vence' : 'vencem'} em 7 dias` : 'nenhum vence em 7 dias'}</small></Box>
        <Box spot><span className="nx-l">Contratos assinados</span><b className="nx-m"><Count value={k.contracts} /></b><Delta value={k.contractsD} /></Box>
        <Box spot><span className="nx-l">Aguardando assinatura</span><b className="nx-m"><Count value={k.pending} /></b><small>contratos enviados</small></Box>
        <Box spot><span className="nx-l">Usuários com 2 etapas</span><b className="nx-m">{num(k.users2fa)} / {num(k.users)}</b><Seg value={k.users ? k.users2fa / k.users : 0} label="Usuários com verificação em duas etapas" /></Box>
      </div>

      <div className="nx-wide">
        <Box dark title={d.hourly ? 'Compras e contratos por hora' : 'Compras e contratos por dia'} action={<span className="nx-live"><i />AO VIVO</span>}>
          <Bars3D labels={lab} titles={titles} bars={s.purchases} line={s.contracts} barName="Compras" lineName="Contratos assinados" />
          <ul className="nx-legend"><li><i className="sq" />Compras</li><li><i className="ln" />Contratos assinados</li></ul>
        </Box>
        <Box dark title="Funil de assinantes"><Funnel3D steps={d.funnel} /></Box>
      </div>

      <div className="nx-three">
        <Box title="Modelos mais comprados" spot>
          {d.models.length === 0 ? <p className="nx-empty">Sem compras em {period}.</p> : <ol className="nx-rank">{d.models.map((m) => <li key={m.name}><span>{m.name}</span><b>{num(m.n)}</b><Seg value={m.n / maxModel} label={m.name} /></li>)}</ol>}
        </Box>
        <Box dark title="Horários de pico" action={peak > 0 && <span className="nx-live still">PICO ÀS {d.hours.indexOf(peak)}H</span>}>
          <Bars3D height={270} labels={d.hours.map((_, h) => `${h}h`)} titles={d.hours.map((_, h) => `${h}h às ${h + 1}h`)} bars={d.hours} barName="Compras" />
        </Box>
        <Box title="Situação das lojas · formas de pagamento" spot>
          <Donut3D data={d.situations.map((x) => ({ label: SIT[x.id][0], value: x.count, color: SIT[x.id][1] }))} empty="Nenhuma loja ainda." />
          <div className="sep" />
          <Donut3D data={pays} format={brl0} empty={`Sem compras em ${period}.`} />
        </Box>
      </div>

      <div className="nx-three">
        <Box title="Testes por vencer" action={<Link className="link" to="/plataforma/lojas">Abrir</Link>} spot>
          {d.trials.length === 0 ? <p className="nx-empty">Nenhuma loja em teste.</p> : <ol className="nx-queue">{d.trials.map((t) => <li key={t.id}><i className={t.daysLeft <= 0 ? 'bad' : t.daysLeft <= 3 ? 'warn' : 'ok'} /><span>{t.name}<small>{t.purchases ? `${num(t.purchases)} ${t.purchases === 1 ? 'compra' : 'compras'}` : 'ainda não comprou'}</small></span><Seg value={t.daysLeft / t.total} label="Tempo de teste restante" /><b>{t.daysLeft < 0 ? 'vencido' : t.daysLeft === 0 ? 'hoje' : `${t.daysLeft} d`}</b></li>)}</ol>}
        </Box>
        <Box title="Feed ao vivo" action={<span className="nx-live"><i />AO VIVO</span>} spot>
          {d.feed.length === 0 ? <p className="nx-empty">Nada ainda.</p> : <ul className="nx-feed" tabIndex={0} aria-label="Acontecimentos recentes">{d.feed.map((f, i) => <li key={f.id} style={{ animationDelay: `${i * 50}ms` }}><span className={`ic${f.kind === 'imei.blocked_detected' ? ' bad' : ''}`}><Icon name={FEED_ICON[f.kind] ?? 'clock'} /></span><span>{f.store}<small>{f.label}</small></span><time dateTime={f.at} title={fDateTime(f.at)}>{ago(f.at)}</time></li>)}</ul>}
        </Box>
        <Box title="Operação das lojas" spot>
          <div className="nx-ops"><div><b><Count value={d.stock.units} /></b><span>aparelhos em estoque</span></div><div><b>{brl0(d.stock.value)}</b><span>em estoque</span></div><div className={k.imeiBad ? 'bad' : ''}><b><Count value={k.imeiBad} /></b><span>IMEIs bloqueados em {num(k.imei)} consultas</span></div></div>
          <h4>Lojas mais ativas</h4>
          {d.topStores.length === 0 ? <p className="nx-empty">Sem compras em {period}.</p> : <ol className="nx-rank">{d.topStores.map((t) => <li key={t.id}><span>{t.name}</span><b>{brl0(t.value)}</b><Seg value={t.value / maxStore} label={t.name} /></li>)}</ol>}
        </Box>
      </div>
      <label className="nx-foot"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Incluir a loja de demonstração · última leitura {fDateTime(d.generatedAt)}</label>
    </div>
  );
}
