# Contrato Salvo — SaaS para lojistas de iPhone seminovo

Compra de aparelhos de clientes com consulta de IMEI, contrato preenchido automaticamente, assinatura pelo celular do cliente (QR Code + validação facial), base de dados, BI e painel administrativo multi-loja com marca configurável.

## Stack

| Camada | Tecnologia |
|---|---|
| Frontend | React 18 + TypeScript + Vite, TanStack Query, React Router, design system próprio em CSS (tokens) |
| Backend | Node.js 22 + TypeScript, Fastify 5, Zod, Prisma 6 |
| Banco | PostgreSQL 16 com Row Level Security |
| Cache / rate limit | Redis 7 |
| Arquivos | S3 compatível (MinIO no Docker; AWS S3, R2 etc. em produção) |
| Entrega | Docker Compose, nginx com CSP, imagens não-root |

## Estrutura

```
apps/
  api/                      # API REST (Fastify)
    prisma/schema.prisma    # modelo de dados
    prisma/rls.sql          # políticas de isolamento entre lojas
    prisma/seed.ts          # dados de demonstração
    src/
      config/env.ts         # validação das variáveis de ambiente
      lib/                  # crypto, db (withTenant/withSystem), imei, cpf, template, preço, storage, auditoria
      plugins/auth.ts       # JWT, perfis, revogação imediata
      providers/            # consulta de IMEI e biometria (mock + adaptador HTTP)
      services/             # contrato: contexto, renderização, PDF
      modules/              # rotas: auth, imei, catalog, sellers, purchases, contracts,
                            #        templates, public-sign, reports, branding, users, admin
    test/                   # testes de criptografia e regras de negócio
  web/                      # SPA React
    src/lib/                # api (tokens), auth, branding (cores da marca), formatação
    src/components/         # ui (design system), gráficos, layout
    src/pages/              # telas (incl. public/Sign = tela de assinatura do cliente)
docker/postgres/init.sh     # cria os papéis aq_app e aq_system
scripts/generate-env.sh     # gera .env com segredos fortes
SECURITY.md                 # decisões de segurança e LGPD
```

## Subir com Docker

```bash
sh scripts/generate-env.sh > .env
docker compose up -d --build
docker compose --profile seed run --rm seed   # cria admin + loja demo e mostra as senhas
```

Acesse http://localhost:8080. O seed imprime as senhas do admin da plataforma e da loja de demonstração (troca obrigatória não é exigida no seed; mude-as).

## Deploy na VPS (um comando)

```bash
bash deploy/deploy.sh --seed     # primeiro deploy: instala Docker, gera segredos no servidor, sobe tudo e cria a loja demo
bash deploy/deploy.sh            # deploys seguintes: envia o código e recompila sem perder dados
```

