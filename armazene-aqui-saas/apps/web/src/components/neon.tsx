/** Gráficos 3D/neon do painel da plataforma, em SVG puro (sem biblioteca). A cor vem do tema (--brand). */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const num = (n: number) => n.toLocaleString('pt-BR');

/** Número que conta até o valor (com "reduzir movimento", aparece pronto). */
export function Count({ value, format = (n) => num(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const [v, setV] = useState(reducedMotion() ? value : 0);
  const cur = useRef(v);
  useEffect(() => {
    if (reducedMotion()) return setV(value);
    const from = cur.current;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 1000);
      cur.current = k === 1 ? value : from + (value - from) * (1 - Math.pow(1 - k, 4));
      setV(cur.current);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(v)}</>;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Variação contra o período anterior: seta + texto (nunca só a cor). */
export function Delta({ value, upIsGood = true }: { value: number | null; upIsGood?: boolean }) {
  if (value === null) return <span className="nx-delta none">sem base anterior</span>;
  const r = Math.round(value * 10) / 10;
  if (r === 0) return <span className="nx-delta none">igual ao anterior</span>;
  return <span className={`nx-delta ${r > 0 === upIsGood ? 'up' : 'down'}`}>{r > 0 ? '▲' : '▼'} {Math.abs(r).toLocaleString('pt-BR')}%</span>;
}

/** Barra segmentada de progresso, sempre entre 0 e 100%. */
export function Seg({ value, label }: { value: number; label: string }) {
  const p = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return <span className="nx-seg" role="img" aria-label={`${label}: ${Math.round(p * 100)}%`}><i style={{ width: `${p * 100}%` }} /></span>;
}

/** Mostrador com anel neon e marcas de relógio. */
export function Gauge({ value, label }: { value: number; label: string }) {
  const id = useId().replace(/:/g, '');
  const p = Math.max(0, Math.min(1, value));
  const r = 78;
  const c = 2 * Math.PI * r;
  const a = -Math.PI / 2 + p * Math.PI * 2;
  return (
    <svg className="nx-gauge" viewBox="-120 -120 240 240" role="img" aria-label={`${label}: ${Math.round(p * 100)}%`}>
      <defs><radialGradient id={id}><stop offset="0" stopColor="var(--nx)" stopOpacity=".26" /><stop offset="1" stopColor="var(--nx)" stopOpacity="0" /></radialGradient></defs>
      <circle r="66" fill={`url(#${id})`} />
      {Array.from({ length: 60 }, (_, i) => <line key={i} x1="0" x2="0" y1={i % 5 ? -100 : -96} y2="-106" transform={`rotate(${i * 6})`} className={i / 60 <= p && p > 0 ? 'tk on' : 'tk'} />)}
      <circle r={r} className="track" />
      <circle r={r} className="arc" strokeDasharray={`${c * p} ${c}`} transform="rotate(-90)" style={{ ['--c' as string]: c * p }} />
      <circle r="62" className="dash" />
      <circle r="54" className="dash rev" />
      <circle cx={Math.cos(a) * r} cy={Math.sin(a) * r} r="5.5" className="dot" />
      <text y="4" className="v"><Count value={p * 100} format={(n) => `${Math.round(n)}%`} /></text>
      <text y="26" className="l">{label}</text>
    </svg>
  );
}

/** Fita 3D com o andamento do período (sem eixo: o valor está no número ao lado). */
export function Ribbon({ data: raw }: { data: number[] }) {
  // Um valor só vira linha reta (não existe subida nem queda para mostrar).
  const data = raw.length === 1 ? [raw[0]!, raw[0]!] : raw;
  const id = useId().replace(/:/g, '');
  const max = Math.max(...data, 0);
  const n = Math.max(2, data.length);
  const W = 400;
  const pt = (i: number) => [8 + (i / (n - 1)) * (W - 34), max > 0 ? 62 - ((data[i] ?? 0) / max) * 46 : 62] as const;
  const front = Array.from({ length: n }, (_, i) => pt(i));
  const back = front.map(([x, y]) => [x + 14, y - 9] as const);
  const s = (p: ReadonlyArray<readonly [number, number]>) => p.map(([x, y]) => `${x},${y}`).join(' ');
  const last = front[front.length - 1]!;
  return (
    <svg className="nx-ribbon" viewBox={`0 0 ${W} 72`} preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--nx)" stopOpacity=".28" /><stop offset="1" stopColor="var(--nx)" stopOpacity="0" /></linearGradient></defs>
      <polygon points={`${s(front)} ${last[0]},72 8,72`} fill={`url(#${id})`} />
      <polygon points={`${s(front)} ${s([...back].reverse())}`} className="side" />
      <polyline points={s(back)} className="bk" />
      <polyline points={s(front)} className="ln" pathLength={1} />
      <circle cx={last[0]} cy={last[1]} r="3.6" className="dot" />
    </svg>
  );
}

const niceMax = (m: number) => {
  // Quatro faixas de passo inteiro: todo rótulo do eixo é um número redondo.
  const q = Math.max(1, m / 4);
  const p = Math.pow(10, Math.floor(Math.log10(q)));
  return 4 * Math.ceil([1, 2, 3, 4, 5, 6, 8, 10].map((x) => x * p).find((x) => x >= q) ?? q);
};

/** Barras 3D com linha por cima: as duas séries usam a mesma escala (contagem). */
export function Bars3D({ labels, titles, bars, line, barName, lineName, height = 270 }: { labels: string[]; titles: string[]; bars: number[]; line?: number[]; barName: string; lineName?: string; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const id = useId().replace(/:/g, '');
  const [tip, setTip] = useState<number | null>(null);
  const L = 34;
  const B = 26;
  const T = 18;
  const D = 9;
  const n = Math.max(1, bars.length);
  const iw = Math.max(10, w - L - 14);
  const ih = height - T - B;
  const max = niceMax(Math.max(...bars, ...(line ?? []), 0));
  const x = (i: number) => L + ((i + 0.5) / n) * iw;
  const y = (v: number) => T + ih - (v / max) * ih;
  const bw = Math.min(46, Math.max(4, (iw / n) * 0.52));
  const dep = Math.min(D, bw * 0.45);
  const every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(iw / 58))));
  const pts = (line ?? []).map((v, i) => [x(i), y(v)] as const);
  return (
    <div className="nx-chart" ref={ref} style={{ height }} onPointerLeave={() => setTip(null)}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={`${barName}${lineName ? ` e ${lineName}` : ''}: ${bars.reduce((a, b) => a + b, 0)}${line ? ` e ${line.reduce((a, b) => a + b, 0)}` : ''} no período`}>
          <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="var(--nx)" /><stop offset="1" stopColor="var(--nx)" stopOpacity=".55" /></linearGradient></defs>
          {[0, 0.25, 0.5, 0.75, 1].map((k) => <g key={k}><line x1={L} x2={w - 14} y1={y(max * k)} y2={y(max * k)} className="grid" /><text x={L - 8} y={y(max * k) + 4} className="ax" textAnchor="end">{Number.isInteger(max * k) ? num(max * k) : ''}</text></g>)}
          <polygon points={`${L},${y(0)} ${w - 14},${y(0)} ${w - 14 + D},${y(0) - D * 0.6} ${L + D},${y(0) - D * 0.6}`} className="floor" />
          {bars.map((v, i) => {
            const X = x(i) - bw / 2;
            const Y = y(v);
            const base = y(0);
            return (
              <g key={i} className={`bar${tip === i ? ' hot' : ''}${v === 0 ? ' zero' : ''}`}>
                <g className="grow" style={{ transformOrigin: `0 ${base}px`, animationDelay: `${Math.min(i * 45, 900)}ms` }}>
                  <polygon points={`${X + bw},${Y} ${X + bw + dep},${Y - dep * 0.6} ${X + bw + dep},${base - dep * 0.6} ${X + bw},${base}`} className="sd" />
                  <rect x={X} y={Y} width={bw} height={Math.max(0, base - Y)} fill={`url(#${id})`} />
                  <polygon points={`${X},${Y} ${X + dep},${Y - dep * 0.6} ${X + bw + dep},${Y - dep * 0.6} ${X + bw},${Y}`} className="tp" />
                </g>
              </g>
            );
          })}
          {pts.length > 1 && <><polygon points={`${pts.map((p) => p.join(',')).join(' ')} ${[...pts].reverse().map(([a, b]) => `${a + 8},${b - 5}`).join(' ')}`} className="lshade" /><polyline points={pts.map((p) => p.join(',')).join(' ')} className="line" pathLength={1} />{pts.map(([a, b], i) => <circle key={i} cx={a} cy={b} r={tip === i ? 5 : n > 14 ? 2.4 : 3.6} className="pt" />)}</>}
          {labels.map((l, i) => (n - 1 - i) % every === 0 && <text key={i} x={x(i)} y={height - 7} className="ax" textAnchor="middle">{l}</text>)}
          {bars.map((_, i) => <rect key={i} x={L + (i / n) * iw} y={0} width={iw / n} height={height} fill="transparent" onPointerEnter={() => setTip(i)} onPointerDown={() => setTip(i)} />)}
        </svg>
      )}
      {tip !== null && (
        <div className="nx-tip" style={{ left: Math.min(Math.max(x(tip), 80), w - 80), top: Math.max(58, Math.min(y(bars[tip] ?? 0), y(line?.[tip] ?? 0))) }}>
          <b>{titles[tip]}</b>
          <span>{barName}: {num(bars[tip] ?? 0)}</span>
          {line && <span>{lineName}: {num(line[tip] ?? 0)}</span>}
        </div>
      )}
    </div>
  );
}

