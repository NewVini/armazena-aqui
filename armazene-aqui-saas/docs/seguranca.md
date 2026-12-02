# Segurança: camadas, onde se configura e roteiros

| Camada | Onde fica | Onde se configura |
|---|---|---|
| Servidor (SSH por chave, ufw, fail2ban, auditd, correções automáticas) | `deploy/hardening/` | `HOST=root@IP bash deploy/harden.sh` |
| Containers (sem privilégio, sem capacidades, imagens atualizadas, lockfile + SBOM em `/app/sbom.json`) | `deploy/docker-compose.vps.yml`, Dockerfiles | deploy |
| Firewall, limites, bloqueio automático, sobrecarga, regras próprias | `apps/api/src/security/` | painel → Defesas |
| Login, 2FA obrigatório por perfil, travas | `auth.routes.ts`, `engine.ts` | painel → Defesas (admin é sempre obrigatório) |
| Isolamento entre lojas | `prisma/rls.sql` | banco |
| Dados (AES-256-GCM) e backup (age) | `lib/vault.ts`, `deploy/backup.sh` | `.env`; chave privada do backup fora do servidor |

## Como a configuração funciona
- Padrão seguro no código; cada mudança vira uma versão no banco (autor, motivo, antes e depois) e vale em até 5 s.
- Regra nova nasce em **observação** ("teria bloqueado"). Pular a observação ou afrouxar a defesa exige código novo do app (step-up).
- **Teste com reversão**: sem confirmar em 2 a 10 min, volta sozinha.
- Banco fora do ar: vale a última configuração boa.

## Durante um ataque
1. Painel → Defesas: leia a frase de situação e abra os IPs mais ativos.
2. "Passar observação para bloqueio" → salvar com teste de 5 min → conferir o site → confirmar.
3. Limites e bloqueio automático em "Bloqueio".
4. Muitos IPs da mesma faixa: bloquear a faixa (`203.0.113.0/24`).
5. Caminho específico sendo explorado: regra própria (patch virtual) até corrigir o código.
6. Conta suspeita: Segurança → Encerrar sessões.

## Fui trancado para fora (não depende do painel)
```sh
ssh root@SERVIDOR; cd /opt/contrato-salvo
# 1) tudo em observação e nenhum IP bloqueado
grep -q ^SECURITY_SAFE_MODE= .env && sed -i 's/^SECURITY_SAFE_MODE=.*/SECURITY_SAFE_MODE=true/' .env || echo SECURITY_SAFE_MODE=true >> .env
docker compose -f docker-compose.yml -f deploy/docker-compose.vps.yml up -d api
# 2) ou só liberar um IP
docker exec -i armazene-aqui-postgres-1 psql -U aq_owner -d armazene -c "UPDATE security_blocks SET \"removedAt\"=now() WHERE target='SEU.IP'"
# 3) perdeu o celular e os códigos: a pessoa volta a escanear no próximo login
docker exec -i armazene-aqui-postgres-1 psql -U aq_owner -d armazene -c "UPDATE users SET \"totpSecret\"=NULL,\"totpEnabledAt\"=NULL,\"recoveryCodes\"='{}' WHERE email='PESSOA'"
```
Depois volte `SECURITY_SAFE_MODE=false`. Sem SSH: console web do provedor.

## Restaurar backup
No computador que guarda a chave privada: `age -d -i backup-age.key db-AAAAMMDD-HHMM.dump.age > db.dump` e `pg_restore -U aq_owner -d armazene --clean db.dump`.

## Testes
- `npm test` (API): regras, falsos positivos em português, ReDoS, configuração.
- `scripts/security-tests.mjs`: bateria de ataques, **só local ou homologação** (recusa produção).
- `scripts/prod-check.mjs`: checagem de produção que só lê.
