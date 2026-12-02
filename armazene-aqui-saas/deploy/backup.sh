#!/usr/bin/env bash
# Backup diário do Contrato Salvo (instalado pelo deploy em /usr/local/bin/contrato-salvo-backup).
# Banco (pg_dump) + storage (selfies, já cifradas pela aplicação). Mantém 14 dias.
#
# Cada arquivo sai cifrado com age (X25519 + ChaCha20-Poly1305) para a chave PÚBLICA em
# /etc/contrato-salvo/backup-age.pub. A chave privada NÃO fica no servidor: quem invadir a máquina
# não consegue abrir os backups. Restaurar (no computador que guarda a chave privada):
#   age -d -i backup-age.key db-AAAAMMDD-HHMM.dump.age > db.dump && pg_restore -d armazene db.dump
# Recomendado: copiar /var/backups/contrato-salvo para fora do servidor (outro provedor) diariamente.
set -euo pipefail
OUT=/var/backups/contrato-salvo
PUB=/etc/contrato-salvo/backup-age.pub
KEEP_DAYS=14
TS=$(date +%Y%m%d-%H%M)
umask 077
mkdir -p "$OUT"

if [ -s "$PUB" ] && command -v age >/dev/null; then
  enc() { age -R "$PUB"; }
  SUF=.age
else
  echo "AVISO: sem chave pública de backup ($PUB); gravando sem cifra extra" >&2
  enc() { cat; }
  SUF=
fi

docker exec armazene-aqui-postgres-1 pg_dump -U aq_owner -d armazene -Fc | enc > "$OUT/db-$TS.dump$SUF"
docker run --rm -v armazene-aqui_miniodata:/data:ro alpine tar czf - -C /data . | enc > "$OUT/storage-$TS.tgz$SUF"
find "$OUT" -type f -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) backup ok: $(du -sh "$OUT" | cut -f1) em $OUT"
