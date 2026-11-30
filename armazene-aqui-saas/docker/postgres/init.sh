#!/bin/sh
# Cria os papéis da aplicação na primeira inicialização do banco.
#   aq_owner  (POSTGRES_USER) -> dono do schema, só para migrations
#   aq_app    -> API, sujeito a Row Level Security
#   aq_system -> BYPASSRLS, só para login, link público de assinatura e admin da plataforma
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE ROLE aq_app LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  CREATE ROLE aq_system LOGIN PASSWORD '${SYSTEM_DB_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
  REVOKE ALL ON DATABASE "${POSTGRES_DB}" FROM PUBLIC;
  GRANT CONNECT ON DATABASE "${POSTGRES_DB}" TO aq_app, aq_system;
  GRANT USAGE ON SCHEMA public TO aq_app, aq_system;
  ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aq_app, aq_system;
  ALTER DEFAULT PRIVILEGES FOR ROLE "${POSTGRES_USER}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO aq_app, aq_system;
  ALTER ROLE aq_app SET statement_timeout = '15s';
  ALTER ROLE aq_app SET idle_in_transaction_session_timeout = '30s';
EOSQL
