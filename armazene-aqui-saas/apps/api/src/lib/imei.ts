/** Regras de IMEI: 15 dígitos e dígito verificador (algoritmo de Luhn). */
export const onlyDigits = (s: string) => s.replace(/\D/g, '');

export function isValidImei(raw: string): boolean {
  const s = onlyDigits(raw);
  if (!/^\d{15}$/.test(s)) return false;
  if (/^(\d)\1{14}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = Number(s[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Type Allocation Code: 8 primeiros dígitos, identificam fabricante e modelo. */
export const tacOf = (imei: string) => onlyDigits(imei).slice(0, 8);

/** Completa 14 dígitos com o verificador correto (usado em testes e no mock). */
export function withCheckDigit(body14: string): string {
  for (let c = 0; c <= 9; c++) if (isValidImei(body14 + c)) return body14 + c;
  throw new Error('Corpo de IMEI inválido');
}
