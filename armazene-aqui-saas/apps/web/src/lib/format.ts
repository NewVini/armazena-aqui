export const brl = (n: number) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const brlK = (n: number) => (n >= 1000 ? `R$ ${(n / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : brl(n));
export const fDate = (d: string | Date) => new Date(d).toLocaleDateString('pt-BR');
export const fDateTime = (d: string | Date) =>
  new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const storage = (gb: number) => (gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`);
export const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits).replace('.', ',')}%`;
export const initials = (n: string) =>
  n.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
export const monthLabel = (ym: string) =>
  new Date(`${ym}-15T12:00:00`).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');

export const digits = (s: string) => s.replace(/\D/g, '');
export const maskCpf = (v: string) =>
  digits(v).slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
export const maskPhone = (v: string) => {
  const d = digits(v).slice(0, 11);
  if (d.length < 3) return d;
  if (d.length < 8) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
};
export const maskCep = (v: string) => digits(v).slice(0, 8).replace(/(\d{5})(\d)/, '$1-$2');
export const maskCnpj = (v: string) =>
  digits(v).slice(0, 14).replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');

export function isValidCpf(raw: string) {
  const c = digits(raw);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (len: number) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(c[i]) * (len + 1 - i);
    return ((s * 10) % 11) % 10;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

export const PURCHASE_STATUS: Record<string, { label: string; tone: Tone }> = {
  AWAITING_SIGNATURE: { label: 'Aguardando assinatura', tone: 'warn' },
  IN_STOCK: { label: 'Em estoque', tone: 'brand' },
  IN_REVIEW: { label: 'Em revisão', tone: 'warn' },
  SOLD: { label: 'Vendido', tone: 'ok' },
  CANCELED: { label: 'Cancelado', tone: 'neutral' },
};
export const CONTRACT_STATUS: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: 'Aguardando assinatura', tone: 'warn' },
  SIGNED: { label: 'Assinado', tone: 'ok' },
  CANCELED: { label: 'Cancelado', tone: 'neutral' },
};
export const IMEI_STATUS: Record<string, { label: string; tone: Tone }> = {
  REGULAR: { label: 'Regular', tone: 'ok' },
  BLOCKED: { label: 'Bloqueado', tone: 'bad' },
  INVALID: { label: 'Inválido', tone: 'warn' },
  UNAVAILABLE: { label: 'Indisponível', tone: 'warn' },
};
export const ROLE_LABEL: Record<string, string> = { PLATFORM_ADMIN: 'Administrador da plataforma', OWNER: 'Proprietário', MANAGER: 'Gerente', ATTENDANT: 'Atendente' };
export const CONDITION_LABEL: Record<string, string> = { A: 'Excelente', B: 'Bom', C: 'Marcas de uso', D: 'Com defeito' };
export const PAYMENT_LABEL: Record<string, string> = { PIX: 'Pix', TRANSFER: 'Transferência', CASH: 'Dinheiro' };
export type Tone = 'ok' | 'bad' | 'warn' | 'brand' | 'neutral';

/** Escolhe texto branco ou escuro sobre a cor da marca (contraste). */
export function onColor(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const L = (c: number) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * L((n >> 16) & 255) + 0.7152 * L((n >> 8) & 255) + 0.0722 * L(n & 255);
  return l > 0.5 ? '#14161b' : '#ffffff';
}

/** CNPJ com dígitos verificadores válidos. */
export function isValidCnpj(raw: string) {
  const d = digits(raw);
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((a, x, i) => a + x * Number(d[i]), 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}
