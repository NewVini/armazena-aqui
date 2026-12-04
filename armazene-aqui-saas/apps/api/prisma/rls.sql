-- Row Level Security: isolamento entre lojas no próprio banco.
-- Roda depois das migrations (npm run db:rls). Idempotente.
--
-- Papéis (criados em docker/postgres/init.sh):
--   aq_app     -> usado pela API nas rotas autenticadas. NÃO ignora RLS.
--   aq_system  -> BYPASSRLS. Usado só em login, assinatura pública, admin da plataforma e jobs.
-- A API define app.tenant_id por transação (src/lib/db.ts -> withTenant).

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'branding','tenant_counters','users','sellers','price_entries',
    'imei_checks','purchases','contract_templates','contracts','audit_logs','seller_documents','store_entities'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self ON tenants;
CREATE POLICY tenant_self ON tenants
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Permissões
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aq_app, aq_system;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO aq_app, aq_system;

-- Trilha de auditoria é somente inclusão.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM aq_app, aq_system;

-- Central de defesa: as rotas das lojas (aq_app) não leem nem escrevem; eventos não podem ser alterados.
REVOKE ALL ON security_configs, security_events, security_blocks, subscription_payments, password_resets FROM aq_app;
REVOKE UPDATE, TRUNCATE ON security_events FROM aq_system;
REVOKE DELETE, TRUNCATE ON security_configs, security_blocks FROM aq_system;

-- Modelos da plataforma: as lojas só leem (a API mostra apenas os publicados).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_templates FROM aq_app;

-- Tabela de controle do Prisma não é acessível pela aplicação.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = '_prisma_migrations') THEN
    REVOKE ALL ON _prisma_migrations FROM aq_app, aq_system;
  END IF;
END $$;