- Usa `DEPLOY_HOST` (padrão `root@162.246.17.54`) e `DOMAIN` (padrão `contratosalvo.com`). Exige acesso SSH por chave (instrução no topo do script).
- Caddy na frente com HTTPS automático (Let's Encrypt) e HSTS; só as portas 80/443 ficam abertas. Banco, Redis, storage e API ficam na rede interna do Docker (`deploy/docker-compose.vps.yml`).
- Os segredos (`.env`) são gerados no próprio servidor e nunca saem de lá.
- Backup diário às 03:17 (banco + storage, 14 dias) em `/var/backups/contrato-salvo` (`deploy/backup.sh`). Copie para fora do servidor.

## Testes de segurança

```bash
cd apps/api && npm test                    # unitários, incluindo ataques à criptografia (adulteração, troca de chave, IV repetido)
ADMIN_EMAIL=… ADMIN_PASS=… OWNER_EMAIL=… OWNER_PASS=… ATT_EMAIL=… ATT_PASS=… node scripts/security-tests.mjs
# contra a VPS: BASE=https://contratosalvo.com SEC_SSH=root@IP (mesmas variáveis) node scripts/security-tests.mjs
```

A bateria ataca o sistema rodando (36 cenários): força bruta, IP forjado, ataque distribuído, JWT adulterado, roubo de sessão, IDOR entre lojas, SQL injection, upload malicioso; e confere por dentro que CPF, telefone e endereço não aparecem em claro no banco, no Redis nem nos logs, que todas as selfies no storage estão cifradas e que o Postgres barra leitura, escrita e apagamento entre lojas. Sai com código 1 se algo falhar.

O painel **Plataforma → Segurança** mostra a postura ao vivo, ataques barrados, IPs suspeitos, sessões e eventos, com ações de resposta (bloquear IP, encerrar sessões).

## Desenvolvimento

```bash
docker compose up -d postgres redis minio minio-init
cd apps/api && npm install && npx prisma migrate dev --name init && npm run db:rls && npm run db:seed && npm run dev
cd apps/web && npm install && npm run dev      # http://localhost:5173 (proxy /api -> :3333)
cd apps/api && npm test                        # testes unitários
```

Para a API rodar fora do Docker, preencha no `.env` as URLs comentadas no fim do `.env.example`.

## Fluxo principal

1. **Consulta de IMEI** (`POST /api/imei/check`): valida Luhn, consulta o provedor e registra protocolo. Falha fechada: sem resposta, sem compra.
2. **Compra** (`POST /api/purchases`): numa única transação cria/atualiza o vendedor (dados cifrados), registra a compra, gera o contrato a partir do modelo e devolve o link de assinatura. O link existe só nessa resposta; o banco guarda o hash.
3. **Assinatura** (`/assinar/:token`, público): o cliente revisa, aceita, tira a selfie. O servidor valida a imagem, consulta o provedor de biometria, cifra e guarda a selfie e sela as evidências (hash do texto + hash da selfie + IP + horário).
4. **Contrato** disponível em PDF com página de evidências; trilha de auditoria completa.

## Integrações (Plataforma → Integrações)

- **Cobrança (Mercado Pago)**: assinatura mensal recorrente (preapproval). Cole o Access Token de produção e a chave secreta do webhook; cadastre no Mercado Pago o webhook `https://SEU_DOMINIO/api/public/billing/mercadopago` (evento Planos e assinaturas). A loja assina em Configurações → Assinatura; cada aviso é conferido na API do Mercado Pago antes de ativar a loja ou marcá-la como inadimplente.
- **IMEI**: modo guiado pela base nacional de aparelhos impedidos (Anatel/ABR Telecom), sem custo, com o resultado registrado pelo atendente; ou provedor contratado (API); ou simulação para testes.
- **CPF**: vendedor que já vendeu para a loja tem tudo preenchido; o CEP preenche o endereço (ViaCEP). Para buscar o nome de quem nunca vendeu, configure um provedor pago de consulta de CPF.

## Integrações a contratar

- **IMEI automático**: provedor com acesso à base de aparelhos impedidos, configurado em Integrações (contrato da API em `src/providers/imei.ts`).
- **Biometria facial / prova de vida**: `FACE_PROVIDER=http`. Para prova de vida certificada, use o SDK do provedor na tela `public/Sign.tsx` e envie o `sessionId`; o servidor confirma o resultado direto com o provedor.
- **E-mail** (convites e redefinição de senha): hoje a senha temporária é exibida uma vez na tela; troque por envio de link.

## Antes de ir para produção

- HTTPS obrigatório (o deploy da VPS já faz com Caddy + HSTS).
- Chaves (`DATA_KEYS`, `BLIND_INDEX_KEY`, `JWT_SECRET`) num cofre (AWS KMS/Secrets Manager, Vault) e não em arquivo.
- Usuário S3 dedicado com acesso só ao bucket (não use o root do MinIO) e backups cifrados do Postgres e do bucket.
- Gerar migrations versionadas (`prisma migrate dev`) e commitar a pasta `prisma/migrations`.
- Revisar o modelo de contrato com o jurídico e o fluxo de dados com o encarregado de dados (DPO).
- Pentest e revisão de dependências (`npm audit`) antes do lançamento.
