import { brlK, monthLabel } from '../lib/format';

/** Colunas verticais por mês (HTML: nítido em qualquer largura, acessível como lista). */
export function MonthBars({ data, metric }: { data: Array<{ month: string; count: number; value: number }>; metric: 'count' | 'value' }) {
  const max = Math.max(1, ...data.map((d) => d[metric]));
  return (
    <div className="bars" role="list" aria-label="Série mensal">
      {data.map((d, i) => (
        <div className="bc" role="listitem" key={d.month} aria-label={`${monthLabel(d.month)}: ${metric === 'value' ? brlK(d.value) : d.count}`}>
          <div className="bt">
            <span className="bv">{metric === 'value' ? brlK(d.value) : d.count}</span>
            <div className={`bar${i === data.length - 1 ? ' cur' : ''}`} style={{ height: `${(d[metric] / max) * 82}%` }} />
          </div>
          <span className="bl">{monthLabel(d.month)}</span>
        </div>
      ))}
    </div>
  );
}

export function HBars({ rows, format = (v) => String(v) }: { rows: Array<{ label: string; value: number }>; format?: (v: number) => string }) {
  if (!rows.length) return <p className="empty">Sem dados no período.</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div role="list">
      {rows.map((r) => (
        <div className="hb" role="listitem" key={r.label}>
          <span title={r.label}>{r.label}</span>
          <div className="tr"><div className="fl" style={{ width: `${(r.value / max) * 100}%` }} /></div>
          <span className="num">{format(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function Donut({ parts, center }: { parts: Array<{ label: string; value: number; color: string }>; center: { value: string; label: string } }) {
  const total = Math.max(1, parts.reduce((a, p) => a + p.value, 0));
  let acc = 0;
  const stops = parts.map((p) => {
    const from = (acc / total) * 100;
    acc += p.value;
    return `${p.color} ${from}% ${(acc / total) * 100}%`;
  });
  return (
    <div className="donut">
      <div className="ring" style={{ background: `conic-gradient(${stops.join(',')})` }} aria-hidden="true">
        <div><span><b style={{ fontSize: 22 }}>{center.value}</b><br /><small className="muted">{center.label}</small></span></div>
      </div>
      <div className="leg">{parts.map((p) => <span key={p.label}><i style={{ background: p.color }} />{p.label}: <b>{p.value}</b></span>)}</div>
    </div>
  );
}
