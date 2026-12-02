#!/bin/sh
# Ajustes extras sugeridos pelo Lynis (idempotente): auditoria do kernel, umask 027, /tmp por sessão.
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get install -y -qq auditd libpam-tmpdir apt-listchanges sysstat >/dev/null
systemctl enable --now auditd >/dev/null 2>&1 || true
cat > /etc/audit/rules.d/contrato-salvo.rules <<'R'
# Quem mexe em contas, SSH, sudo, cron, Docker e nos segredos do app fica registrado.
-w /etc/passwd -p wa -k identidade
-w /etc/shadow -p wa -k identidade
-w /etc/group -p wa -k identidade
-w /etc/sudoers -p wa -k sudo
-w /etc/sudoers.d/ -p wa -k sudo
-w /etc/ssh/sshd_config -p wa -k ssh
-w /etc/ssh/sshd_config.d/ -p wa -k ssh
-w /root/.ssh/ -p wa -k ssh
-w /etc/crontab -p wa -k cron
-w /etc/cron.d/ -p wa -k cron
-w /etc/docker/ -p wa -k docker
-w /usr/bin/docker -p x -k docker
-w /opt/contrato-salvo/.env -p rwa -k segredos
-w /etc/contrato-salvo/ -p wa -k backup
R
augenrules --load >/dev/null 2>&1 || true
sed -i -E 's/^#?\s*UMASK\s+.*/UMASK\t\t027/' /etc/login.defs
grep -q '^SHA_CRYPT_MIN_ROUNDS' /etc/login.defs || printf 'SHA_CRYPT_MIN_ROUNDS 500000\nSHA_CRYPT_MAX_ROUNDS 1000000\n' >> /etc/login.defs
sed -i 's/^ENABLED="false"/ENABLED="true"/' /etc/default/sysstat 2>/dev/null || true
echo "extras aplicados"
