import PDFDocument from 'pdfkit';
import type { Contract, Purchase, Seller, Tenant } from '@prisma/client';
import { formatCpf } from '../lib/cpf.js';
import { documentPhrase } from '../lib/document.js';
import { CONDITIONS, storageLabel, type Condition } from '../lib/pricing.js';
import { renderTemplate, type TemplateContext } from '../lib/template.js';
import { vault } from '../lib/vault.js';
import { env } from '../config/env.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';

export { PAYMENT_LABEL, paymentsText, linkedAccount, type PaymentKey, type PaymentLine } from '../lib/payments.js';
import { paymentsText, linkedAccount } from '../lib/payments.js';
export const IMEI_LABEL = { REGULAR: 'sem restrição', BLOCKED: 'com restrição', INVALID: 'inválido', UNAVAILABLE: 'não consultado' } as const;

export interface SellerPlain {
  name: string;
  cpf: string;
  rg: string | null;
  phone: string;
  email: string | null;
  address: string;
  city: string;
}

export const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function decryptSeller(s: Seller): SellerPlain {
  return {
    name: s.name,
    cpf: vault.dec(s.tenantId, 'seller.cpf', s.cpfEnc),
    rg: vault.decOpt(s.tenantId, 'seller.rg', s.rgEnc),
    phone: vault.dec(s.tenantId, 'seller.phone', s.phoneEnc),
    email: vault.decOpt(s.tenantId, 'seller.email', s.emailEnc),
    address: vault.dec(s.tenantId, 'seller.address', s.addressEnc),
    city: s.city,
  };
}

type Acc = { box?: boolean; cable?: boolean; invoice?: boolean };
export const accessoriesText = (a: Acc) =>
  [a.box && 'caixa original', a.cable && 'cabo', a.invoice && 'nota fiscal'].filter(Boolean).join(', ') || 'nenhum acessório';

export function buildContext(
  tenant: Pick<Tenant, 'legalName' | 'cnpj' | 'address' | 'city'>,
  p: Pick<Purchase, 'brand' | 'model' | 'storageGb' | 'color' | 'imei' | 'batteryHealth' | 'condition' | 'accessories' | 'price' | 'paymentMethod' | 'payments'>,
  seller: SellerPlain,
  imei: { status: keyof typeof IMEI_LABEL; protocol: string | null },
  number: string,
  date: Date,
): TemplateContext {
  return {
    numero_contrato: number,
    data: date.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Fortaleza' }),
    loja_razao: tenant.legalName,
    loja_cnpj: tenant.cnpj,
    loja_documento: documentPhrase(tenant.cnpj),
    loja_endereco: tenant.address,
    loja_cidade: tenant.city,
    vendedor_nome: seller.name,
    vendedor_cpf: formatCpf(seller.cpf),
    vendedor_rg: seller.rg ?? '',
    vendedor_endereco: [seller.address, seller.city].filter(Boolean).join(', '),
    vendedor_telefone: seller.phone,
    vendedor_email: seller.email ?? '',
    aparelho_marca: p.brand,
    aparelho_modelo: p.model,
    conta_vinculada: linkedAccount(p.brand),
    aparelho_capacidade: storageLabel(p.storageGb),
    aparelho_cor: p.color,
    aparelho_imei: p.imei,
    aparelho_bateria: `${p.batteryHealth}%`,
    aparelho_condicao: CONDITIONS[p.condition as Condition].label,
    aparelho_acessorios: accessoriesText(p.accessories as Acc),
    valor: brl(Number(p.price)),
    forma_pagamento: paymentsText(p),
    status_imei: IMEI_LABEL[imei.status],
    protocolo_consulta: imei.protocol ?? '—',
  };
}

export const renderContract = (body: string, ctx: TemplateContext) => renderTemplate(body, ctx);

export const contractNumber = (seq: number, date = new Date()) => `AQ-${date.getFullYear()}-${String(seq).padStart(5, '0')}`;

/** Gera token de assinatura (devolvido uma única vez) e o hash guardado no banco. */
export function newSignToken() {
  const token = randomToken(32);
  return {
    token,
    hash: sha256Hex(token),
    expiresAt: new Date(Date.now() + env.SIGN_LINK_TTL_HOURS * 3600_000),
    url: `${env.PUBLIC_APP_URL}/assinar/${token}`,
  };
}

export function decryptContractText(c: Pick<Contract, 'tenantId' | 'textEnc'>) {
  return vault.dec(c.tenantId, 'contract.text', c.textEnc);
}

/** PDF do contrato com bloco de evidências da assinatura. */
export function contractPdf(opts: {
  text: string;
  number: string;
  brandName: string;
  contract: Pick<Contract, 'status' | 'signedAt' | 'signerIp' | 'faceScore' | 'textSha256' | 'evidenceSha256'>;
  selfieJpeg?: Buffer | null;
  documents?: Array<{ type: string; side: string; sha256: string; createdAt: Date }>;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Contrato ${opts.number}`, Author: opts.brandName, Creator: opts.brandName, Producer: 'Contrato Salvo' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.font('Helvetica').fontSize(10.5).fillColor('#1b1d22').text(opts.text, { align: 'justify', lineGap: 3 });

    doc.addPage();
    doc.font('Helvetica-Bold').fontSize(13).text('Evidências da assinatura eletrônica');
    doc.moveDown(0.6).font('Helvetica').fontSize(10);
    const c = opts.contract;
    const rows: Array<[string, string]> = [
      ['Contrato', opts.number],
      ['Status', c.status === 'SIGNED' ? 'Assinado' : c.status === 'PENDING' ? 'Aguardando assinatura' : 'Cancelado'],
      ['Assinado em', c.signedAt ? c.signedAt.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' }) : '—'],
      ['IP do signatário', c.signerIp ?? '—'],
      ['Similaridade facial', c.faceScore != null ? `${(c.faceScore * 100).toFixed(1)}%` : '—'],
      ['SHA-256 do texto', c.textSha256],
      ['SHA-256 das evidências', c.evidenceSha256 ?? '—'],
    ];
    for (const [k, v] of rows) doc.font('Helvetica-Bold').text(k + ': ', { continued: true }).font('Helvetica').text(v);
    if (opts.documents?.length) {
      const TYPE: Record<string, string> = { RG: 'RG', CNH: 'CNH', OTHER: 'Outro documento' };
      const SIDE: Record<string, string> = { FRONT: 'frente', BACK: 'verso', FULL: 'arquivo completo' };
      doc.moveDown(0.6).font('Helvetica-Bold').text('Documento de identidade apresentado pelo vendedor');
      for (const d of opts.documents) {
        doc.font('Helvetica').text(`${TYPE[d.type] ?? d.type} (${SIDE[d.side] ?? d.side}), arquivado em ${d.createdAt.toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' })} · SHA-256 ${d.sha256}`);
      }
    }
    if (opts.selfieJpeg) {
      doc.moveDown();
      doc.image(opts.selfieJpeg, { fit: [180, 180] });
    }
    doc.end();
  });
}
