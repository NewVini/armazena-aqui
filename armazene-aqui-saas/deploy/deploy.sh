#!/usr/bin/env bash
# Deploy do Contrato Salvo numa VPS: Docker + Caddy (HTTPS automático) + backup diário.
#
#   bash deploy/deploy.sh            # envia o código, recompila e sobe (sem perder dados)
#   bash deploy/deploy.sh --seed     # primeiro deploy: cria os dados de demonstração e mostra as senhas
#   bash deploy/deploy.sh --check    # só a checagem leve de produção (não ataca)
#
# Variáveis: DEPLOY_HOST (root@IP), DOMAIN (contratosalvo.com), DEPLOY_DIR (/opt/contrato-salvo).
# Para a bateria de segurança rodar no fim, exporte ADMIN_EMAIL/ADMIN_PASS, OWNER_EMAIL/OWNER_PASS, ATT_EMAIL/ATT_PASS.
#
# Pré-requisito (uma vez): acesso SSH por chave. No Windows (PowerShell):
#   type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@IP "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"
set -euo pipefail

HOST="${DEPLOY_HOST:-root@162.35.49.26}"
DOMAIN="${DOMAIN:-contratosalvo.com}"
# Endereço extra opcional (ex.: 162-35-49-26.sslip.io) para acessar com HTTPS antes de o DNS do domínio propagar.
ALT_DOMAIN="${ALT_DOMAIN:-}"
DIR="${DEPLOY_DIR:-/opt/contrato-salvo}"
SEED=0
CHECK_ONLY=0
for a in "$@"; do
  case "$a" in
    --seed) SEED=1 ;;
    --check) CHECK_ONLY=1 ;;
    *) echo "Opção desconhecida: $a"; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
ssh_() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new "$HOST" "$@"; }
step() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }

run_check() {
  # Produção: só leitura. A bateria de ataques roda em ambiente local ou de homologação.
  BASE="https://$DOMAIN" node scripts/prod-check.mjs
}

step "Conferindo acesso SSH a $HOST"
if ! ssh_ true 2>/dev/null; then
  echo "Sem acesso por chave a $HOST. Autorize sua chave uma vez (comando no topo deste arquivo) e rode de novo."
  exit 1
fi
[ "$CHECK_ONLY" = 1 ] && { run_check; exit $?; }

step "Preparando o servidor (Docker, swap, pasta)"
ssh_ bash -s <<'REMOTE'
set -e
if ! command -v docker >/dev/null 2>&1; then
  echo "Instalando Docker…"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
# Compilar a API e o front pede ~2 GB; em VPS pequena cria 2 GB de swap (uma vez).
mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [ "$mem" -lt 2000 ] && [ "$(swapon --show | wc -l)" -eq 0 ]; then
  echo "Memória de ${mem} MB: criando swap de 2 GB"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
for p in 80 443; do
  if ss -ltnH "sport = :$p" | grep -q . && ! docker ps --format '{{.Ports}}' | grep -q ":$p->"; then
    echo "A porta $p já está em uso por outro serviço:"; ss -ltnp "sport = :$p"; exit 3
  fi
done
REMOTE

step "Enviando o código para $DIR"
tar czf - --exclude=node_modules --exclude=dist --exclude=.env --exclude='.env.*' --exclude=.local \
  --exclude='*.local.md' --exclude='*.log' --exclude=.git . \
  | ssh_ "mkdir -p '$DIR' && cd '$DIR' && rm -rf apps/*/src apps/*/test apps/api/prisma && tar xzf - --no-same-owner" # apaga o código antigo: arquivo removido aqui some lá

step "Configuração (.env com segredos gerados no próprio servidor)"
ssh_ DOMAIN="$DOMAIN" ALT_DOMAIN="$ALT_DOMAIN" DIR="$DIR" bash -s <<'REMOTE'
set -e
cd "$DIR"
if [ ! -f .env ]; then
  sh scripts/generate-env.sh > .env
  echo "Segredos novos gerados em $DIR/.env (ficam só no servidor)."
fi
grep -q '^DOMAIN=' .env && sed -i "s#^DOMAIN=.*#DOMAIN=$DOMAIN#" .env || echo "DOMAIN=$DOMAIN" >> .env
grep -q '^ALT_DOMAIN=' .env && sed -i "s#^ALT_DOMAIN=.*#ALT_DOMAIN=$ALT_DOMAIN#" .env || echo "ALT_DOMAIN=$ALT_DOMAIN" >> .env
sed -i "s#^PUBLIC_APP_URL=.*#PUBLIC_APP_URL=https://$DOMAIN#" .env
grep -q '^NODE_ENV=' .env || echo 'NODE_ENV=production' >> .env
chmod 600 .env
REMOTE

step "Compilando e subindo (pode levar alguns minutos no primeiro deploy)"
# Imagens base sempre atualizadas (correções de segurança): bancos/proxy com versão principal fixa e build com --pull.
# Falha de compilação interrompe o deploy (a versão que está no ar continua de pé).
ssh_ "bash -s" <<REMOTE_BUILD
set -euo pipefail
cd '$DIR'
C='docker compose -f docker-compose.yml -f deploy/docker-compose.vps.yml'
\$C pull -q postgres redis caddy 2>&1 | tail -3
if ! \$C build --pull > /tmp/cs-build.log 2>&1; then echo 'FALHA NA COMPILAÇÃO:'; tail -25 /tmp/cs-build.log; exit 1; fi
\$C up -d --remove-orphans 2>&1 | grep -vE '^#|^ *\$' | tail -25
\$C exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true
REMOTE_BUILD

step "Aguardando a API responder pelo Caddy"
ok=0
for i in $(seq 1 60); do
  if ssh_ "curl -fsS -k --resolve '$DOMAIN:443:127.0.0.1' 'https://$DOMAIN/api/health' >/dev/null 2>&1"; then ok=1; break; fi
  sleep 3
done
[ "$ok" = 1 ] || { echo "A API não respondeu. Logs:"; ssh_ "cd '$DIR' && docker compose -f docker-compose.yml -f deploy/docker-compose.vps.yml logs --tail 40 api caddy"; exit 1; }
echo "API no ar."

if [ "$SEED" = 1 ]; then
  step "Dados de demonstração"
  ssh_ "cd '$DIR' && docker compose -f docker-compose.yml -f deploy/docker-compose.vps.yml --profile seed run --rm seed 2>&1 | tail -8 | tee .seed-credentials && chmod 600 .seed-credentials"
  echo "(cópia das senhas em $DIR/.seed-credentials, só no servidor — apague depois de anotar)"
fi

step "Backup diário (banco + selfies cifradas, 14 dias)"
ssh_ DIR="$DIR" bash -s <<'REMOTE'
set -e
install -m 700 "$DIR/deploy/backup.sh" /usr/local/bin/contrato-salvo-backup
echo "17 3 * * * root DIR=$DIR /usr/local/bin/contrato-salvo-backup >> /var/log/contrato-salvo-backup.log 2>&1" > /etc/cron.d/contrato-salvo-backup
chmod 644 /etc/cron.d/contrato-salvo-backup
echo "Agendado para 03:17 todo dia em /var/backups/contrato-salvo"
REMOTE

step "Certificado HTTPS"
if curl -fsS --max-time 10 "https://$DOMAIN/api/health" >/dev/null 2>&1; then
  echo "https://$DOMAIN no ar com certificado válido."
else
  echo "O certificado ainda está sendo emitido (o DNS precisa apontar para o servidor). Tente https://$DOMAIN em alguns minutos."
fi

run_check
