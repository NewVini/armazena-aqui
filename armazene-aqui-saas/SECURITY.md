# Segurança e LGPD

## Isolamento entre lojas (multi-tenant)

- Toda tabela de loja tem `tenant_id` e **Row Level Security** forçada (`prisma/rls.sql`).
- A API conecta com o papel `aq_app` (sem BYPASSRLS) e define `app.tenant_id` em cada transação (`withTenant`). Se uma consulta esquecer o filtro, o próprio Postgres impede o vazamento.
- O papel `aq_system` (BYPASSRLS) só é usado em: login, refresh de sessão, link público de assinatura, logo público e painel da plataforma.
- As rotas ainda filtram por `tenantId` explicitamente (defesa em camadas).

## Dados pessoais

| Dado | Proteção |
|---|---|
| CPF, RG, telefone, e-mail, endereço | AES-256-GCM na aplicação, AAD amarrada a loja + campo, chaves versionadas |
| Busca por CPF | Índice cego HMAC-SHA256 com escopo por loja (o CPF não fica em claro nem é correlacionável entre lojas) |
| CPF em listas, CSV e telas gerais | Mascarado (`***.***.789-01`) |
| Texto do contrato | Cifrado (contém dados pessoais); SHA-256 guardado para integridade |
| Selfie | Recodificada (sem EXIF/GPS), cifrada antes de ir ao storage, servida só autenticada e sem cache |
| Senhas | Argon2id (parâmetros OWASP), rehash automático, comparação em tempo constante contra e-mail inexistente |

Toda visualização de dados completos do vendedor, da selfie, do PDF e toda exportação gera registro na auditoria.
A trilha de auditoria é somente inclusão: `UPDATE/DELETE` revogados no banco.

## Autenticação e sessão

- Access token JWT HS256 de 15 min, guardado **só em memória** no navegador.
- Refresh token aleatório (384 bits) em cookie `httpOnly`, `Secure`, `SameSite=Strict`, `path=/api/auth`; o banco guarda só o hash.
- Rotação a cada uso com **detecção de reuso**: um token reapresentado revoga a família inteira.
- Desativar usuário ou mudar perfil revoga sessões e bloqueia tokens vigentes na hora (Redis).
- Troca de senha encerra as outras sessões. Senha temporária exige troca no primeiro acesso.
- Perfis hierárquicos (Atendente < Gerente < Proprietário < Admin da plataforma); ninguém cria ou eleva perfil acima do próprio.

## Assinatura pelo cliente

- Token de 256 bits no link; o banco guarda o SHA-256; o token é removido dos logs.
- Link expira (24 h por padrão), limite de tentativas de validação facial e rate limit por token + IP.
- Imagem validada pelo conteúdo (magic bytes), limite de tamanho e de pixels, recodificada.
- Assinatura atômica (`updateMany ... where status = PENDING`) impede assinatura dupla.
- Evidências seladas: `evidenceSha256 = SHA-256(hash do texto | hash da selfie | horário | IP | user-agent | provedor | score)`.

## Defesas ativas contra ataques

- **IP real não pode ser forjado**: o nginx só aceita `X-Forwarded-For` vindo da rede interna (Caddy/cloudflared/Docker) e repassa um único IP; a API confia em um salto só (`TRUST_PROXY=1`). Antes, `TRUST_PROXY=true` deixava burlar o limite de login com um cabeçalho falso.
- **Força bruta**: 8 tentativas a cada 15 min por IP + conta (o limite roda depois de ler o corpo, então erros de uma conta não travam colegas na mesma rede).
- **Ataque distribuído**: a conta trava 15 min após 10 erros seguidos vindos de qualquer IP. Vale também para e-mail inexistente, então a resposta não revela quais contas existem.
- **Bloqueio automático de IP**: 30 erros de login em 1 h bloqueiam o IP por 1 h em todo o sistema (403). O admin bloqueia e desbloqueia IPs pelo painel.
- **Roubo de sessão**: refresh token já trocado e reapresentado revoga a família inteira e **corta na hora** os tokens de acesso já emitidos (sem esperar os 15 min). Token encerrado por logout só recebe 401 (sem falso alarme).
- **Encerrar sessões** de um usuário pelo painel: refresh tokens revogados e tokens de acesso invalidados no mesmo instante.
- Eventos de alto volume (429, acessos bloqueados) ficam em contadores no Redis, não na auditoria, para um ataque não encher o banco.

## Logs sem dados pessoais

- API: URLs registradas sem valores de busca (`q=[filtrado]`), com CPF no caminho (`/by-cpf/:cpf`) e token de assinatura (`/public/sign/:token`) mascarados (`src/lib/scrub.ts`).
- nginx: log de acesso sem query string e com `/assinar/:token`, `/api/public/sign/:token` e `/by-cpf/:cpf` mascarados; log de erro em nível `error` (o aviso de upload grande trazia a URL com o token).

## Central de segurança (Plataforma → Segurança)

Postura verificada ao vivo (RLS forçada nas 11 tabelas, papel da API sem bypass, auditoria imutável, formato cifrado de todos os campos sensíveis, amostra das selfies no storage, hashes de senha/token/CPF, evidência selada dos contratos, HTTPS, proxy, defesas de força bruta, provedores). Mostra ataques barrados, logins com erro, contas travadas, IPs suspeitos e bloqueados, contas mais visadas, sessões ativas e a trilha de eventos de segurança, com ações de resposta a incidente. Toda ação do painel é auditada.

## Testes

- `apps/api/test/crypto.test.ts`: ataques à cifra (tag/IV adulterados, troca da versão da chave, payload truncado, blob binário adulterado, 20 mil cifragens sem repetir IV, índice cego sem a chave).
- `scripts/security-tests.mjs`: 36 ataques contra o sistema rodando, incluindo verificação por dentro do banco, do Redis, do storage e dos logs. Ver README.

## Camada HTTP

- Validação de toda entrada com Zod; limites de corpo e de upload.
- Helmet na API; CSP restritiva, `frame-ancestors 'none'`, `nosniff`, `no-referrer` e Permissions-Policy no nginx.
- Rate limit global e por rota sensível (login, refresh, IMEI, assinatura) com Redis.
- Erros internos não vazam detalhes (retornam `requestId` para suporte).
- CSV com proteção contra injeção de fórmula.
- Containers rodando como usuário não-root.

## Performance

- Índices compostos por `tenant_id` nas consultas quentes; paginação em todas as listas.
- Cache Redis de 60 s nos relatórios, invalidado a cada compra, assinatura ou cancelamento; cache de 10 min no resultado conclusivo de IMEI.
- Agregações feitas no banco (`groupBy`, `date_trunc`), não na aplicação.
- Compressão Brotli/Gzip; assets com hash e cache imutável; code splitting por tela; TanStack Query com cache e busca com debounce.

## Pendências recomendadas antes de produção

- Cofre de chaves (KMS) com envelope encryption e job de recifragem ao rotacionar (`needsReencrypt`).
- 2FA (TOTP) para Proprietário e Admin da plataforma (aparece como "Atenção" no painel até existir).
- Cópia diária dos backups para fora do servidor (outro provedor).
- Nome do vendedor fica legível no banco para permitir busca por nome; avaliar cifrar com índice cego por prefixo.
- Política de retenção e anonimização (definir prazos com o jurídico; contratos podem ter prazo legal de guarda).
- Monitoramento (logs centralizados, alertas para `auth.refresh_reuse_detected` e `imei.blocked_detected`).
- Pentest externo.