/** Funil de discos: a área do disco acompanha a quantidade. */
export function Funnel3D({ steps }: { steps: Array<{ label: string; n: number }> }) {
  const id = useId().replace(/:/g, '');
  const max = Math.max(1, ...steps.map((s) => s.n));
  const H = 78;
  return (
    <div className="nx-funnel">
      <svg viewBox={`0 0 210 ${steps.length * H}`} aria-hidden="true">
        <defs><linearGradient id={id} x1="0" x2="1"><stop offset="0" stopColor="var(--nx)" stopOpacity=".5" /><stop offset=".5" stopColor="var(--nx)" stopOpacity=".16" /><stop offset="1" stopColor="var(--nx)" stopOpacity=".5" /></linearGradient></defs>
        <line x1="105" x2="105" y1="26" y2={steps.length * H - 34} className="beam" />
        {steps.map((s, i) => {
          const rx = 20 + 80 * Math.sqrt(s.n / max);
          const ry = rx * 0.22;
          const cy = 28 + i * H;
          return (
            <g key={s.label} className="disc" style={{ animationDelay: `${i * 140}ms` }}>
              <path d={`M${105 - rx} ${cy} v14 a${rx} ${ry} 0 0 0 ${rx * 2} 0 v-14`} fill={`url(#${id})`} className="edge" />
              <ellipse cx="105" cy={cy} rx={rx} ry={ry} className="cap" />
              <ellipse cx="105" cy={cy} rx={Math.max(4, rx - 5)} ry={Math.max(2, ry - 2)} className="dots" />
              <text x="105" y={cy + 5} className="n">{num(s.n)}</text>
            </g>
          );
        })}
      </svg>
      <ol>{steps.map((s, i) => { const prev = steps[i - 1]?.n; return <li key={s.label} className={i === steps.length - 1 ? 'end' : undefined}><b>{s.label}</b><span>{prev === undefined ? 'entrada' : prev ? `${Math.round((s.n / prev) * 100)}% da etapa anterior` : '—'}</span></li>; })}</ol>
    </div>
  );
}

