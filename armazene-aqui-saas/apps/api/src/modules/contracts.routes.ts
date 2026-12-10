import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { withTenant } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { sha256Hex } from '../lib/crypto.js';
import { MAX_TEMPLATE_LENGTH } from '../lib/template.js';
import { audit } from '../lib/audit.js';
import { getObject } from '../lib/storage.js';
import { vault } from '../lib/vault.js';
import { maskCpf } from '../lib/cpf.js';
import { invalidate } from '../lib/redis.js';
import { contractPdf, decryptContractText, newSignToken } from '../services/contract.service.js';

const idParam = z.object({ id: z.string().uuid() });

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  app.get(
    '/',
    {
      schema: {
        querystring: z.object({
          status: z.enum(['PENDING', 'SIGNED', 'CANCELED']).optional(),
          q: z.string().max(80).optional(),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(1).max(100).default(20),
        }),
      },
    },
    async (req) => {
      const tid = tenantOf(req);
      const { status, q, page, pageSize } = req.query;
      const where: Prisma.ContractWhereInput = { tenantId: tid, ...(status ? { status } : {}) };
      if (q?.trim()) {
        const t = q.trim();
        where.OR = [
          { number: { contains: t, mode: 'insensitive' } },
          { purchase: { seller: { name: { contains: t, mode: 'insensitive' } } } },
          { purchase: { imei: { startsWith: t.replace(/\D/g, '') || '-' } } },
        ];
      }
      return withTenant(tid, async (tx) => {
        const [rows, total, counts] = await Promise.all([
          tx.contract.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip: (page - 1) * pageSize,
            take: pageSize,
            select: {
              id: true, number: true, status: true, createdAt: true, signedAt: true, signTokenExpiresAt: true,
              template: { select: { name: true } },
              purchase: { select: { model: true, storageGb: true, imei: true, price: true, seller: { select: { name: true, cpfHint: true } } } },
            },
          }),
          tx.contract.count({ where }),
          tx.contract.groupBy({ by: ['status'], where: { tenantId: tid }, _count: { _all: true } }),
        ]);
        return {
          total,
          counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
          items: rows.map((c) => ({
            ...c,
            expired: c.status === 'PENDING' && !!c.signTokenExpiresAt && c.signTokenExpiresAt < new Date(),
            purchase: { ...c.purchase, price: Number(c.purchase.price), seller: { name: c.purchase.seller.name, cpfMasked: maskCpf(c.purchase.seller.cpfHint) } },
          })),
        };
      });
    },
  );

  app.get('/:id', { schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const c = await tx.contract.findFirst({
        where: { id: req.params.id, tenantId: tid },
        include: {
          template: { select: { name: true } },
          purchase: { include: { seller: { select: { name: true, cpfHint: true } }, imeiCheck: { select: { status: true, protocol: true } } } },
        },
      });
      if (!c) throw notFound();
      const trail = await tx.auditLog.findMany({
        where: { tenantId: tid, entity: 'contract', entityId: c.id },
        orderBy: { createdAt: 'asc' },
        select: { action: true, actorType: true, createdAt: true, meta: true, ip: true },
      });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.viewed', entity: 'contract_view', entityId: c.id, ip: req.ip });
      return {
        id: c.id,
        number: c.number,
        status: c.status,
        templateName: c.template?.name ?? null,
        createdAt: c.createdAt,
        signedAt: c.signedAt,
        viewedAt: c.viewedAt,
        signTokenExpiresAt: c.signTokenExpiresAt,
        faceScore: c.faceScore,
        livenessPassed: c.livenessPassed,
        signerIp: c.signerIp,
        textSha256: c.textSha256,
        evidenceSha256: c.evidenceSha256,
        hasSelfie: Boolean(c.selfieKey),
        text: decryptContractText(c),
        purchase: {
          id: c.purchase.id, code: c.purchase.code, model: c.purchase.model, storageGb: c.purchase.storageGb, imei: c.purchase.imei,
          price: Number(c.purchase.price), imeiStatus: c.purchase.imeiCheck.status, imeiProtocol: c.purchase.imeiCheck.protocol,
          seller: { name: c.purchase.seller.name, cpfMasked: maskCpf(c.purchase.seller.cpfHint) },
        },
        trail,
      };
    });
  });

  /** Selfie decifrada sob demanda, nunca em cache. */
  app.get('/:id/selfie', { schema: { params: idParam } }, async (req, reply) => {
    const tid = tenantOf(req);
    const c = await withTenant(tid, async (tx) => {
      const r = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid }, select: { id: true, selfieKey: true } });
      if (!r?.selfieKey) throw notFound('Selfie não disponível');
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.selfie_viewed', entity: 'contract_view', entityId: r.id, ip: req.ip });
      return r;
    });
    const img = vault.decBytes(tid, 'contract.selfie', await getObject(c.selfieKey!));
    reply.header('content-type', 'image/jpeg').header('cache-control', 'no-store, private').header('content-disposition', 'inline');
    return reply.send(img);
  });

  app.get('/:id/pdf', { schema: { params: idParam } }, async (req, reply) => {
    const tid = tenantOf(req);
    const { c, brand, documents } = await withTenant(tid, async (tx) => {
      const c = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!c) throw notFound();
      const brand = await tx.branding.findUnique({ where: { tenantId: tid } });
      const documents = await tx.sellerDocument.findMany({ where: { tenantId: tid, purchaseId: c.purchaseId }, orderBy: { createdAt: 'asc' }, select: { type: true, side: true, sha256: true, createdAt: true } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.pdf_downloaded', entity: 'contract_view', entityId: c.id, ip: req.ip });
      return { c, brand, documents };
    });
    const selfie = c.selfieKey ? vault.decBytes(tid, 'contract.selfie', await getObject(c.selfieKey)) : null;
    const pdf = await contractPdf({ text: decryptContractText(c), number: c.number, brandName: brand?.displayName ?? 'Contrato Salvo', contract: c, selfieJpeg: selfie, documents });
    reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `attachment; filename="contrato-${c.number}.pdf"`)
      .header('cache-control', 'no-store, private');
    return reply.send(pdf);
  });

  app.post('/:id/cancel', { schema: { params: idParam, body: z.object({ reason: z.string().max(300).optional() }).optional() } }, async (req) => {
    const tid = tenantOf(req);
    await withTenant(tid, async (tx) => {
      const c = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!c) throw notFound();
      if (c.status !== 'PENDING') throw conflict('Só contratos aguardando assinatura podem ser cancelados');
      await tx.contract.update({ where: { id: c.id }, data: { status: 'CANCELED' } });
      await tx.purchase.update({ where: { id: c.purchaseId }, data: { status: 'CANCELED' } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.canceled', entity: 'contract', entityId: c.id, ip: req.ip, meta: { reason: req.body?.reason ?? null, by: req.user.name } });
    });
    await invalidate(`report:${tid}:*`);
    return { ok: true };
  });

  /**
   * Edita o texto de um contrato que ainda não foi assinado. O link de assinatura é trocado na mesma hora:
   * quem abriu o link antigo não consegue assinar um texto diferente do que leu.
   * Contrato assinado nunca muda (o texto assinado, com hash, é a prova da compra).
   */
  app.put(
    '/:id/text',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { params: idParam, body: z.object({ text: z.string().trim().min(50, 'O contrato ficou curto demais').max(MAX_TEMPLATE_LENGTH) }) } },
    async (req) => {
      const tid = tenantOf(req);
      const sign = newSignToken();
      await withTenant(tid, async (tx) => {
        const c = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid } });
        if (!c) throw notFound();
        if (c.status === 'SIGNED') throw conflict('Contrato assinado não pode ser editado: o texto assinado é a prova da compra.');
        if (c.status !== 'PENDING') throw conflict('Contrato cancelado não pode ser editado.');
        const after = sha256Hex(req.body.text);
        if (after === c.textSha256) throw badRequest('Nada mudou no texto.');
        // Só troca se continuar aguardando: se o vendedor assinou neste instante, a edição é recusada.
        const r = await tx.contract.updateMany({
          where: { id: c.id, status: 'PENDING' },
          data: { textEnc: vault.enc(tid, 'contract.text', req.body.text), textSha256: after, signTokenHash: sign.hash, signTokenExpiresAt: sign.expiresAt, signAttempts: 0, viewedAt: null },
        });
        if (r.count !== 1) throw conflict('O contrato acabou de ser assinado e não pode mais ser editado.');
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.edited', entity: 'contract', entityId: c.id, ip: req.ip, meta: { by: req.user.name, before: c.textSha256.slice(0, 16), after: after.slice(0, 16) } });
      });
      return { signUrl: sign.url, expiresAt: sign.expiresAt };
    },
  );

  /**
   * Exclui um contrato aguardando assinatura ou cancelado, junto com a compra que ele formalizaria.
   * Assinado não se exclui: é a prova da compra e fica guardado pelo prazo da Política de Privacidade.
   */
  app.delete('/:id', { preHandler: requireRole('MANAGER'), schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    await withTenant(tid, async (tx) => {
      const c = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid }, include: { purchase: { select: { id: true, code: true, model: true } } } });
      if (!c) throw notFound();
      if (c.status === 'SIGNED') throw conflict('Contrato assinado não pode ser excluído: ele é a prova da compra e fica guardado. Se a compra não aconteceu, fale com o suporte.');
      const del = await tx.contract.deleteMany({ where: { id: c.id, status: { not: 'SIGNED' } } });
      if (del.count !== 1) throw conflict('O contrato acabou de ser assinado e não pode mais ser excluído.');
      // Documentos do vendedor continuam no cadastro dele; só deixam de apontar para esta compra.
      await tx.sellerDocument.updateMany({ where: { purchaseId: c.purchaseId }, data: { purchaseId: null } });
      await tx.purchase.delete({ where: { id: c.purchaseId } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.deleted', entity: 'contract', entityId: c.id, ip: req.ip, meta: { by: req.user.name, number: c.number, status: c.status, purchase: c.purchase.code, model: c.purchase.model } });
    });
    await invalidate(`report:${tid}:*`);
    return { ok: true };
  });

  /** Gera um novo link (o anterior deixa de funcionar). O token só existe nesta resposta. */
  app.post('/:id/link', { schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    const sign = newSignToken();
    await withTenant(tid, async (tx) => {
      const c = await tx.contract.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!c) throw notFound();
      if (c.status !== 'PENDING') throw conflict('Contrato não está aguardando assinatura');
      await tx.contract.update({ where: { id: c.id }, data: { signTokenHash: sign.hash, signTokenExpiresAt: sign.expiresAt, signAttempts: 0 } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'contract.link_regenerated', entity: 'contract', entityId: c.id, ip: req.ip, meta: { by: req.user.name } });
    });
    return { signUrl: sign.url, expiresAt: sign.expiresAt };
  });
};

export default routes;
