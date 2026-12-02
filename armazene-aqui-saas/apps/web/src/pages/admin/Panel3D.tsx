import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { brl, fDateTime } from '../../lib/format';
import { Alert, Button, Card, DataTable, Modal, PageHead, Spinner } from '../../components/ui';
import { Icon, type IconName } from '../../components/Icon';
import type { Hover, SceneId, Show3D } from '../../components/show3d';

type Situation = 'pagante' | 'teste' | 'atraso' | 'suspensa' | 'cortesia';
interface Store { id: string; name: string; city: string; plan: string; situation: Situation; price: number; createdAt: string; trialEndsAt: string | null; users: number; purchases: number; volume: number }
type Metric = 'received' | 'signups' | 'paid' | 'volume' | 'contracts' | 'imei';
interface Dash {
  months: string[];
  kpis: { mrr: number; arr: number; receivedMonth: number; receivedPrev: number; potential: number; stores: number; paying: number; trials: number; trialsEnding: number; conversion: number | null; canceled30: number; users: number; volumeMonth: number; volumePrev: number; pendingContracts: number };
  series: Record<Metric | 'purchases', number[]>;
  situations: Array<{ id: Situation; count: number }>;
  stores: Store[];
  feed: Array<{ id: string; at: string; label: string; store: string }>;
  generatedAt: string;
}

/** Cores de estado fixas, sempre com rótulo ao lado (nunca só a cor). */
const SIT: Record<Situation, { label: string; color: string }> = {
  pagante: { label: 'Pagantes', color: '#0aac23' },
  teste: { label: 'Em teste', color: '#3987e5' },
  atraso: { label: 'Em atraso', color: '#fbb315' },
  suspensa: { label: 'Suspensas', color: '#dc3c3d' },
  cortesia: { label: 'Cortesia', color: '#8b93a3' },
};
const METRICS: Record<Metric, { label: string; money?: boolean; hint: string }> = {
  received: { label: 'Receita recebida', money: true, hint: 'Cobranças da assinatura aprovadas no Mercado Pago, por mês.' },
  paid: { label: 'Novos assinantes', hint: 'Lojas que autorizaram a assinatura pela primeira vez no mês.' },
  signups: { label: 'Novas lojas', hint: 'Lojas criadas no mês, pelo site ou pelo admin.' },
  volume: { label: 'Volume comprado', money: true, hint: 'Soma das compras de aparelhos feitas pelas lojas no mês.' },
  contracts: { label: 'Contratos assinados', hint: 'Contratos assinados pelos vendedores no mês.' },
  imei: { label: 'Consultas de IMEI', hint: 'Consultas de IMEI feitas pelas lojas no mês.' },
};
/** Roteiro do show: cena + métrica. */
const TOUR: Array<{ scene: SceneId; metric?: Metric }> = [
  { scene: 'barras', metric: 'received' }, { scene: 'anel' }, { scene: 'lojas' }, { scene: 'barras', metric: 'signups' }, { scene: 'barras', metric: 'volume' }, { scene: 'anel' }, { scene: 'barras', metric: 'contracts' }, { scene: 'lojas' },
];
const STEP_MS = 9000;
const num = (n: number) => n.toLocaleString('pt-BR');
const mLabel = (k: string) => new Date(`${k}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'short', timeZone: 'UTC' }).replace('.', '') + (k.endsWith('-01') ? ` ${k.slice(2, 4)}` : '');
const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Número que conta até o valor (com "reduzir movimento", aparece pronto). */
function useCount(value: number) {
  const [v, setV] = useState(reducedMotion() ? value : 0);
  const cur = useRef(v);
  useEffect(() => {
    if (reducedMotion()) return setV(value);
    const from = cur.current;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 1100);
      cur.current = from + (value - from) * (1 - Math.pow(1 - k, 4));
      setV(k === 1 ? value : cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
      else cur.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return v;
}

function Tile({ icon, label, value, money, note, i }: { icon: IconName; label: string; value: number; money?: boolean; note?: ReactNode; i: number }) {
  const v = useCount(value);
  const tilt = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' || reducedMotion()) return;
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--rx', `${(0.5 - (e.clientY - r.top) / r.height) * 12}deg`);
    e.currentTarget.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - 0.5) * 14}deg`);
  };
  const flat = (e: PointerEvent<HTMLDivElement>) => { e.currentTarget.style.setProperty('--rx', '0deg'); e.currentTarget.style.setProperty('--ry', '0deg'); };
  return (
    <div className="p3-tile" style={{ animationDelay: `${i * 70}ms` }} onPointerMove={tilt} onPointerLeave={flat}>
      <div className="p3-tile-in">
        <span className="p3-ic"><Icon name={icon} /></span>
        <span className="p3-l">{label}</span>
        <b>{money ? brl(v) : num(Math.round(v))}</b>
        <small>{note ?? ' '}</small>
      </div>
    </div>
  );
}