/** Rosca 3D com legenda: cada fatia tem nome, valor e participação escritos. */
export function Donut3D({ data, format = num, empty }: { data: Array<{ label: string; value: number; color: string }>; format?: (n: number) => string; empty: string }) {
  const total = data.reduce((a, d) => a + d.value, 0);
  const items = data.filter((d) => d.value > 0);
  if (!total) return <p className="nx-empty">{empty}</p>;
  const r = 40;
  const c = 2 * Math.PI * r;
  let acc = 0;
  const arcs = items.map((d) => {
    const len = (d.value / total) * c;
    const gap = items.length > 1 ? Math.min(2, len * 0.3) : 0;
    const a = { color: d.color, dash: `${Math.max(0.1, len - gap)} ${c}`, off: -acc };
    acc += len;
    return a;
  });
  return (
    <div className="nx-donut">
      <svg viewBox="-56 -34 112 84" aria-hidden="true">
        {[7, 6, 5, 4, 3, 2, 1, 0].map((l) => (
          <g key={l} transform={`translate(0 ${l * 1.6}) scale(1 .58) rotate(-90)`} className={l ? 'lo' : 'hi'}>
            {arcs.map((a) => <circle key={a.color} r={r} fill="none" stroke={a.color} strokeWidth="17" strokeDasharray={a.dash} strokeDashoffset={a.off} />)}
          </g>
        ))}
      </svg>
      <ul>{items.map((d) => <li key={d.label}><i style={{ background: d.color }} /><span>{d.label}<small>{format(d.value)}</small></span><b>{Math.round((d.value / total) * 100)}%</b></li>)}</ul>
    </div>
  );
}

/** Cartão com brilho que acompanha o mouse e leve inclinação 3D. */
export function Panel({ title, action, children, dark, className = '', spot }: { title?: ReactNode; action?: ReactNode; children: ReactNode; dark?: boolean; className?: string; spot?: boolean }) {
  return (
    <section
      className={`nx-card${dark ? ' dark' : ''}${spot ? ' spot' : ''} ${className}`}
      onPointerMove={(e) => {
        if (e.pointerType === 'touch') return;
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
      }}
    >
      {(title || action) && <header><h3>{title}</h3>{action}</header>}
      {children}
    </section>
  );
}
