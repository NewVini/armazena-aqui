#!/bin/sh
set -e
# Migrations rodam com o usuário dono do schema (MIGRATION_DATABASE_URL); a API usa aq_app/aq_system.
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  if [ -d prisma/migrations ] && [ "$(ls -A prisma/migrations 2>/dev/null)" ]; then
    ./node_modules/.bin/prisma migrate deploy
  else
    echo "Sem pasta de migrations: aplicando schema com db push (use 'prisma migrate dev' para gerar migrations versionadas)."
    ./node_modules/.bin/prisma db push --skip-generate
  fi
  ./node_modules/.bin/prisma db execute --file prisma/rls.sql --url "$MIGRATION_DATABASE_URL"
fi
exec "$@"
