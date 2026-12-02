import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withSystem, withTenant } from '../lib/db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { sanitizeLogo } from '../lib/image.js';
import { getObject, keys, putObject } from '../lib/storage.js';
import { cached, invalidate } from '../lib/redis.js';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor no formato #RRGGBB');
const cnpj = z.string().regex(/^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/, 'CNPJ no formato 00.000.000/0000-00');

const routes: FastifyPluginAsyncZod = async (app) => {
  /** Logo é público (aparece na tela de assinatura do cliente). Cache de 1h. */
  app.get('/logo/:tenantId', { schema: { params: z.object({ tenantId: z.string().uuid() }) } }, async (req, reply) => {
    const b = await cached(`branding:logo:${req.params.tenantId}`, 300, () =>
      withSystem((tx) => tx.branding.findUnique({ where: { tenantId: req.params.tenantId }, select: { logoKey: true, updatedAt: true } })),
    );
    if (!b?.logoKey) throw notFound();
    const img = await getObject(b.logoKey);
    reply.header('content-type', 'image/png').header('cache-control', 'public, max-age=3600').header('cross-origin-resource-policy', 'cross-origin');
    return reply.send(img);
  });

  app.get('/', { preHandler: app.authenticate }, async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const [t, b] = await Promise.all([
        tx.tenant.findUniqueOrThrow({ where: { id: tid }, select: { name: true, legalName: true, cnpj: true, address: true, city: true, plan: true, requireSellerDocument: true } }),
        tx.branding.findUnique({ where: { tenantId: tid } }),
      ]);
      const { requireSellerDocument, ...company } = t;
      return {
        company,
        settings: { requireSellerDocument },
        displayName: b?.displayName ?? t.name,
        primaryColor: b?.primaryColor ?? '#FF7A00',
        accentColor: b?.accentColor ?? '#1F2937',
        logoUrl: b?.logoKey ? `/api/branding/logo/${tid}?v=${b.updatedAt.getTime()}` : null,
      };
    });
  });

  app.put(
    '/',
    {
      preHandler: [app.authenticate, requireRole('MANAGER')],
      schema: {
        body: z.object({
          displayName: z.string().trim().min(2).max(60),
          primaryColor: hex,
          accentColor: hex,
          company: z.object({ legalName: z.string().trim().min(3).max(160), cnpj, address: z.string().trim().min(5).max(200), city: z.string().trim().min(2).max(80) }),
          settings: z.object({ requireSellerDocument: z.boolean() }).optional(),
        }),
      },
    },
    async (req) => {
      const tid = tenantOf(req);
      const b = req.body;
      await withTenant(tid, async (tx) => {
        await tx.branding.upsert({
          where: { tenantId: tid },
          create: { tenantId: tid, displayName: b.displayName, primaryColor: b.primaryColor, accentColor: b.accentColor },
          update: { displayName: b.displayName, primaryColor: b.primaryColor, accentColor: b.accentColor },
        });
        await tx.tenant.update({ where: { id: tid }, data: { ...b.company, ...(b.settings ? { requireSellerDocument: b.settings.requireSellerDocument } : {}) } });
        await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'branding.updated', entity: 'branding', entityId: tid, ip: req.ip });
      });
      return { ok: true };
    },
  );

  app.post('/logo', { preHandler: [app.authenticate, requireRole('MANAGER')] }, async (req) => {
    const tid = tenantOf(req);
    const file = await req.file();
    if (!file) throw badRequest('Envie uma imagem');
    const buf = await file.toBuffer();
    if (file.file.truncated || buf.length > 2 * 1024 * 1024) throw badRequest('Logo deve ter no máximo 2 MB');
    const png = await sanitizeLogo(buf);
    const key = keys.logo(tid);
    await putObject(key, png, 'image/png');
    await withTenant(tid, async (tx) => {
      await tx.branding.update({ where: { tenantId: tid }, data: { logoKey: key } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'branding.logo_updated', entity: 'branding', entityId: tid, ip: req.ip });
    });
    await invalidate(`branding:logo:${tid}`);
    return { ok: true };
  });

  app.delete('/logo', { preHandler: [app.authenticate, requireRole('MANAGER')] }, async (req) => {
    const tid = tenantOf(req);
    await withTenant(tid, (tx) => tx.branding.update({ where: { tenantId: tid }, data: { logoKey: null } }));
    await invalidate(`branding:logo:${tid}`);
    return { ok: true };
  });
};

export default routes;
