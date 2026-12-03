import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { withTenant } from '../lib/db.js';
import { cpfDigits, cpfHint, isValidCpf, maskCpf } from '../lib/cpf.js';
import { vault } from '../lib/vault.js';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { sha256Hex } from '../lib/crypto.js';
import { MAX_TEMPLATE_LENGTH } from '../lib/template.js';
import { invalidate } from '../lib/redis.js';
import { buildContext, contractNumber, newSignToken, renderContract, PAYMENT_LABEL, paymentsText, type PaymentKey } from '../services/contract.service.js';

const PAYMENT_KEYS = Object.keys(PAYMENT_LABEL) as [PaymentKey, ...PaymentKey[]];
import { CONDITIONS } from '../lib/pricing.js';

const IMEI_CHECK_MAX_AGE_MIN = 60;

const createSchema = z.object({
  imeiCheckId: z.string().uuid(),
  device: z.object({
    brand: z.string().trim().min(2).max(30).default('Apple'),
    model: z.string().trim().min(2, 'Informe o modelo').max(80),
    storageGb: z.number().int().min(1).max(4096),
    color: z.string().trim().max(40).default(''),
    batteryHealth: z.number().int().min(0).max(100),
    condition: z.enum(['A', 'B', 'C', 'D']),
    accessories: z.object({ box: z.boolean(), cable: z.boolean(), invoice: z.boolean() }),
    notes: z.string().max(500).optional(),
  }),
  price: z.number().positive().max(100_000),
  paymentMethod: z.enum(PAYMENT_KEYS).optional(),
  payments: z
    .array(z.object({ method: z.enum(PAYMENT_KEYS), amount: z.number().positive().max(100_000), label: z.string().trim().max(40).optional() }))
    .min(1)
    .max(6)
    .optional(),
  seller: z.object({
    cpf: z.string().max(14),
    name: z.string().trim().min(5).max(120),
    rg: z.string().trim().max(20).optional(),
    phone: z.string().trim().min(10).max(20),
    email: z.string().email().max(160).optional().or(z.literal('')),
    cep: z.string().max(9).optional(),
    address: z.string().trim().min(5).max(200),
    city: z.string().trim().min(2).max(80),
  }),
  templateId: z.string().uuid().optional(),
  /** Modelo publicado pela plataforma (no lugar de um modelo da loja). */
  platformTemplateId: z.string().uuid().optional(),
  customText: z.string().min(50).max(MAX_TEMPLATE_LENGTH).optional(),
  /** Fotos/PDF do RG ou CNH enviados na etapa "Vendedor" (ainda pendentes). */
  documentIds: z.array(z.string().uuid()).max(4).optional(),
  /** Empresa da loja que consta como compradora (vazio = dados principais da loja). */
  entityId: z.string().uuid().optional(),
});

const listQuery = z.object({
  q: z.string().max(80).optional(),
  status: z.enum(['AWAITING_SIGNATURE', 'IN_STOCK', 'IN_REVIEW', 'SOLD', 'CANCELED']).optional(),
  model: z.string().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['createdAt', 'price', 'model', 'batteryHealth']).default('createdAt'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});

