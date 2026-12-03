import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { withTenant } from '../lib/db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { requireRole, tenantOf } from '../plugins/auth.js';
import { audit } from '../lib/audit.js';
import { sendTemplateFile } from './platform-templates.routes.js';
import { MAX_TEMPLATE_LENGTH, TEMPLATE_VARIABLES, unknownVariables } from '../lib/template.js';

const body = z.object({ name: z.string().trim().min(3).max(100), body: z.string().min(50).max(MAX_TEMPLATE_LENGTH) });
const idParam = z.object({ id: z.string().uuid() });

function assertVars(text: string) {
  const unknown = unknownVariables(text);
  if (unknown.length) throw badRequest(`Variáveis desconhecidas: ${unknown.join(', ')}`, { unknown });
}

const routes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('preHandler', app.authenticate);

  app.get('/variables', async () => TEMPLATE_VARIABLES);

  app.get('/', async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, (tx) =>
      tx.contractTemplate.findMany({ where: { tenantId: tid }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, isDefault: true, sourceId: true, version: true, updatedAt: true } }),
    );
  });

  /* ----- Modelos da plataforma (só os publicados pelo admin) ----- */
  const published = async (tid: string, id: string) => {
    const t = await withTenant(tid, (tx) => tx.platformTemplate.findFirst({ where: { id, active: true } }));
    if (!t) throw notFound('Este modelo não está mais disponível');
    return t;
  };
  app.get('/platform', async (req) => {
    const tid = tenantOf(req);
    return withTenant(tid, async (tx) => {
      const [rows, mine] = await Promise.all([
        tx.platformTemplate.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, description: true, version: true, fileName: true, fileKind: true, updatedAt: true } }),
        tx.contractTemplate.findMany({ where: { tenantId: tid, sourceId: { not: null } }, select: { id: true, sourceId: true } }),
      ]);
      return rows.map((r) => ({ ...r, copyId: mine.find((m) => m.sourceId === r.id)?.id ?? null }));
    });
  });
  app.get('/platform/:id', { schema: { params: idParam } }, async (req) => {
    const t = await published(tenantOf(req), req.params.id);
    return { id: t.id, name: t.name, description: t.description, body: t.body, version: t.version, fileName: t.fileName };
  });
  app.get('/platform/:id/file', { schema: { params: idParam } }, async (req, reply) => sendTemplateFile(reply, await published(tenantOf(req), req.params.id)));
  /** Copia para a loja, que pode editar e definir como padrão. */
  app.post('/platform/:id/use', { preHandler: requireRole('MANAGER'), schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    const src = await published(tid, req.params.id);
    return withTenant(tid, async (tx) => {
      const t = await tx.contractTemplate.create({ data: { tenantId: tid, name: src.name, body: src.body, sourceId: src.id } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'template.created', entity: 'template', entityId: t.id, ip: req.ip, meta: { source: src.id, sourceVersion: src.version } });
      return { id: t.id };
    });
  });

  app.get('/:id', { schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    const t = await withTenant(tid, (tx) => tx.contractTemplate.findFirst({ where: { id: req.params.id, tenantId: tid } }));
    if (!t) throw notFound();
    return t;
  });

  app.post('/', { preHandler: requireRole('MANAGER'), schema: { body } }, async (req) => {
    const tid = tenantOf(req);
    assertVars(req.body.body);
    return withTenant(tid, async (tx) => {
      const t = await tx.contractTemplate.create({ data: { tenantId: tid, name: req.body.name, body: req.body.body } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'template.created', entity: 'template', entityId: t.id, ip: req.ip });
      return t;
    });
  });

  app.put('/:id', { preHandler: requireRole('MANAGER'), schema: { params: idParam, body } }, async (req) => {
    const tid = tenantOf(req);
    assertVars(req.body.body);
    return withTenant(tid, async (tx) => {
      const cur = await tx.contractTemplate.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!cur) throw notFound();
      // Versão incrementa: contratos antigos guardam o texto já renderizado e a versão usada.
      const t = await tx.contractTemplate.update({ where: { id: cur.id }, data: { name: req.body.name, body: req.body.body, version: { increment: 1 } } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'template.updated', entity: 'template', entityId: t.id, ip: req.ip, meta: { version: t.version } });
      return t;
    });
  });

  app.post('/:id/default', { preHandler: requireRole('MANAGER'), schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    await withTenant(tid, async (tx) => {
      const t = await tx.contractTemplate.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!t) throw notFound();
      await tx.contractTemplate.updateMany({ where: { tenantId: tid }, data: { isDefault: false } });
      await tx.contractTemplate.update({ where: { id: t.id }, data: { isDefault: true } });
    });
    return { ok: true };
  });

  app.delete('/:id', { preHandler: requireRole('MANAGER'), schema: { params: idParam } }, async (req) => {
    const tid = tenantOf(req);
    await withTenant(tid, async (tx) => {
      const t = await tx.contractTemplate.findFirst({ where: { id: req.params.id, tenantId: tid } });
      if (!t) throw notFound();
      if (t.isDefault) throw conflict('Defina outro modelo como padrão antes de excluir este');
      await tx.contractTemplate.delete({ where: { id: t.id } });
      await audit(tx, { tenantId: tid, actorType: 'USER', actorId: req.user.sub, action: 'template.deleted', entity: 'template', entityId: t.id, ip: req.ip });
    });
    return { ok: true };
  });
};

export default routes;
