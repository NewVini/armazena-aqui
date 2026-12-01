/**
 * Rotas públicas de assinatura (o cliente abre pelo QR Code, sem login).
 * Segurança:
 * - Token de 256 bits; o banco guarda só o SHA-256. O token nunca vai para o log.
 * - Expira (SIGN_LINK_TTL_HOURS) e tem limite de tentativas de validação facial.
 * - Rate limit por token+IP. Selfie validada pelo conteúdo, recodificada, sem EXIF e cifrada antes do storage.
 * - Evidências (hash do texto, hash da selfie, IP, user-agent, horário) seladas em evidenceSha256.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../config/env.js';
import { withSystem } from '../lib/db.js';
import { sha256Hex } from '../lib/crypto.js';
import { badRequest, gone, notFound, unprocessable } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { sanitizeSelfie } from '../lib/image.js';
import { keys, putObject } from '../lib/storage.js';
import { vault } from '../lib/vault.js';
import { invalidate } from '../lib/redis.js';
import { faceProvider } from '../providers/face.js';
import { CONSENT_TEXT } from '../lib/default-template.js';
import { decryptContractText, paymentsText } from '../services/contract.service.js';
import { storageLabel } from '../lib/pricing.js';

const tokenParam = z.object({ token: z.string().min(30).max(64).regex(/^[A-Za-z0-9_-]+$/) });
const tokenKey = (req: FastifyRequest) => `sign:${req.ip}:${sha256Hex(String((req.params as { token?: string }).token ?? '')).slice(0, 16)}`;

async function loadByToken(token: string) {
  const c = await withSystem((tx) =>
    tx.contract.findUnique({
      where: { signTokenHash: sha256Hex(token) },
      include: {
        purchase: { select: { brand: true, model: true, storageGb: true, imei: true, price: true, paymentMethod: true, payments: true, seller: { select: { name: true } } } },
        tenant: { select: { name: true, branding: true } },
      },
    }),
  );
  if (!c) throw notFound('Link inválido');
  if (c.status === 'CANCELED') throw gone('Este contrato foi cancelado pela loja');
  return c;
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');
  });

  app.get('/sign/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: tokenKey } }, schema: { params: tokenParam } }, async (req) => {
    const c = await loadByToken(req.params.token);
    const b = c.tenant.branding;
    const base = {
      brand: { name: b?.displayName ?? c.tenant.name, primaryColor: b?.primaryColor ?? '#FF7A00', logoUrl: b?.logoKey ? `/api/branding/logo/${c.tenantId}` : null },
      number: c.number,
      status: c.status,
    };
    if (c.status === 'SIGNED') return { ...base, signedAt: c.signedAt };
    if (!c.signTokenExpiresAt || c.signTokenExpiresAt < new Date()) throw gone('Link expirado. Peça um novo link à loja.');
    if (!c.viewedAt) {
      await withSystem(async (tx) => {
        await tx.contract.update({ where: { id: c.id }, data: { viewedAt: new Date() } });
        await audit(tx, { tenantId: c.tenantId, actorType: 'SIGNER', action: 'contract.link_opened', entity: 'contract', entityId: c.id, ip: req.ip, meta: { ua: req.headers['user-agent']?.slice(0, 200) ?? null } });
      });
    }
    return {
      ...base,
      sellerFirstName: c.purchase.seller.name.split(' ')[0],
      device: `${c.purchase.model} ${storageLabel(c.purchase.storageGb)}`,
      imeiEnding: c.purchase.imei.slice(-4),
      price: Number(c.purchase.price),
      paymentMethod: paymentsText(c.purchase),
      text: decryptContractText(c),
      consentText: CONSENT_TEXT,
      attemptsLeft: Math.max(0, env.MAX_SIGN_ATTEMPTS - c.signAttempts),
    };
  });

  app.post(
    '/sign/:token',
    { config: { rateLimit: { max: 8, timeWindow: '10 minutes', keyGenerator: tokenKey } }, schema: { params: tokenParam } },
    async (req) => {
      const c = await loadByToken(req.params.token);
      if (c.status !== 'PENDING') throw gone('Contrato já assinado');
      if (!c.signTokenExpiresAt || c.signTokenExpiresAt < new Date()) throw gone('Link expirado. Peça um novo link à loja.');
      if (c.signAttempts >= env.MAX_SIGN_ATTEMPTS) throw gone('Limite de tentativas atingido. Peça um novo link à loja.');

      // Os campos (consent, sessionId) devem vir ANTES do arquivo no multipart para aparecerem em file.fields.
      const file = await req.file();
      if (!file) throw badRequest('Envie a selfie');
      const raw = await file.toBuffer();
      if (file.file.truncated) throw badRequest('Imagem grande demais');
      const fields = file.fields as Record<string, { value?: string } | undefined>;
      if (fields.consent?.value !== 'true') throw badRequest('É preciso aceitar os termos');
      const sessionId = fields.sessionId?.value?.slice(0, 200) ?? null;

      const selfie = await sanitizeSelfie(raw);
      await withSystem((tx) => tx.contract.update({ where: { id: c.id }, data: { signAttempts: { increment: 1 } } }));

      const face = await faceProvider.verify({ selfie, sessionId, contractId: c.id });
      if (!face.livenessPassed || face.score < env.FACE_MIN_SCORE) {
        await withSystem((tx) =>
          audit(tx, { tenantId: c.tenantId, actorType: 'SIGNER', action: 'contract.face_rejected', entity: 'contract', entityId: c.id, ip: req.ip, meta: { score: face.score, reason: face.reason ?? null } }),
        );
        throw unprocessable(face.reason ?? 'Não foi possível validar o rosto. Tente de novo com boa iluminação.', {
          attemptsLeft: Math.max(0, env.MAX_SIGN_ATTEMPTS - c.signAttempts - 1),
        });
      }

      const signedAt = new Date();
      const selfieSha256 = sha256Hex(selfie);
      const ua = req.headers['user-agent']?.slice(0, 300) ?? null;
      const evidenceSha256 = sha256Hex([c.textSha256, selfieSha256, signedAt.toISOString(), req.ip, ua ?? '', face.provider, face.score.toFixed(4)].join('|'));
      const key = keys.selfie(c.tenantId, c.id);
      await putObject(key, vault.encBytes(c.tenantId, 'contract.selfie', selfie), 'application/octet-stream');

      await withSystem(async (tx) => {
        // Condição no where evita assinatura dupla em requisições simultâneas.
        const upd = await tx.contract.updateMany({
          where: { id: c.id, status: 'PENDING' },
          data: {
            status: 'SIGNED', signedAt, signerIp: req.ip, signerUserAgent: ua, selfieKey: key, selfieSha256,
            faceScore: face.score, livenessPassed: true, faceProvider: face.provider, evidenceSha256,
          },
        });
        if (upd.count !== 1) throw gone('Contrato já assinado');
        await tx.purchase.update({ where: { id: c.purchaseId }, data: { status: 'IN_STOCK' } });
        const seller = await tx.purchase.findUniqueOrThrow({ where: { id: c.purchaseId }, select: { sellerId: true } });
        await tx.seller.update({ where: { id: seller.sellerId }, data: { consentAt: signedAt } });
        await audit(tx, {
          tenantId: c.tenantId, actorType: 'SIGNER', action: 'contract.signed', entity: 'contract', entityId: c.id, ip: req.ip,
          meta: { score: face.score, provider: face.provider, reference: face.reference, evidenceSha256, consent: CONSENT_TEXT },
        });
      });
      await invalidate(`report:${c.tenantId}:*`);
      return { ok: true, signedAt, score: face.score };
    },
  );
};

export default routes;
