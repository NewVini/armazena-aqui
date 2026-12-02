import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { withTenant } from '../lib/db.js';
import { cpfDigits, isValidCpf, maskCpf } from '../lib/cpf.js';
import { vault } from '../lib/vault.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { randomUUID } from 'node:crypto';
import { tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { decryptSeller } from '../services/contract.service.js';
import { lookupCep, lookupCpf } from '../lib/lookup.js';
import { sanitizeDocument } from '../lib/image.js';
import { sha256Hex } from '../lib/crypto.js';
import { deleteObject, getObject, keys, putObject } from '../lib/storage.js';
import { rankOf } from '../plugins/auth.js';
import type { Tx } from '../lib/db.js';

const DOC_TYPES = ['RG', 'CNH', 'OTHER'] as const;
const DOC_SIDES = ['FRONT', 'BACK', 'FULL'] as const;
const docList = (tx: Tx, tid: string, sellerId: string) =>
  tx.sellerDocument.findMany({ where: { tenantId: tid, sellerId }, orderBy: { createdAt: 'desc' }, take: 12, select: { id: true, type: true, side: true, mime: true, size: true, createdAt: true, purchaseId: true } });

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  /** Lista com CPF mascarado (mínimo necessário). Busca por nome ou CPF exato via índice cego. */
  app.get(
    '/',
    { schema: { querystring: z.object({ q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) }) } },
    async (req) => {
      const tid = tenantOf(req);
      const { q, page, pageSize } = req.query;
      const where: Prisma.SellerWhereInput = { tenantId: tid };
      if (q?.trim()) {
        const d = cpfDigits(q);
        where.OR = d.length === 11 && isValidCpf(d) ? [{ cpfHash: vault.cpfIndex(tid, d) }] : [{ name: { contains: q.trim(), mode: 'insensitive' } }];
      }
      return withTenant(tid, async (tx) => {
        const [rows, total] = await Promise.all([
          tx.seller.findMany({
            where,
            orderBy: { updatedAt: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: { id: true, name: true, cpfHint: true, city: true, updatedAt: true },
          }),
          tx.seller.count({ where }),
        ]);
        const ids = rows.map((r) => r.id);
        const stats = ids.length
          ? await tx.purchase.groupBy({ by: ['sellerId'], where: { tenantId: tid, sellerId: { in: ids }, status: { not: 'CANCELED' } }, _count: { _all: true }, _sum: { price: true }, _max: { createdAt: true } })
          : [];
        const sm = new Map(stats.map((s) => [s.sellerId, s]));
        return {
          total,
          items: rows.map((r) => ({
            id: r.id,
            name: r.name,
            cpfMasked: maskCpf(r.cpfHint),
            city: r.city,
            purchases: sm.get(r.id)?._count._all ?? 0,
            totalPaid: Number(sm.get(r.id)?._sum.price ?? 0),
            lastPurchaseAt: sm.get(r.id)?._max.createdAt ?? null,
          })),
        };
      });
    },
  );

  /** Autopreenchimento no balcão: devolve dados completos. Acesso auditado. */
  app.get(
    '/by-cpf/:cpf',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { params: z.object({ cpf: z.string().max(14) }) } },
    async (req) => {
      const tid = tenantOf(req);
      const d = cpfDigits(req.params.cpf);
      if (!isValidCpf(d)) throw badRequest('CPF inválido');
      const found = await withTenant(tid, (tx) => tx.seller.findUnique({ where: { tenantId_cpfHash: { tenantId: tid, cpfHash: vault.cpfIndex(tid, d) } } }));
      if (!found) {
        // Fora da base da loja: tenta o provedor de CPF configurado pelo admin (só o nome).
        const ext = await lookupCpf(d);
        if (!ext) throw notFound('CPF não cadastrado');
        await withTenant(tid, (tx) => audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.cpf_lookup', entity: 'seller', ip: req.ip, meta: { source: 'provider' } }));
        return { source: 'provider' as const, name: ext.name, birthDate: ext.birthDate };
      }
      return withTenant(tid, async (tx) => {
        const s = found;
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.pii_viewed', entity: 'seller', entityId: s.id, ip: req.ip, meta: { via: 'cpf_lookup' } });
        const p = decryptSeller(s);
        const count = await tx.purchase.count({ where: { tenantId: tid, sellerId: s.id, status: { not: 'CANCELED' } } });
        return { source: 'store' as const, id: s.id, ...p, cep: s.cep, previousPurchases: count, documents: await docList(tx, tid, s.id) };
      });
    },
  );

  /** Endereço pelo CEP (ViaCEP), consultado pelo servidor: o navegador só fala com o próprio site. */
  app.get('/cep/:cep', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, schema: { params: z.object({ cep: z.string().regex(/^\d{5}-?\d{3}$/) }) } }, async (req) => {
    const r = await lookupCep(req.params.cep.replace('-', ''));
    if (!r) throw notFound('CEP não encontrado');
    return r;
  });

  app.get('/:id', { schema: { params: z.object({ id: z.string().uuid() }) } }, async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const s = await tx.seller.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!s) throw notFound();
      const purchases = await tx.purchase.findMany({
        where: { tenantId: tid, sellerId: s.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: { id: true, code: true, model: true, storageGb: true, imei: true, price: true, status: true, createdAt: true },
      });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.pii_viewed', entity: 'seller', entityId: s.id, ip: req.ip });
      return { id: s.id, ...decryptSeller(s), cep: s.cep, consentAt: s.consentAt, purchases: purchases.map((p) => ({ ...p, price: Number(p.price) })), documents: await docList(tx, tid, s.id) };
    });
  });

  /**
   * Foto ou PDF do RG/CNH do vendedor, enviado na etapa "Vendedor" da compra.
   * Fica pendente (sem vendedor) até a compra ser criada; pendências com mais de 24 h são apagadas.
   */
  app.post('/documents', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const tid = tenantOf(req);
    const file = await req.file();
    if (!file) throw badRequest('Envie a foto ou o PDF do documento');
    const raw = await file.toBuffer();
    if (file.file.truncated) throw badRequest('Arquivo grande demais (máximo 6 MB)');
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    const type = DOC_TYPES.find((t) => t === fields.type?.value);
    const side = DOC_SIDES.find((t) => t === fields.side?.value);
    if (!type || !side) throw badRequest('Informe o tipo do documento e o lado');
    const { data, mime } = await sanitizeDocument(raw);
    const id = randomUUID();
    const key = keys.document(tid, id);
    await putObject(key, vault.encBytes(tid, 'seller.document', data), 'application/octet-stream');
    const doc = await withTenant(tid, async (tx) => {
      const d = await tx.sellerDocument.create({ data: { id, tenantId: tid, type, side, mime, size: data.length, storageKey: key, sha256: sha256Hex(data), uploadedById: req.user.sub }, select: { id: true, type: true, side: true, mime: true, size: true, createdAt: true } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.document_uploaded', entity: 'seller_document', entityId: id, ip: req.ip, meta: { type, side, mime } });
      return d;
    });
    // Limpeza: documentos enviados para compras que não foram concluídas.
    void withTenant(tid, async (tx) => {
      const stale = await tx.sellerDocument.findMany({ where: { tenantId: tid, sellerId: null, createdAt: { lt: new Date(Date.now() - 86_400_000) } }, select: { id: true, storageKey: true }, take: 50 });
      for (const s of stale) await deleteObject(s.storageKey).catch(() => undefined);
      if (stale.length) await tx.sellerDocument.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
    }).catch(() => undefined);
    return doc;
  });

  /** Abre o documento (só a equipe da loja; cada acesso fica na auditoria). */
  app.get('/documents/:docId', { schema: { params: z.object({ docId: z.string().uuid() }) } }, async (req, reply) => {
    const tid = tenantOf(req);
    const d = await withTenant(tid, async (tx) => {
      const d = await tx.sellerDocument.findFirst({ where: { id: req.params.docId, tenantId: tid } });
      if (!d) throw notFound('Documento não encontrado');
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.document_viewed', entity: 'seller_document', entityId: d.id, ip: req.ip, meta: { type: d.type } });
      return d;
    });
    const data = vault.decBytes(tid, 'seller.document', await getObject(d.storageKey));
    reply
      .header('content-type', d.mime)
      .header('cache-control', 'no-store, private')
      .header('content-disposition', d.mime === 'application/pdf' ? `attachment; filename="documento-${d.type.toLowerCase()}.pdf"` : 'inline');
    return reply.send(data);
  });

  /** Remove: quem enviou pode tirar um documento ainda pendente; gerente ou acima remove qualquer um. */
  app.delete('/documents/:docId', { schema: { params: z.object({ docId: z.string().uuid() }) } }, async (req) => {
    const tid = tenantOf(req);
    const key = await withTenant(tid, async (tx) => {
      const d = await tx.sellerDocument.findFirst({ where: { id: req.params.docId, tenantId: tid } });
      if (!d) throw notFound('Documento não encontrado');
      const own = d.sellerId === null && d.uploadedById === req.user.sub;
      if (!own && rankOf(req.user.role) < rankOf('MANAGER')) throw forbidden('Só gerente ou proprietário remove documento já arquivado');
      await tx.sellerDocument.delete({ where: { id: d.id } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'seller.document_removed', entity: 'seller_document', entityId: d.id, ip: req.ip, meta: { type: d.type, pending: d.sellerId === null } });
      return d.storageKey;
    });
    await deleteObject(key).catch(() => undefined);
    return { ok: true };
  });
};

export default routes;