export default function Panel3D() {
  const [months, setMonths] = useState(12);
  const [demo, setDemo] = useState(false);
  const q = useQuery({ queryKey: ['dash3d', months, demo], queryFn: () => api<Dash>(`/api/admin/dashboard?months=${months}&demo=${demo ? 1 : 0}`), refetchInterval: 30_000, placeholderData: (p) => p });
  const [scene, setScene] = useState<SceneId>('barras');
  const [metric, setMetric] = useState<Metric>('received');
  const [hover, setHover] = useState<Hover | null>(null);
  const [store, setStore] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const [noGl, setNoGl] = useState(false);
  const [tour, setTour] = useState<number | null>(null);
  const [full, setFull] = useState(false);
  const [ready, setReady] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const show = useRef<Show3D | null>(null);
  const d = q.data;
  const loaded = !!d;

  useEffect(() => {
    if (!loaded || !stage.current) return;
    let dead = false;
    const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#ff7a00';
    void import('../../components/show3d')
      .then(({ Show3D: S }) => {
        if (dead || !stage.current) return;
        show.current = new S(stage.current, { reduced: reducedMotion(), brand, onHover: setHover, onPick: setStore });
        setReady(true);
      })
      .catch(() => { if (!dead) { setNoGl(true); setTable(true); } });
    return () => {
      dead = true;
      show.current?.dispose();
      show.current = null;
      setReady(false);
    };
  }, [loaded]);

  const key = `${metric}|${months}|${demo}`;
  const lastKey = useRef('');
  useEffect(() => {
    if (!ready || !d || !show.current) return;
    const m = METRICS[metric];
    show.current.setBars(d.months.map((k, i) => ({ label: mLabel(k), value: d.series[metric][i] ?? 0, text: m.money ? brl(d.series[metric][i] ?? 0) : num(d.series[metric][i] ?? 0) })), lastKey.current !== key);
    lastKey.current = key;
  }, [ready, d, metric, key]);
  useEffect(() => {
    if (!ready || !d || !show.current) return;
    show.current.setRing(d.situations.map((s) => ({ id: s.id, label: SIT[s.id].label, value: s.count, color: SIT[s.id].color })));
    show.current.setStars(d.stores.map((s) => ({ id: s.id, name: s.name, value: s.volume, color: SIT[s.situation].color, detail: `${SIT[s.situation].label} · ${num(s.purchases)} compras · ${brl(s.volume)}` })));
  }, [ready, d]);
  useEffect(() => { if (ready) show.current?.go(scene); }, [ready, scene]);

  // Show: troca de cena sozinho. Qualquer escolha manual encerra o roteiro.
  useEffect(() => {
    if (tour === null) return;
    const s = TOUR[tour % TOUR.length]!;
    setScene(s.scene);
    if (s.metric) setMetric(s.metric);
    const id = setTimeout(() => setTour(tour + 1), STEP_MS);
    return () => clearTimeout(id);
  }, [tour]);
  useEffect(() => {
    const on = () => {
      const f = !!document.fullscreenElement;
      setFull(f);
      if (!f) setTour(null);
    };
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const startShow = () => {
    setTable(false);
    setTour(0);
    void wrap.current?.requestFullscreen?.().catch(() => undefined);
  };
  const stopShow = () => {
    setTour(null);
    if (document.fullscreenElement) void document.exitFullscreen();
  };
  const manual = (s: SceneId, m?: Metric) => { setTour(null); setScene(s); if (m) setMetric(m); };

  const caption = useMemo(() => {
    if (!d) return null;
    const k = d.kpis;
    if (scene === 'anel') return { t: 'Assinantes por situação', v: num(k.paying), s: `${k.paying === 1 ? 'loja pagante' : 'lojas pagantes'} de ${num(k.stores)}${k.conversion === null ? '' : ` · conversão de ${Math.round(k.conversion * 100)}%`}` };
    if (scene === 'lojas') return { t: 'Universo de lojas', v: num(k.stores), s: 'O tamanho de cada esfera acompanha o valor comprado pela loja' };
    const a = d.series[metric];
    const cur = a[a.length - 1] ?? 0;
    const p = pct(cur, a[a.length - 2] ?? 0);
    return { t: METRICS[metric].label, v: METRICS[metric].money ? brl(cur) : num(cur), s: `neste mês${p === null ? '' : p === 0 ? ', igual ao mês passado' : `, ${p > 0 ? '+' : ''}${p}% sobre o mês passado`}` };
  }, [d, scene, metric]);

  if (q.isError && !d) return <Alert tone="bad" icon="alert" title="Não foi possível carregar o painel">Tente de novo em instantes.</Alert>;
  if (!d || !caption) return <Spinner />;
  const k = d.kpis;
  const vp = pct(k.volumeMonth, k.volumePrev);
  const picked = store ? d.stores.find((s) => s.id === store) : null;
  const fmt = (m: Metric, v: number) => (METRICS[m].money ? brl(v) : num(v));

  return (
    <div className="p3">
      <PageHead title="Painel" sub={`Receita, assinantes e lojas. Atualiza sozinho; última leitura ${fDateTime(d.generatedAt)}.`} actions={<><Button onClick={() => setTable((t) => !t)} aria-pressed={table}>{table ? 'Ver em 3D' : 'Ver em tabela'}</Button><Button variant="primary" icon="chart" disabled={noGl} onClick={startShow}>Iniciar show</Button></>} />
      <div className="p3-filters">
        <div className="chips" role="radiogroup" aria-label="Período">{[6, 12, 24].map((n) => <button key={n} className="chip" role="radio" aria-checked={months === n} onClick={() => setMonths(n)}>{n} meses</button>)}</div>
        <label className="chip"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Incluir loja de demonstração</label>
      </div>

      <div className={`p3-wrap${full ? ' full' : ''}`} ref={wrap}>
        <div className="p3-tiles">
          <Tile i={0} icon="wallet" label="Receita mensal recorrente" value={k.mrr} money note={`${brl(k.arr)} por ano`} />
          <Tile i={1} icon="chart" label="Recebido neste mês" value={k.receivedMonth} money note={`mês passado: ${brl(k.receivedPrev)}`} />
          <Tile i={2} icon="check" label="Assinantes pagantes" value={k.paying} note={k.conversion === null ? 'sem base de conversão ainda' : `conversão: ${Math.round(k.conversion * 100)}%`} />
          <Tile i={3} icon="store" label="Lojas clientes" value={k.stores} note={`${num(k.users)} ${k.users === 1 ? 'usuário ativo' : 'usuários ativos'}`} />
          <Tile i={4} icon="clock" label="Em teste" value={k.trials} note={k.trialsEnding ? `${k.trialsEnding} vence${k.trialsEnding > 1 ? 'm' : ''} em 7 dias` : `${brl(k.potential)}/mês se assinarem`} />
          <Tile i={5} icon="phone" label="Comprado neste mês" value={k.volumeMonth} money note={vp === null ? `${k.pendingContracts} contratos pendentes` : `${vp >= 0 ? '+' : ''}${vp}% sobre o mês passado`} />
        </div>

        {noGl && <Alert tone="warn" icon="alert" title="Este navegador não conseguiu abrir o 3D">Os mesmos dados estão nas tabelas abaixo.</Alert>}
        <div className="p3-stage" hidden={table} >
          <div className="p3-canvas" ref={stage} role="img" aria-label={`${caption.t}: ${caption.v} ${caption.s}`} />
          <div className="p3-cap" key={`${scene}${metric}`}><span>{caption.t}</span><b>{caption.v}</b><small>{caption.s}</small></div>
          {scene !== 'barras' && <ul className="p3-legend">{d.situations.map((s) => <li key={s.id}><i style={{ background: SIT[s.id].color }} />{SIT[s.id].label} <b>{s.count}</b></li>)}</ul>}
          {hover && <div className="p3-tip" style={{ left: hover.x, top: hover.y }}><b>{hover.title}</b>{hover.text}</div>}
          <div className="p3-nav" role="tablist" aria-label="Cenas">
            <button role="tab" aria-selected={scene === 'barras'} onClick={() => manual('barras')}>Evolução</button>
            <button role="tab" aria-selected={scene === 'anel'} onClick={() => manual('anel')}>Assinantes</button>
            <button role="tab" aria-selected={scene === 'lojas'} onClick={() => manual('lojas')}>Lojas</button>
            {tour !== null && <button className="stop" onClick={stopShow}>Encerrar show</button>}
          </div>
          {scene === 'barras' && (
            <div className="p3-metrics" role="radiogroup" aria-label="Medida">
              {(Object.keys(METRICS) as Metric[]).map((m) => <button key={m} role="radio" aria-checked={metric === m} onClick={() => manual('barras', m)}>{METRICS[m].label}</button>)}
            </div>
          )}
          {tour !== null && <span className="p3-prog" key={tour} style={{ animationDuration: `${STEP_MS}ms` }} />}
        </div>
        {!table && scene === 'barras' && <p className="hint p3-hint">{METRICS[metric].hint} Arraste para girar.</p>}
        {!table && scene === 'lojas' && <p className="hint p3-hint">Clique numa esfera para abrir a loja. Arraste para girar.</p>}
      </div>

      {table && (
        <Card title="Evolução por mês">
          <DataTable rows={d.months.map((m, i) => ({ id: m, i }))} columns={[
            { key: 'm', label: 'Mês', render: (r) => <b>{new Date(`${r.id}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</b> },
            ...(Object.keys(METRICS) as Metric[]).map((m) => ({ key: m, label: METRICS[m].label, num: true, render: (r: { id: string; i: number }) => fmt(m, d.series[m][r.i] ?? 0) })),
          ]} />
        </Card>
      )}
      {table && <Card title="Assinantes por situação"><DataTable rows={d.situations} columns={[{ key: 's', label: 'Situação', render: (s) => <span className="p3-dot"><i style={{ background: SIT[s.id].color }} />{SIT[s.id].label}</span> }, { key: 'n', label: 'Lojas', num: true, render: (s) => num(s.count) }]} /></Card>}

      <div className="p3-cols">
        <Card title="Lojas por valor comprado" action={<Link className="link" to="/plataforma/lojas">Gerenciar</Link>}>
          <DataTable rows={d.stores.slice(0, table ? 150 : 8)} onRowClick={(s) => setStore(s.id)} empty="Nenhuma loja ainda." columns={[
            { key: 'n', label: 'Loja', render: (s) => <><b>{s.name}</b><span className="t2">{s.city}</span></> },
            { key: 's', label: 'Situação', render: (s) => <span className="p3-dot"><i style={{ background: SIT[s.situation].color }} />{SIT[s.situation].label}</span> },
            { key: 'p', label: 'Compras', num: true, render: (s) => num(s.purchases) },
            { key: 'v', label: 'Valor', num: true, render: (s) => brl(s.volume) },
          ]} />
        </Card>
        <Card title="Acontecendo agora">
          {d.feed.length === 0 ? <p className="hint">Nada ainda.</p> : <ul className="p3-feed">{d.feed.map((f, i) => <li key={f.id} style={{ animationDelay: `${i * 60}ms` }}><b>{f.label}</b><span>{f.store}</span><time dateTime={f.at}>{fDateTime(f.at)}</time></li>)}</ul>}
          {k.canceled30 > 0 && <p className="hint">{k.canceled30} {k.canceled30 === 1 ? 'assinatura cancelada' : 'assinaturas canceladas'} nos últimos 30 dias.</p>}
        </Card>
      </div>

      {picked && (
        <Modal title={picked.name} onClose={() => setStore(null)} footer={<Link className="btn primary" to="/plataforma/lojas">Abrir em Lojas</Link>}>
          <dl className="p3-dl">
            <dt>Situação</dt><dd><span className="p3-dot"><i style={{ background: SIT[picked.situation].color }} />{SIT[picked.situation].label}</span></dd>
            <dt>Cidade</dt><dd>{picked.city}</dd>
            <dt>Mensalidade</dt><dd>{picked.situation === 'pagante' ? brl(picked.price) : `${brl(picked.price)} (não cobrada)`}</dd>
            <dt>Compras</dt><dd>{num(picked.purchases)} · {brl(picked.volume)}</dd>
            <dt>Usuários ativos</dt><dd>{num(picked.users)}</dd>
            <dt>Cliente desde</dt><dd>{fDateTime(picked.createdAt)}</dd>
            {picked.situation === 'teste' && picked.trialEndsAt && <><dt>Teste até</dt><dd>{fDateTime(picked.trialEndsAt)}</dd></>}
          </dl>
        </Modal>
      )}
    </div>
  );
}
