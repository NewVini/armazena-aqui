#!/bin/sh
# Gera um .env com segredos aleatórios fortes. Uso: sh scripts/generate-env.sh > .env
set -e
r() { openssl rand -hex "$1"; }
b64() { openssl rand -base64 32; }
cat <<EOF
# Gerado em $(date -u +%Y-%m-%dT%H:%MZ). NÃO versione este arquivo.
NODE_ENV=production
PUBLIC_APP_URL=http://localhost:8080

POSTGRES_PASSWORD=$(r 24)
APP_DB_PASSWORD=$(r 24)
SYSTEM_DB_PASSWORD=$(r 24)
REDIS_PASSWORD=$(r 24)
MINIO_ROOT_USER=aq$(r 6)
MINIO_ROOT_PASSWORD=$(r 24)

JWT_SECRET=$(r 48)
# Chaves de criptografia de dados pessoais (AES-256). Para rotacionar: adicione v2 e mude DATA_KEY_ACTIVE.
DATA_KEYS=v1:$(b64)
DATA_KEY_ACTIVE=v1
BLIND_INDEX_KEY=$(r 32)

# Provedores (mock = simulação para desenvolvimento)
IMEI_PROVIDER=mock
IMEI_PROVIDER_URL=
IMEI_PROVIDER_TOKEN=
FACE_PROVIDER=mock
FACE_PROVIDER_URL=
FACE_PROVIDER_TOKEN=
EOF
