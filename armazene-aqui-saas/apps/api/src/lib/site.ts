/** Página pública e cadastro de lojas: textos, cores, planos e chaves liga/desliga, editáveis pelo admin. */
import { z } from 'zod';
import { withSystem } from './db.js';
import { cached, invalidate } from './redis.js';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor no formato #RRGGBB');
export const PLAN_IDS = ['ESSENCIAL', 'PRO', 'REDE'] as const;

const planSchema = z.object({
  id: z.enum(PLAN_IDS),
  name: z.string().trim().min(2).max(30),
  price: z.number().min(0).max(100_000),
  description: z.string().trim().max(120),
  features: z.array(z.string().trim().min(1).max(90)).max(10),
  highlight: z.boolean(),
  enabled: z.boolean().default(true),
});

export const siteSchema = z.object({
  showPricing: z.boolean(),
  signupEnabled: z.boolean(),
  trialDays: z.number().int().min(0).max(60),
  defaultPlan: z.enum(PLAN_IDS),
  colors: z.object({ primary: hex, dark: hex, background: hex }),
  /** Tema do site e do painel: segue o aparelho, sempre claro ou sempre escuro. */
  themeMode: z.enum(['system', 'light', 'dark']).default('system'),
  /** Quem responde pelos dados (aparece nos Termos e na Política de Privacidade). */
  legal: z
    .object({
      company: z.string().trim().max(160),
      document: z.string().trim().max(18),
      address: z.string().trim().max(200),
      email: z.string().trim().max(160),
      dpoName: z.string().trim().max(120),
      dpoEmail: z.string().trim().max(160),
      forumCity: z.string().trim().max(80),
    })
    .default({ company: 'Contrato Salvo', document: '', address: '', email: '', dpoName: '', dpoEmail: '', forumCity: '' }),
  headline: z.string().trim().min(10).max(120),
  subheadline: z.string().trim().min(10).max(300),
  /** WhatsApp de vendas (DDD + número). Vazio esconde o botão. */
  whatsapp: z.string().regex(/^\d{10,13}$/, 'WhatsApp com DDD, só números').or(z.literal('')).default(''),
  /** Depoimentos reais de clientes (com autorização). Vazio esconde a seção. */
  testimonials: z
    .array(z.object({ name: z.string().trim().min(2).max(60), role: z.string().trim().max(80), text: z.string().trim().min(10).max(280) }))
    .max(6)
    .default([]),
  plans: z
    .array(planSchema)
    .length(3)
    .refine((ps) => new Set(ps.map((p) => p.id)).size === 3, 'Cada plano aparece uma vez')
    .refine((ps) => ps.some((p) => p.enabled), 'Deixe pelo menos um plano ativo'),
}).refine((s) => s.plans.find((p) => p.id === s.defaultPlan)?.enabled, { message: 'O plano padrão precisa estar ativo', path: ['defaultPlan'] });
export type Site = z.infer<typeof siteSchema>;

export const DEFAULT_SITE: Site = {
  showPricing: true,
  signupEnabled: true,
  trialDays: 14,
  defaultPlan: 'PRO',
  colors: { primary: '#FF7A00', dark: '#1F2937', background: '#F3F4F7' },
  themeMode: 'system',
  legal: { company: 'Contrato Salvo', document: '', address: '', email: '', dpoName: '', dpoEmail: '', forumCity: '' },
  headline: 'Proteja sua loja em cada celular usado que você compra',
  subheadline:
    'Consulte o IMEI na base nacional, gere o contrato e colete a assinatura do vendedor com selfie em poucos minutos. Cada compra fica documentada para provar a boa-fé da sua loja.',
  whatsapp: '',
  testimonials: [],
  plans: [
    { id: 'ESSENCIAL', name: 'Essencial', price: 149, description: 'Para quem está começando a comprar seminovos.', highlight: false, enabled: true, features: ['Consulta de IMEI com protocolo', 'Contrato em PDF com assinatura por selfie', 'Cadastro de vendedores e aparelhos', 'Relatórios de compras'] },
    { id: 'PRO', name: 'Pro', price: 299, description: 'Para lojas que compram aparelhos todos os dias.', highlight: true, enabled: true, features: ['Tudo do Essencial', 'Sua marca e cores no contrato e na assinatura', 'Modelos de contrato personalizados', 'Exportação e indicadores completos'] },
    { id: 'REDE', name: 'Rede', price: 699, description: 'Para operações com equipe grande.', highlight: false, enabled: true, features: ['Tudo do Pro', 'Equipe com perfis de gerente e atendente', 'Tabela de preços por modelo', 'Trilha de auditoria de todos os acessos'] },
  ],
};

const KEY = 'site';
const CACHE = 'site:v1';

export function getSite(): Promise<Site> {
  return cached(CACHE, 60, async () => {
    const row = await withSystem((tx) => tx.platformSetting.findUnique({ where: { id: KEY } }));
    const parsed = siteSchema.safeParse({ ...DEFAULT_SITE, ...((row?.data as object | null) ?? {}) });
    return parsed.success ? parsed.data : DEFAULT_SITE;
  });
}

export async function saveSite(site: Site) {
  await withSystem((tx) => tx.platformSetting.upsert({ where: { id: KEY }, create: { id: KEY, data: site }, update: { data: site } }));
  await invalidate(CACHE);
}

export const planPrice = (site: Site, id: (typeof PLAN_IDS)[number]) => site.plans.find((p) => p.id === id)?.price ?? 0;

export { isValidCnpj, formatCnpj } from './document.js';