function listWhere(tid: string, q: z.infer<typeof listQuery>): Prisma.PurchaseWhereInput {
  const where: Prisma.PurchaseWhereInput = { tenantId: tid };
  if (q.status) where.status = q.status;
  if (q.model) where.model = q.model;
  const term = q.q?.trim();
  if (term) {
    const d = cpfDigits(term);
    const or: Prisma.PurchaseWhereInput[] = [
      { model: { contains: term, mode: 'insensitive' } },
      { seller: { name: { contains: term, mode: 'insensitive' } } },
    ];
    if (d.length >= 4) or.push({ imei: { startsWith: d } });
    if (d.length === 11 && isValidCpf(d)) or.push({ seller: { cpfHash: vault.cpfIndex(tid, d) } });
    const code = Number(term.replace(/^AQ/i, ''));
    if (Number.isInteger(code) && code > 0 && code < 1e9) or.push({ code });
    where.OR = or;
  }
  return where;
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  /** Cria compra + vendedor + contrato numa única transação e devolve o link de assinatura. */
  app.post('/', { schema: { body: createSchema } }, async (req) => {
    const tid = tenantOf(req);
    const b = req.body;
    const cpf = cpfDigits(b.seller.cpf);
    if (!isValidCpf(cpf)) throw badRequest('CPF inválido');
    // Uma ou mais formas de pagamento; a soma precisa bater com o valor da compra.
    const payments = b.payments ?? [{ method: b.paymentMethod ?? 'PIX', amount: b.price }];
    const sum = payments.reduce((a, x) => a + x.amount, 0);
    if (Math.abs(sum - b.price) > 0.009) throw badRequest(`A soma das formas de pagamento (${sum.toFixed(2)}) é diferente do valor da compra (${b.price.toFixed(2)})`);
    if (payments.some((x) => x.method === 'OTHER' && !x.label)) throw badRequest('Descreva a forma de pagamento "Outra"');

    const sign = newSignToken();
    const result = await withTenant(tid, async (tx) => {
      const check = await tx.imeiCheck.findFirst({ where: { id: b.imeiCheckId, tenantId: tid } });
      if (!check) throw badRequest('Consulta de IMEI não encontrada');
      if (check.status !== 'REGULAR') throw unprocessable('IMEI com restrição ou não verificado: compra bloqueada');
      if (Date.now() - check.createdAt.getTime() > IMEI_CHECK_MAX_AGE_MIN * 60_000) throw unprocessable('Consulta de IMEI expirada. Consulte novamente.');

      const dup = await tx.purchase.findFirst({
        where: { tenantId: tid, imei: check.imei, status: { in: ['AWAITING_SIGNATURE', 'IN_STOCK', 'IN_REVIEW'] } },
        select: { code: true },
      });
      if (dup) throw conflict(`Este IMEI já está no estoque (compra AQ${dup.code})`);

      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tid } });
      const entity = b.entityId ? await tx.storeEntity.findFirst({ where: { id: b.entityId, tenantId: tid } }) : null;
      if (b.entityId && !entity) throw badRequest('Empresa compradora não encontrada');
      const buyer = entity ? { legalName: entity.legalName, cnpj: entity.document, address: entity.address, city: entity.city } : tenant;
      const cpfHash = vault.cpfIndex(tid, cpf);
      const sellerData = {
        name: b.seller.name,
        cpfHint: cpfHint(cpf),
        rgEnc: vault.encOpt(tid, 'seller.rg', b.seller.rg),
        phoneEnc: vault.enc(tid, 'seller.phone', b.seller.phone),
        emailEnc: vault.encOpt(tid, 'seller.email', b.seller.email || null),
        addressEnc: vault.enc(tid, 'seller.address', b.seller.address),
        cep: b.seller.cep ?? null,
        city: b.seller.city,
      };
      const seller = await tx.seller.upsert({
        where: { tenantId_cpfHash: { tenantId: tid, cpfHash } },
        create: { tenantId: tid, cpfHash, cpfEnc: vault.enc(tid, 'seller.cpf', cpf), ...sellerData },
        update: sellerData,
      });

      // Documento de identidade: vincula os enviados agora e confere a regra da loja.
      const docIds = [...new Set(b.documentIds ?? [])];
      if (docIds.length) {
        const r = await tx.sellerDocument.updateMany({ where: { id: { in: docIds }, tenantId: tid, sellerId: null }, data: { sellerId: seller.id } });
        if (r.count !== docIds.length) throw badRequest('Documento do vendedor não encontrado. Envie a foto de novo.');
      }
      if (tenant.requireSellerDocument && !(await tx.sellerDocument.count({ where: { tenantId: tid, sellerId: seller.id } }))) {
        throw badRequest('Envie a foto do RG ou da CNH do vendedor para continuar');
      }

      const counter = await tx.tenantCounter.upsert({
        where: { tenantId: tid },
        create: { tenantId: tid, purchaseSeq: 1, contractSeq: 1 },
        update: { purchaseSeq: { increment: 1 }, contractSeq: { increment: 1 } },
      });

      const purchase = await tx.purchase.create({
        data: {
          tenantId: tid,
          code: 1000 + counter.purchaseSeq,
          brand: b.device.brand,
          model: b.device.model,
          storageGb: b.device.storageGb,
          color: b.device.color,
          imei: check.imei,
          batteryHealth: b.device.batteryHealth,
          condition: b.device.condition,
          accessories: b.device.accessories,
          notes: b.device.notes ?? null,
          price: b.price,
          paymentMethod: payments[0]!.method,
          payments: payments.length > 1 || payments[0]!.method === 'OTHER' ? payments : undefined,
          sellerId: seller.id,
          userId: req.user.sub,
          imeiCheckId: check.id,
          entityId: entity?.id ?? null,
        },
      });

      if (docIds.length) await tx.sellerDocument.updateMany({ where: { id: { in: docIds }, tenantId: tid }, data: { purchaseId: purchase.id } });

      const shared = b.platformTemplateId ? await tx.platformTemplate.findFirst({ where: { id: b.platformTemplateId, active: true }, select: { id: true, body: true, version: true } }) : null;
      if (b.platformTemplateId && !shared) throw badRequest('Este modelo não está mais disponível. Escolha outro.');
      const template = shared ?? (b.templateId
        ? await tx.contractTemplate.findFirst({ where: { id: b.templateId, tenantId: tid } })
        : await tx.contractTemplate.findFirst({ where: { tenantId: tid, isDefault: true } }));
      if (!template) throw badRequest('Modelo de contrato não encontrado');

      const number = contractNumber(counter.contractSeq);
      const ctx = buildContext(
        buyer,
        purchase,
        { name: b.seller.name, cpf, rg: b.seller.rg ?? null, phone: b.seller.phone, email: b.seller.email || null, address: b.seller.address, city: b.seller.city },
        { status: check.status, protocol: check.protocol },
        number,
        new Date(),
      );
      const text = b.customText ?? renderContract(template.body, ctx);

      const contract = await tx.contract.create({
        data: {
          tenantId: tid,
          number,
          purchaseId: purchase.id,
          templateId: shared ? null : template.id,
          platformTemplateId: shared?.id ?? null,
          templateVersion: template.version,
          textEnc: vault.enc(tid, 'contract.text', text),
          textSha256: sha256Hex(text),
          signTokenHash: sign.hash,
          signTokenExpiresAt: sign.expiresAt,
          createdById: req.user.sub,
        },
      });

      await audit(tx, {
        tenantId: tid,
        actorType: 'USER',
        actorId: req.user.sub,
        action: 'contract.created',
        entity: 'contract',
        entityId: contract.id,
        ip: req.ip,
        meta: { number, purchaseCode: purchase.code, customText: Boolean(b.customText), by: req.user.name },
      });

      return { purchase: { id: purchase.id, code: purchase.code }, contract: { id: contract.id, number, expiresAt: sign.expiresAt } };
    });
    await invalidate(`report:${tid}:*`);
    return { ...result, signUrl: sign.url };
  });

  app.get('/', { schema: { querystring: listQuery } }, async (req) => {
    const tid = tenantOf(req);
    const q = req.query;
    const where = listWhere(tid, q);
    return withTenant(tid, async (tx) => {
      const [rows, total, agg] = await Promise.all([
        tx.purchase.findMany({
          where,
          orderBy: { [q.sort]: q.dir } as Prisma.PurchaseOrderByWithRelationInput,
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
          select: {
            id: true, code: true, brand: true, model: true, storageGb: true, color: true, imei: true, batteryHealth: true, condition: true,
            price: true, status: true, createdAt: true,
            seller: { select: { name: true, cpfHint: true } },
            contract: { select: { id: true, status: true } },
          },
        }),
        tx.purchase.count({ where }),
        tx.purchase.aggregate({ where, _sum: { price: true } }),
      ]);
      return {
        total,
        totalValue: Number(agg._sum.price ?? 0),
        items: rows.map((p) => ({ ...p, price: Number(p.price), seller: { name: p.seller.name, cpfMasked: maskCpf(p.seller.cpfHint) } })),
      };
    });
  });

  app.get('/:id', { schema: { params: z.object({ id: z.string().uuid() }) } }, async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const p = await tx.purchase.findFirst({
        where: { id: req.params.id, tenantId: tid },
        include: {
          seller: { select: { id: true, name: true, cpfHint: true, city: true } },
          user: { select: { name: true } },
          imeiCheck: { select: { status: true, reason: true, protocol: true, createdAt: true } },
          contract: { select: { id: true, number: true, status: true, signedAt: true } },
        },
      });
      if (!p) throw notFound();
      return {
        ...p,
        price: Number(p.price),
        conditionLabel: CONDITIONS[p.condition].label,
        paymentLabel: paymentsText(p),
        seller: { ...p.seller, cpfMasked: maskCpf(p.seller.cpfHint) },
      };
    });
  });

  app.patch(
    '/:id/status',
    { schema: { params: z.object({ id: z.string().uuid() }), body: z.object({ status: z.enum(['IN_STOCK', 'IN_REVIEW', 'SOLD']) }) } },
    async (req) => {
      const tid = tenantOf(req);
      await withTenant(tid, async (tx) => {
        const p = await tx.purchase.findFirst({ where: { id: req.params.id, tenantId: tid }, select: { status: true } });
        if (!p) throw notFound();
        if (p.status === 'AWAITING_SIGNATURE' || p.status === 'CANCELED') throw conflict('Compra sem contrato assinado não pode mudar de situação');
        await tx.purchase.update({ where: { id: req.params.id }, data: { status: req.body.status } });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'purchase.status_changed', entity: 'purchase', entityId: req.params.id, ip: req.ip, meta: { from: p.status, to: req.body.status } });
      });
      await invalidate(`report:${tid}:*`);
      return { ok: true };
    },
  );

  /** Exportação CSV (gerente). Sem CPF completo; auditada. */
  app.get('/export.csv', { preHandler: requireRole('MANAGER'), schema: { querystring: listQuery.omit({ page: true, pageSize: true }) } }, async (req, reply) => {
    const tid = tenantOf(req);
    const where = listWhere(tid, { ...req.query, page: 1, pageSize: 1 });
    const rows = await withTenant(tid, async (tx) => {
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'purchase.exported', entity: 'purchase', ip: req.ip });
      return tx.purchase.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20_000, include: { seller: { select: { name: true, cpfHint: true } }, user: { select: { name: true } }, imeiCheck: { select: { status: true, protocol: true } } } });
    }, 60_000);
    const esc = (v: unknown) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // evita injeção de fórmula no Excel
      return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['codigo', 'data', 'modelo', 'capacidade_gb', 'cor', 'imei', 'bateria', 'condicao', 'valor', 'pagamento', 'vendedor', 'cpf', 'atendente', 'situacao', 'consulta_imei', 'protocolo'];
    const lines = rows.map((p) =>
      [
        `AQ${p.code}`, p.createdAt.toISOString(), p.model, p.storageGb, p.color, p.imei, p.batteryHealth, CONDITIONS[p.condition].label,
        Number(p.price).toFixed(2).replace('.', ','), paymentsText(p), p.seller.name, maskCpf(p.seller.cpfHint), p.user.name, p.status,
        p.imeiCheck.status, p.imeiCheck.protocol,
      ].map(esc).join(';'),
    );
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="aparelhos.csv"').header('cache-control', 'no-store');
    return '﻿' + [head.join(';'), ...lines].join('\n');
  });
};

export default routes;
