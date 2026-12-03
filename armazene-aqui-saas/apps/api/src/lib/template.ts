/** Modelos de contrato com variáveis {{nome_da_variavel}}. */
export const TEMPLATE_VARIABLES = {
  numero_contrato: 'Nº do contrato',
  data: 'Data por extenso',
  loja_razao: 'Razão social da loja',
  loja_cnpj: 'CPF ou CNPJ da loja (só o número)',
  loja_documento: 'CPF ou CNPJ da loja com o tipo (ex.: CNPJ sob o nº 00.000.000/0001-00)',
  loja_endereco: 'Endereço da loja',
  loja_cidade: 'Cidade/UF da loja (foro)',
  vendedor_nome: 'Nome do vendedor',
  vendedor_cpf: 'CPF do vendedor',
  vendedor_rg: 'RG do vendedor',
  vendedor_endereco: 'Endereço do vendedor',
  vendedor_telefone: 'Telefone do vendedor',
  vendedor_email: 'E-mail do vendedor',
  aparelho_marca: 'Marca (Apple, Samsung…)',
  aparelho_modelo: 'Modelo',
  conta_vinculada: 'Conta a desvincular (Apple ID ou conta Google, conforme a marca)',
  aparelho_capacidade: 'Capacidade',
  aparelho_cor: 'Cor',
  aparelho_imei: 'IMEI',
  aparelho_bateria: 'Saúde da bateria',
  aparelho_condicao: 'Condição',
  aparelho_acessorios: 'Acessórios',
  valor: 'Valor',
  forma_pagamento: 'Forma de pagamento',
  status_imei: 'Resultado da consulta do IMEI',
  protocolo_consulta: 'Protocolo da consulta',
} as const;

export type TemplateVar = keyof typeof TEMPLATE_VARIABLES;
export type TemplateContext = Record<TemplateVar, string>;

const VAR_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;
const BLANK = '________';

export function renderTemplate(body: string, ctx: Partial<TemplateContext>): string {
  return body.replace(VAR_RE, (_m, k: string) => {
    const v = (ctx as Record<string, string | undefined>)[k];
    return v != null && v !== '' ? v : BLANK;
  });
}

export function unknownVariables(body: string): string[] {
  const found = new Set<string>();
  for (const m of body.matchAll(VAR_RE)) if (!(m[1]! in TEMPLATE_VARIABLES)) found.add(m[1]!);
  return [...found];
}

/** Sem isto o contrato não diz quem vende, o que vende e por quanto: exigido para publicar um modelo. */
export const ESSENTIAL_VARIABLES = ['vendedor_nome', 'vendedor_cpf', 'aparelho_modelo', 'aparelho_imei', 'valor'] as const satisfies readonly TemplateVar[];
export function missingEssentials(body: string) {
  const found = new Set([...body.matchAll(VAR_RE)].map((m) => m[1]!));
  return ESSENTIAL_VARIABLES.filter((v) => !found.has(v));
}

export const MAX_TEMPLATE_LENGTH = 30_000;
