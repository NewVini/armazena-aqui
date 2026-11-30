import { createContext, forwardRef, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';
import type { Tone } from '../lib/format';

/* ---------- Botão ---------- */
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'dark' | 'danger' | 'ghost' | 'default'; size?: 'sm'; wide?: boolean; icon?: IconName; loading?: boolean };
export function Button({ variant = 'default', size, wide, icon, loading, children, className = '', disabled, ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'default' && variant, size, wide && 'wide', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {icon && <Icon name={icon} />}
      {loading ? 'Aguarde…' : children}
    </button>
  );
}

/* ---------- Campos ---------- */
export function Field({ label, hint, error, children, span, htmlFor }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; span?: boolean; htmlFor?: string }) {
  return (
    <div className={`field${span ? ' span' : ''}`}>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <div className="err" role="alert">{error}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}

export function TextField({ label, hint, error, span, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string; span?: boolean }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} error={error} span={span} htmlFor={id}>
      <input id={id} className="input" aria-invalid={!!error || undefined} {...rest} />
    </Field>
  );
}

export function SelectField({ label, hint, span, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hint?: ReactNode; span?: boolean }) {
  const id = useId();
  return (
    <Field label={label} hint={hint} span={span} htmlFor={id}>
      <select id={id} className="select" {...rest}>{children}</select>
    </Field>
  );
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function TextArea(props, ref) {
  return <textarea ref={ref} className="textarea" {...props} />;
});

/* ---------- Exibição ---------- */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge ${tone === 'neutral' ? '' : tone}`}>{children}</span>;
}

export function Card({ title, action, children, className = '' }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && <div className="card-h"><h3 style={{ fontSize: 16 }}>{title}</h3>{action}</div>}
      {children}
    </section>
  );
}

export function Kpi({ icon, label, value, delta }: { icon?: IconName; label: string; value: ReactNode; delta?: ReactNode }) {
  return (
    <div className="card kpi">
      <div className="lab">{icon && <span className="ico"><Icon name={icon} /></span>}{label}</div>
      <div className="val">{value}</div>
      {delta}
    </div>
  );
}

export function Delta({ cur, prev, suffix = 'vs. mês anterior' }: { cur: number; prev: number; suffix?: string }) {
  if (!prev) return <div className="delta">sem base no mês anterior</div>;
  const d = ((cur - prev) / prev) * 100;
  return <div className={`delta ${d >= 0 ? 'up' : 'down'}`}>{d >= 0 ? '+' : ''}{d.toFixed(0)}% {suffix}</div>;
}

export function PageHead({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · ${prev.split(' · ').pop()}`;
    return () => {
      document.title = prev;
    };
  }, [title]);
  return (
    <div className="ph">
      <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export const Spinner = () => <div className="spin" role="status" aria-label="Carregando" />;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export function Alert({ tone, icon, title, children }: { tone: 'ok' | 'bad' | 'warn'; icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className={`alert ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon name={icon} />
      <div><b>{title}</b>{children && <p>{children}</p>}</div>
    </div>
  );
}

/* ---------- Tabela (vira cartões no celular) ---------- */
export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  num?: boolean;
  sortKey?: string;
}
export function DataTable<T extends { id: string }>({ rows, columns, onRowClick, sort, onSort, empty = 'Nenhum registro encontrado.' }: {
  rows: T[];
  columns: Column<T>[];
  onRowClick?: (row: T) => void;
  sort?: { key: string; dir: 'asc' | 'desc' };
  onSort?: (key: string) => void;
  empty?: string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="tw">
      <table className="stack">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? 'num' : undefined} aria-sort={sort?.key === c.sortKey ? (sort?.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                {c.sortKey && onSort ? <button onClick={() => onSort(c.sortKey!)}>{c.label}{sort?.key === c.sortKey ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button> : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.id}
              className={onRowClick ? 'click' : undefined}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              onKeyDown={onRowClick ? (e) => e.key === 'Enter' && onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} data-l={c.label} className={c.num ? 'num' : undefined}>{c.render(r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage, extra }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; extra?: ReactNode }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pg">
      <span>{total} registro(s){extra}</span>
      <div className="row">
        <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Anterior</Button>
        <span>{page} de {pages}</span>
        <Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Próxima</Button>
      </div>
    </div>
  );
}

/* ---------- Modal acessível ---------- */
export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      prevFocus?.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="ov" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="modal-h"><h2>{title}</h2><button className="x" onClick={onClose} aria-label="Fechar"><Icon name="x" /></button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Confirm({ title = 'Confirmar', message, confirmLabel, onConfirm, onClose, danger }: { title?: string; message: string; confirmLabel: string; onConfirm: () => Promise<unknown> | void; onClose: () => void; danger?: boolean }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Voltar</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={async () => { setBusy(true); try { await onConfirm(); onClose(); } finally { setBusy(false); } }}>{confirmLabel}</Button>
        </>
      }
    >
      <p style={{ margin: 0 }}>{message}</p>
    </Modal>
  );
}

/* ---------- Toast ---------- */
type ToastItem = { id: number; msg: string; bad?: boolean };
const ToastCtx = createContext<(msg: string, bad?: boolean) => void>(() => undefined);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((msg: string, bad?: boolean) => {
    const id = Date.now() + Math.random();
    setItems((l) => [...l, { id, msg, bad }]);
    setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`}>{t.msg}</div>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export async function copyText(text: string, toast: (m: string, bad?: boolean) => void, ok = 'Copiado') {
  try {
    await navigator.clipboard.writeText(text);
    toast(ok);
  } catch {
    toast('Não foi possível copiar automaticamente', true);
  }
}

/* ---------- Interruptor (liga/desliga) ---------- */
export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="tgl">
      <div className="tgl-t"><label htmlFor={id}>{label}</label>{hint && <div className="hint">{hint}</div>}</div>
      <button id={id} type="button" role="switch" aria-checked={checked} className="tg" onClick={() => onChange(!checked)}><span /></button>
    </div>
  );
}
