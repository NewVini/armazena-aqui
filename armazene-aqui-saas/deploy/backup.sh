#!/usr/bin/env bash
# Backup diário do Contrato Salvo (instalado pelo deploy em /usr/local/bin/contrato-salvo-backup).
# Banco (pg_dump) + storage (selfies, já cifradas pela aplicação). Mantém 14 dias.
# Os dados pessoais no dump continuam cifrados com AES-256-GCM: sem o .env (DATA_KEYS) não são legíveis.
# Recomendado: copiar /var/backups/contrato-salvo para fora do servidor (outro provedor) diariamente.
set -euo pipefail
DIR="${DIR:-/opt/contrato-salvo}"
OUT=/var/backups/contrato-salvo
KEEP_DAYS=14
TS=$(date +%Y%m%d-%H%M)
umask 077
mkdir -p "$OUT"

docker exec armazene-aqui-postgres-1 pg_dump -U aq_owner -d armazene -Fc > "$OUT/db-$TS.dump"
docker run --rm -v armazene-aqui_miniodata:/data:ro -v "$OUT":/out alpine tar czf "/out/storage-$TS.tgz" -C /data .
find "$OUT" -type f -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) backup ok: $(du -sh "$OUT" | cut -f1) em $OUT"
