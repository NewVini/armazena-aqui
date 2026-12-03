/** Modelos de contrato: dados de exemplo, pré-visualização e preenchimento de lacunas. */
export const TEMPLATE_SAMPLE: Record<string, string> = {
  numero_contrato: 'AQ-2026-00123', data: '28 de novembro de 2026', loja_razao: 'Sua Loja Ltda.', loja_documento: 'CNPJ sob o nº 00.000.000/0001-00', loja_cnpj: '00.000.000/0001-00', loja_endereco: 'Av. Exemplo, 100', loja_cidade: 'Fortaleza/CE',
  vendedor_nome: 'Maria da Silva', vendedor_cpf: '529.982.247-25', vendedor_rg: '2009123456', vendedor_endereco: 'Rua Exemplo, 50, Fortaleza/CE', vendedor_telefone: '(85) 98765-4321', vendedor_email: 'maria@email.com',
  aparelho_marca: 'Apple', aparelho_modelo: 'iPhone 14 Pro', conta_vinculada: 'sua conta Apple (Apple ID)', aparelho_capacidade: '256 GB', aparelho_cor: 'Roxo-profundo', aparelho_imei: '352714000123458', aparelho_bateria: '89%', aparelho_condicao: 'Bom',
  aparelho_acessorios: 'cabo', valor: 'R$ 3.400,00', forma_pagamento: 'Pix', status_imei: 'sem restrição', protocolo_consulta: 'ANT-2026-0001234',
};
const VAR = /\{\{\s*([a-z_]+)\s*\}\}/g;
export const sampleText = (body: string) => body.replace(VAR, (_m, k: string) => TEMPLATE_SAMPLE[k] ?? `{{${k}?}}`);

const ESSENTIAL = ['vendedor_nome', 'vendedor_cpf', 'aparelho_modelo', 'aparelho_imei', 'valor'];
export const missingEssentials = (body: string) => {
  const found = new Set([...body.matchAll(VAR)].map((m) => m[1]));
  return ESSENTIAL.filter((v) => !found.has(v));
};
export const unknownVars = (body: string, known: Record<string, string>) => [...new Set([...body.matchAll(VAR)].map((m) => m[1]!))].filter((v) => !(v in known));

/** Rótulo da lacuna → variável. Com dois nomes: [se for do vendedor, se for da loja]. */
const LABELS: Array<[string, string | [string, string | null]]> = [
  ['r\\$', 'valor'], ['imei(?: ?[12])?', 'aparelho_imei'], ['forma de pagamento', 'forma_pagamento'], ['modelo', 'aparelho_modelo'], ['marca', 'aparelho_marca'], ['cor', 'aparelho_cor'],
  ['capacidade|armazenamento|mem[óo]ria', 'aparelho_capacidade'], ['sa[úu]de da bateria|bateria', 'aparelho_bateria'], ['acess[óo]rios', 'aparelho_acessorios'], ['estado de conserva[çc][ãa]o|condi[çc][ãa]o', 'aparelho_condicao'],
  ['valor(?: total| de)?|pre[çc]o(?: de)?|quantia de|import[âa]ncia de', 'valor'],
  ['cpf\\/cnpj|cnpj\\/cpf|cnpj', ['vendedor_cpf', 'loja_cnpj']], ['cpf', ['vendedor_cpf', 'loja_cnpj']], ['rg|identidade|c\\.i\\.', ['vendedor_rg', null]],
  ['telefone|whatsapp|celular|fone', ['vendedor_telefone', null]], ['e-?mail', ['vendedor_email', null]],
  ['endere[çc]o|residente(?: e domiciliad[oa](?:\\(a\\))?)? (?:em|na|no|[àa])|com sede (?:em|na|no|[àa])', ['vendedor_endereco', 'loja_endereco']],
  ['nome(?: completo)?|raz[ãa]o social|vendedor(?:\\(a\\)|a)?|comprador(?:\\(a\\)|a)?', ['vendedor_nome', 'loja_razao']],
];
const GAP = '(?:_{3,}|\\.{6,}|…{2,})(?:[ \\t]*(?:_{3,}|\\.{6,}))*';
const BLANK = new RegExp(`(^|[^\\p{L}])(${LABELS.map(([l]) => l).join('|')})(\\s{0,3}(?:(?:sob o |de )?n[ºo°.]{1,2}\\s{0,2})?[:\\-–]?\\s{0,3})(R\\$\\s{0,2})?${GAP}`, 'giu');
const KEYS = LABELS.map(([l, v]) => [new RegExp(`^(?:${l})$`, 'iu'), v] as const);

