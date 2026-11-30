export const cpfDigits = (s: string) => s.replace(/\D/g, '');

export function isValidCpf(raw: string): boolean {
  const c = cpfDigits(raw);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (len: number) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(c[i]) * (len + 1 - i);
    return ((s * 10) % 11) % 10;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

export const formatCpf = (raw: string) =>
  cpfDigits(raw).replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');

/** Exibição mascarada: ***.***.789-01 */
export const cpfHint = (raw: string) => {
  const c = cpfDigits(raw);
  return `${c.slice(6, 9)}-${c.slice(9, 11)}`;
};
export const maskCpf = (hint: string) => `***.***.${hint}`;
