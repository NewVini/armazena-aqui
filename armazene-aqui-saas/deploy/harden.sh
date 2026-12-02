#!/usr/bin/env bash
# Endurece uma VPS Ubuntu nova (rodar do seu computador, com a chave SSH já autorizada no root):
#   HOST=root@IP bash deploy/harden.sh
# SSH só com chave (sem senha), firewall (22/80/443), fail2ban com banimento crescente, kernel/rede
# endurecidos, correções de segurança automáticas (reinício às 04:40 se o kernel pedir) e Lynis.
# Rede de segurança: se a conexão nova falhar, em 3 min o servidor desfaz SSH e firewall sozinho.
set -euo pipefail
HOST="${HOST:?defina HOST=root@IP}"
DIR="$(cd "$(dirname "$0")" && pwd)/hardening"
ssh_() { ssh -o BatchMode=yes -o ConnectTimeout=15 "$HOST" "$@"; }

tar czf - -C "$DIR" . | ssh_ 'set -e; export DEBIAN_FRONTEND=noninteractive
mkdir -p /root/harden && tar xzf - -C /root/harden && cd /root/harden
apt-get update -qq && apt-get install -y -qq ufw fail2ban lynis age unattended-upgrades >/dev/null
systemd-run --unit=cs-rollback --on-active=180 /bin/sh -c "rm -f /etc/ssh/sshd_config.d/00-contrato-salvo.conf; ufw --force disable; systemctl restart ssh" >/dev/null
install -m 600 sshd-00-contrato-salvo.conf /etc/ssh/sshd_config.d/00-contrato-salvo.conf
sshd -t && systemctl restart ssh
ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
for r in 22/tcp 80/tcp 443/tcp 443/udp; do ufw allow $r >/dev/null; done
ufw --force enable >/dev/null
install -m 644 fail2ban-jail.local /etc/fail2ban/jail.local; touch /var/log/fail2ban.log; systemctl enable --now fail2ban >/dev/null 2>&1; systemctl restart fail2ban
install -m 644 sysctl-99-contrato-salvo.conf /etc/sysctl.d/99-contrato-salvo.conf; sysctl -q --system >/dev/null 2>&1 || true
install -m 644 apt-52-contrato-salvo /etc/apt/apt.conf.d/52contrato-salvo; systemctl enable --now unattended-upgrades >/dev/null 2>&1 || true
echo "aplicado; confirmando acesso..."'
ssh_ 'systemctl stop cs-rollback.timer && echo "acesso por chave confirmado; rollback desarmado"'
ssh_ 'unattended-upgrade || true; lynis audit system --quick --no-colors 2>/dev/null | grep "Hardening index"'
ssh_ 'sh /root/harden/extra.sh'
