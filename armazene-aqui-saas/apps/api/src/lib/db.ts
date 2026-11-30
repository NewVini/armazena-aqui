import { Prisma, PrismaClient } from '@prisma/client';
import { env, isProd } from '../config/env.js';

const log: Prisma.LogLevel[] = isProd ? ['error'] : ['warn', 'error'];

/** Cliente da aplicação: papel aq_app, sujeito a Row Level Security. */
export const prisma = new PrismaClient({ datasourceUrl: env.DATABASE_URL, log });

/** Cliente de sistema: papel aq_system (BYPASSRLS). Uso restrito e auditado. */
export const prismaSystem = new PrismaClient({ datasourceUrl: env.DATABASE_URL_SYSTEM, log });

export type Tx = Prisma.TransactionClient;

/**
 * Executa o trabalho numa transação com app.tenant_id definido.
 * O Postgres filtra todas as linhas pelo tenant (RLS) — mesmo que uma consulta
 * esqueça o "where tenantId", não há vazamento entre lojas.
 */
export function withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>, timeoutMs = 15_000): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    },
    { timeout: timeoutMs, maxWait: 5_000 },
  );
}

/** Operações entre tenants (login, link público, admin da plataforma). */
export function withSystem<T>(fn: (tx: Tx) => Promise<T>, timeoutMs = 15_000): Promise<T> {
  return prismaSystem.$transaction((tx) => fn(tx), { timeout: timeoutMs, maxWait: 5_000 });
}

export async function disconnectDb() {
  await Promise.allSettled([prisma.$disconnect(), prismaSystem.$disconnect()]);
}
