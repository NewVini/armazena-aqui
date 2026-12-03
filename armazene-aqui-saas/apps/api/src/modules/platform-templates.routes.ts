/**
 * Modelos de contrato da plataforma (só PLATFORM_ADMIN com 2FA; herda os hooks de admin.routes).
 * O admin envia nome + arquivo, revisa o texto e publica; só o publicado aparece para as lojas.
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { withSystem } from '../lib/db.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { sha256Hex } from '../lib/crypto.js';
import { deleteObject, getObject, keys, putObject } from '../lib/storage.js';
import { vault } from '../lib/vault.js';
import { extractContract, MIME, type FileKind } from '../lib/extract.js';
import { MAX_TEMPLATE_LENGTH, missingEssentials, TEMPLATE_VARIABLES, unknownVariables } from '../lib/template.js';

const idParam = z.object({ id: z.string().uuid() });
const name = z.string().trim().min(3, 'Dê um nome com pelo menos 3 letras').max(100);

/** Nome seguro para o download (sem caminho, sem aspas, sem caracteres de controle). */
export const safeFileName = (s: string) => s.replace(/^.*[\\/]/, '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 120) || 'contrato';

export async function sendTemplateFile(reply: FastifyReply, t: { fileKey: string; fileName: string; fileKind: string }) {
  const data = vault.decBytes('platform', 'contract_template.file', await getObject(t.fileKey));
  return reply
    .header('content-type', MIME[t.fileKind as FileKind] ?? 'application/octet-stream')
    .header('content-disposition', `attachment; filename="contrato.${t.fileKind}"; filename*=UTF-8''${encodeURIComponent(t.fileName)}`)
    .header('cache-control', 'no-store')
    .send(data);
}

async function readUpload(req: FastifyRequest) {
  const file = await req.file();
  if (!file) throw badRequest('Envie o arquivo do contrato (Word, PDF ou texto).');
  const raw = await file.toBuffer();
  if (file.file.truncated) throw badRequest('Arquivo grande demais (máximo 6 MB).');
  const { kind, text, warnings } = await extractContract(raw);
  if (text.length > MAX_TEMPLATE_LENGTH) throw badRequest(`O contrato tem ${text.length.toLocaleString('pt-BR')} caracteres; o máximo é ${MAX_TEMPLATE_LENGTH.toLocaleString('pt-BR')}.`);
  const fields = file.fields as Record<string, { value?: string } | undefined>;
  const base = safeFileName(file.filename).replace(/\.[a-z0-9]{1,5}$/i, '') || 'contrato';
  return { raw, kind, text, warnings, fileName: `${base}.${kind}`, name: fields.name?.value };
}
const store = async (id: string, raw: Buffer) => {
  const key = keys.platformTemplate(id, randomUUID());
  await putObject(key, vault.encBytes('platform', 'contract_template.file', raw), 'application/octet-stream');
  return key;
};
const problems = (body: string) => ({ missing: missingEssentials(body).map((v) => ({ key: v, label: TEMPLATE_VARIABLES[v] })), unknown: unknownVariables(body) });

const routes: FastifyPluginAsyncZod = async (app) => {
  const log = (req: FastifyRequest, action: string, id: string, meta: Record<string, string | number | boolean> = {}) =>
    withSystem((tx) => audit(tx, { tenantId: null, actorType: 'USER', actorId: req.user.sub, action: `platform.template_${action}`, entity: 'platform_template', entityId: id, ip: req.ip, meta }));
  const find = async (id: string) => {
    const t = await withSystem((tx) => tx.platformTemplate.findUnique({ where: { id } }));
    if (!t) throw notFound('Modelo não encontrado');
    return t;
  };

  app.get('/', async () =>
    withSystem(async (tx) => {
      const [rows, used, copies] = await Promise.all([
        tx.platformTemplate.findMany({ orderBy: [{ active: 'desc' }, { name: 'asc' }], omit: { fileKey: true, fileSha256: true } }),
        tx.contract.groupBy({ by: ['platformTemplateId'], where: { platformTemplateId: { not: null } }, _count: { _all: true } }),
        tx.contractTemplate.groupBy({ by: ['sourceId'], where: { sourceId: { not: null } }, _count: { _all: true } }),
      ]);
      const um = new Map(used.map((u) => [u.platformTemplateId, u._count._all]));
      const cm = new Map(copies.map((c) => [c.sourceId, c._count._all]));
      return rows.map(({ body, ...r }) => ({ ...r, ...problems(body), contracts: um.get(r.id) ?? 0, copies: cm.get(r.id) ?? 0 }));
    }),
  );
  app.get('/variables', async () => TEMPLATE_VARIABLES);

  app.get('/:id', { schema: { params: idParam } }, async (req) => {
    const { fileKey: _k, fileSha256: _s, ...t } = await find(req.params.id);
    return { ...t, ...problems(t.body) };
  });

  /** Nome + arquivo. Entra como rascunho: só aparece para as lojas depois de revisado e publicado. */
  app.post('/', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const up = await readUpload(req);
    const parsed = name.safeParse(up.name ?? '');
    if (!parsed.success) throw badRequest(parsed.error.issues[0]!.message);
    const id = randomUUID();
    const fileKey = await store(id, up.raw);
    await withSystem((tx) => tx.platformTemplate.create({ data: { id, name: parsed.data, body: up.text, fileKey, fileName: up.fileName, fileKind: up.kind, fileSize: up.raw.length, fileSha256: sha256Hex(up.raw) } }));
    await log(req, 'created', id, { name: parsed.data, file: up.fileName, kind: up.kind });
    return { id, warnings: up.warnings, ...problems(up.text) };
  });

  /** Troca o arquivo: o texto é relido e o modelo volta a rascunho até ser revisado. */
  app.post('/:id/file', { schema: { params: idParam }, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const cur = await find(req.params.id);
    const up = await readUpload(req);
    const fileKey = await store(cur.id, up.raw);
    await withSystem((tx) => tx.platformTemplate.update({ where: { id: cur.id }, data: { body: up.text, fileKey, fileName: up.fileName, fileKind: up.kind, fileSize: up.raw.length, fileSha256: sha256Hex(up.raw), active: false, version: { increment: 1 } } }));
    await deleteObject(cur.fileKey).catch(() => undefined);
    await log(req, 'file_replaced', cur.id, { file: up.fileName, kind: up.kind });
    return { id: cur.id, warnings: up.warnings, ...problems(up.text) };
  });

  app.get('/:id/file', { schema: { params: idParam } }, async (req, reply) => sendTemplateFile(reply, await find(req.params.id)));

  app.put(
    '/:id',
    { schema: { params: idParam, body: z.object({ name, description: z.string().trim().max(200).default(''), body: z.string().trim().min(50, 'O texto está curto demais').max(MAX_TEMPLATE_LENGTH), active: z.boolean(), force: z.boolean().default(false) }) } },
    async (req) => {
      const cur = await find(req.params.id);
      const { force, ...data } = req.body;
      const { body, active } = data;
      const p = problems(body);
      if (p.unknown.length) throw badRequest(`Variáveis desconhecidas: ${p.unknown.join(', ')}`, p);
      // Sem esses dados o contrato não identifica quem vende, o que vende e por quanto: publica só com confirmação (ex.: checklist).
      if (active && p.missing.length && !force) throw badRequest(`Para publicar, inclua no texto: ${p.missing.map((m) => m.label).join(', ')}.`, p);
      const changed = body !== cur.body;
      const t = await withSystem((tx) => tx.platformTemplate.update({ where: { id: cur.id }, data: { ...data, ...(changed && { version: { increment: 1 } }) } }));
      await log(req, active === cur.active ? 'updated' : active ? 'published' : 'unpublished', t.id, { name: t.name, version: t.version, textChanged: changed, missing: p.missing.map((m) => m.key).join(',') });
      return { ok: true, version: t.version, active: t.active };
    },
  );

  app.delete('/:id', { schema: { params: idParam } }, async (req) => {
    const cur = await find(req.params.id);
    await withSystem((tx) => tx.platformTemplate.delete({ where: { id: cur.id } }));
    await deleteObject(cur.fileKey).catch(() => undefined);
    await log(req, 'deleted', cur.id, { name: cur.name });
    return { ok: true };
  });
};
export default routes;
