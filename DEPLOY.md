# Deploy gratuito, automático pelo GitHub

Cada push na `main` roda `.github/workflows/deploy.yml`:
testes → migrations (Neon) → deploy do edge (Cloudflare) → secrets do edge.
O painel (Render) atualiza sozinho pelo `render.yaml`.
Se qualquer teste falhar, nada vai ao ar. Pull requests só rodam os testes.

## 1. Contas (todas com plano gratuito)

| Serviço | Para quê |
|---|---|
| Cloudflare | edge (Worker), KV, fila |
| Upstash | Redis do ledger |
| Neon | Postgres do painel |
| Render | painel (Next.js) |

## 2. Cloudflare

1. Crie um API Token (My Profile > API Tokens > Edit Cloudflare Workers). Dê também permissão de **Workers KV Storage: Edit** e **Queues: Edit**.
2. Anote o Account ID.
3. Primeiro deploy cria o KV e a fila. O id do KV aparece em Workers & Pages > KV; ele vai em `CF_KV_NAMESPACE_ID` do painel.

## 3. Secrets e variáveis do GitHub

Repositório > Settings > Secrets and variables > Actions.

**Secrets**

| Nome | Valor |
|---|---|
| `CLOUDFLARE_API_TOKEN` | token do passo 2 |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID |
| `DATABASE_URL` | string de conexão do Neon (com `sslmode=require`) |
| `UPSTASH_REDIS_REST_URL` | REST URL do Upstash |
| `UPSTASH_REDIS_REST_TOKEN` | REST token do Upstash |
| `INGEST_TOKEN` | `openssl rand -hex 32` (o mesmo no painel) |

**Variables**

| Nome | Valor |
|---|---|
| `INGEST_URL` | `https://<painel>.onrender.com/api/ingest` |
| `ORIGIN_URL` | origem para proxy (pode ficar vazio) |

## 4. Painel no Render

Render > New > Blueprint > escolha este repositório. Preencha as variáveis pedidas:
`DATABASE_URL`, `TOTP_ENC_KEY` (`openssl rand -base64 32`), `EDGE_URL`, `INGEST_TOKEN`,
`CF_ACCOUNT_ID`, `CF_KV_NAMESPACE_ID`, `CF_API_TOKEN`.
Depois crie o admin (uma vez), no Shell do serviço: `npm run create-admin -w apps/panel`.

## 5. Ligar domínios ao edge (pelo painel, sem Claude)

Painel > Domínios > Adicionar. O painel grava o domínio e cria sozinho a rota `dominio/*` → Worker
`desvio-edge` pela API da Cloudflare. Remover o domínio apaga a rota (só a que aponta para o nosso Worker).
Depois de adicionar, clique em Publicar para o edge reconhecer o domínio.

Requisitos:
- o domínio (ou o domínio pai, no caso de subdomínio) está na sua conta Cloudflare, com proxy ligado (nuvem laranja);
- `CF_API_TOKEN` no painel (Render) com **Zone: Read** e **Workers Routes: Edit**, além das permissões do passo 2;
- deixe `ORIGIN_URL` vazio: o edge repassa a visita para a origem do próprio domínio.

Se o token faltar permissão ou o domínio não estiver na conta, o painel avisa e o domínio fica salvo sem rota.

## 6. Limites do plano gratuito (confira os valores atuais)

- Worker free tem teto diário de requisições; passou, o edge para de decidir.
- Render free dorme quando ocioso: o primeiro acesso ao painel demora.
- Neon e Upstash free têm cotas mensais.

## Não verificado

Nada disto rodou em conta real. O workflow e o `render.yaml` não foram executados;
só o gate local (typecheck, testes, e2e) e `wrangler deploy --dry-run`.
A criação de rotas pelo painel foi testada só com uma Cloudflare falsa nos testes (`apps/panel/test/cf-routes.test.ts`).
O primeiro deploy deve achar ajustes.