/** Troca "CPF: ______" por "CPF: {{vendedor_cpf}}". Quem é o dono do dado vem da última parte citada no texto. */
export function fillBlanks(body: string): { text: string; count: number } {
  let count = 0;
  const text = body.replace(BLANK, (all: string, pre: string, label: string, mid: string, _cur: string | undefined, at: number) => {
    const before = `${body.slice(0, at)}${pre}${label}`.toLowerCase();
    // Linha de assinatura ou rubrica fica em branco.
    if (/(?:assinatura|rubrica|assinado por)[^\n]{0,24}$/.test(before)) return all;
    const buyer = before.lastIndexOf('comprador') > before.lastIndexOf('vendedor');
    const v = KEYS.find(([re]) => re.test(label))?.[1];
    const key = Array.isArray(v) ? v[buyer ? 1 : 0] : v;
    if (!key) return all;
    count++;
    // O valor já sai com "R$" na frente.
    return /^r\$$/i.test(label) ? `${pre}{{${key}}}` : `${pre}${label}${mid}{{${key}}}`;
  });
  // Formulário sem traços ("CPF RG Nacionalidade"): a linha inteira é feita de nomes de campo.
  const out = text.split('\n').map((line, i, all) => {
    const found = [...line.matchAll(FORM)];
    // Uma palavra só pode ser título ("VALOR"): precisa de dois campos ou de dois-pontos.
    if (!found.length || (found.length < 2 && !/:\s*$/.test(line)) || line.length > 80 || line.replace(FORM, '').trim() !== '') return line;
    const buyer = all.slice(0, i).join('\n').toLowerCase();
    const isBuyer = buyer.lastIndexOf('comprador') > buyer.lastIndexOf('vendedor');
    const cells = found.map((m) => {
      const v = FORM_KEYS.find(([re]) => re.test(m[0].trim()))?.[1];
      const key = Array.isArray(v) ? v[isBuyer ? 1 : 0] : v;
      return { label: m[0].trim().replace(/[:\s]+$/, ''), key };
    });
    if (!cells.some((c) => c.key)) return line;
    count += cells.filter((c) => c.key).length;
    return cells.map((c) => `${c.label}: ${c.key ? `{{${c.key}}}` : '________'}`).join('   ');
  });
  return { text: out.join('\n'), count };
}

/** Campos de formulário; os sem variável viram lacuna para preencher à mão. */
const FORM_LABELS: Array<[string, string | [string, string | null] | null]> = [
  ['nome completo|nome|raz[ãa]o social', ['vendedor_nome', 'loja_razao']], ['cpf', ['vendedor_cpf', 'loja_cnpj']], ['cnpj', ['vendedor_cpf', 'loja_cnpj']], ['rg', ['vendedor_rg', null]], ['e-?mail', ['vendedor_email', null]],
  ['celular|telefone|whatsapp', ['vendedor_telefone', null]], ['endere[çc]o', ['vendedor_endereco', 'loja_endereco']], ['marca', 'aparelho_marca'], ['modelo', 'aparelho_modelo'], ['cor', 'aparelho_cor'],
  ['imei(?: ?n[ºo°.]{1,2})?(?: ?1)?', 'aparelho_imei'], ['armazenamento|capacidade', 'aparelho_capacidade'], ['forma de pagamento', 'forma_pagamento'], ['valor', 'valor'],
  ['estado civil|profiss[ãa]o|nacionalidade|n[úu]mero|complemento|bairro|cep|cidade|uf|mem[óo]ria ram|data de nascimento', null],
];
const FORM = new RegExp(`(?<![\\p{L}])(?:${FORM_LABELS.map(([l]) => l).join('|')})(?![\\p{L}])\\s*:?`, 'giu');
const FORM_KEYS = FORM_LABELS.map(([l, v]) => [new RegExp(`^(?:${l})\\s*:?$`, 'iu'), v] as const);
