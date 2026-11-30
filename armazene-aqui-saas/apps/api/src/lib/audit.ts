import type { Prisma } from '@prisma/client';
import type { Tx } from './db.js';

export interface AuditEntry {
  tenantId: string | null;
  actorType: 'USER' | 'SIGNER' | 'SYSTEM';
  actorId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  ip?: string | null;
  meta?: Prisma.InputJsonValue;
}

/** Grava na trilha de auditoria (somente inclusão: UPDATE/DELETE revogados no banco). */
export function audit(tx: Tx, e: AuditEntry) {
  return tx.auditLog.create({
    data: {
      tenantId: e.tenantId,
      actorType: e.actorType,
      actorId: e.actorId ?? null,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId ?? null,
      ip: e.ip ?? null,
      meta: e.meta,
    },
  });
}
