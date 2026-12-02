/** Criação de loja com tudo o que ela precisa para operar no primeiro acesso. Usado pelo admin e pelo cadastro do site. */
import type { Plan, TenantStatus } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import type { Tx } from '../lib/db.js';
import { CATALOG } from '../lib/pricing.js';
import { DEFAULT_TEMPLATE_BODY, DEFAULT_TEMPLATE_NAME } from '../lib/default-template.js';
import { vault } from '../lib/vault.js';

/** WhatsApp do responsável pela loja: dado pessoal, cifrado como os do vendedor (AES-256-GCM). */
const CONTACT = ['platform', 'tenant.contactPhone'] as const;
const CIPHER = /^[A-Za-z0-9]{1,8}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]*$/;
export const encContact = (phone: string) => vault.enc(CONTACT[0], CONTACT[1], phone);
export function decContact(v: string | null): string | null {
  if (!v) return null;
  if (!CIPHER.test(v)) return v; // valor antigo, ainda sem cifra
  try {
    return vault.dec(CONTACT[0], CONTACT[1], v);
  } catch {
    return null;
  }
}
/** Cifra telefones gravados antes desta proteção (roda na subida da API; idempotente). */
export async function encryptLegacyContacts(tx: Tx) {
  const rows = await tx.tenant.findMany({ where: { contactPhone: { not: null } }, select: { id: true, contactPhone: true } });
  let n = 0;
  for (const r of rows) {
    if (r.contactPhone && !CIPHER.test(r.contactPhone)) {
      await tx.tenant.update({ where: { id: r.id }, data: { contactPhone: encContact(r.contactPhone) } });
      n++;
    }
  }
  return n;
}

export interface NewTenant {
  name: string;
  slug: string;
  legalName: string;
  cnpj: string;
  address: string;
  city: string;
  plan: Plan;
  status: TenantStatus;
  trialEndsAt: Date | null;
  contactPhone?: string | null;
  source: 'site' | 'admin';
  owner: { name: string; email: string; passwordHash: string; mustChangePassword: boolean; termsVersion?: string };
}

export function createTenantWithOwner(tx: Tx, t: NewTenant) {
  return tx.tenant.create({
    data: {
      name: t.name, slug: t.slug, legalName: t.legalName, cnpj: t.cnpj, address: t.address, city: t.city, plan: t.plan,
      status: t.status, trialEndsAt: t.trialEndsAt, contactPhone: t.contactPhone ? encContact(t.contactPhone) : null, source: t.source,
      branding: { create: { displayName: t.name } },
      counter: { create: {} },
      templates: { create: { name: DEFAULT_TEMPLATE_NAME, body: DEFAULT_TEMPLATE_BODY, isDefault: true } },
      prices: { create: CATALOG.map((m) => ({ model: m.name, basePrice: m.basePrice })) },
      users: { create: { name: t.owner.name, email: t.owner.email, role: 'OWNER', passwordHash: t.owner.passwordHash, mustChangePassword: t.owner.mustChangePassword, ...(t.owner.termsVersion ? { termsVersion: t.owner.termsVersion, termsAcceptedAt: new Date() } : {}) } },
    },
  });
}

/** "Cell Point Aldeota" → "cell-point-aldeota-3f9a" (sufixo aleatório evita colisão e enumeração). */
export async function uniqueSlug(tx: Tx, name: string) {
  const base = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'loja';
  for (let i = 0; i < 6; i++) {
    const slug = `${base}-${randomBytes(2).toString('hex')}`;
    if (!(await tx.tenant.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  return `${base}-${randomBytes(6).toString('hex')}`;
}
