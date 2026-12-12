# Desvio

Roteador de sessão na borda para campanhas de direct response, com **recuperação de tráfego
copiado**. Quando alguém copia sua landing page e manda tráfego para a cópia, o Desvio devolve
uma fração desses visitantes ao seu domínio, preservando a atribuição da campanha.

## O que ele faz (fase 1)

| Problema | Mecanismo |
|---|---|
| Cópia da página que ainda aponta para o seu edge (proxy/CNAME) | O edge vê um `Host` fora da sua lista e aloca por **retorno de fingerprint**: 1º hit completo, do 2º em diante entra a alocação, com bucket estável e teto por hora. Resposta: `302`. |
| Cópia só em HTML (sem edge) | Um **snippet de ~1,1 KB** inline na página. Fora dos seus domínios ele avisa o edge (`POST /o`) e, a partir do 2º carregamento, redireciona a fração `PCT`. |
| Crawlers de IA e ferramentas | Crawler de IA identificado e score alto (≥ 85, `SAFE_SCORE`) recebem a **página segura** (302 para `safe_url`), já no 1º hit; score médio (70 a 84) só leva rate limit (429). Sem `safe_url` no domínio: `COMPLETA` com `reason: safe_unavailable` (nunca 403, nunca 404). |

O resultado de conteúdo tem **três saídas**: `COMPLETA`, `ENCAMINHAR` e `REDUZIDA`. A alocação só decide
`COMPLETA` e `ENCAMINHAR`; `REDUZIDA` = **página segura**: um `302` para a `safe_url` do domínio (sem teto, sem `rcid`, sem 429). Sai de: crawler de IA
(política `block`), score ≥ 85, regra com essa ação e `?__v=2`. **Ordem fixa, curto-circuito no primeiro match:** (1) crawler de IA → `REDUZIDA`;
(2) allowlist de plataforma de anúncio → **`COMPLETA`**; (3) allowlist própria e de cliente → `COMPLETA`; (4) score ≥ 85 → `REDUZIDA`
(1º hit); (5) regra; (6) alocação (só clone, só retorno); (7) fallback `COMPLETA`. Regra nunca sobrepõe 1 a 4. A variante por query (`?param=value`)
e a busca/re-serviço da página pelo edge **não existem mais**.

**Domínio `safe` e página segura:** `domains.kind` ∈ `own` | `safe` (padrão `own`). Host `safe` vai em `safeHosts`, **nunca** em `ownHosts` (nem por sufixo, nos dois sentidos: `ConfigError`). Quem chega num host `safe` recebe a página do host e o edge **não decide nada** (sem regra, alocação, score, política nem linha de decisão); `parseBeacon` rejeita beacon de host `safe` (`safe_host`). `domains.safe_url` (antes `decoy_url`; só em domínio `own`) é a página segura do domínio: https e **o host dela tem que ser `safe`** (violação = `ConfigError` na carga do edge e bloqueio no publish; o painel também recusa ao salvar). Em REDUZIDA o edge responde `302` para essa URL (não a busca nem a re-serve); host que não é próprio (cópia) usa a página segura do domínio da `recoveryUrl`. Sem página segura: `COMPLETA` com `safe_unavailable`. O painel só grava depois de abrir as duas páginas e recusar HTML idêntico (só https público). `recoveryUrl` segue exigindo host `own`. O código das cópias (snippet) também ignora hosts `safe`.

**Visão de teste (`__v`):** em host PRÓPRIO, `?__v=1` força a página completa e `?__v=2` a REDUZIDA (302 para a página segura; sem ela, completa), ignorando as regras; `reason: preview`. Não vale em clone. Plataformas e crawlers de IA saem antes. O edge remove `__v` antes da origem. **Qualquer pessoa que souber o parâmetro o usa** (ex.: um espião pode pedir `__v=1` para escapar de uma regra; **não** escapa da segurança por score, que vem antes); não é um segredo.

**Escopo por caminho:** `rule.scope` (opcional, `/…`, sem query, até 128) limita a regra ao caminho e ao que está abaixo dele, com fronteira de segmento (`/oferta` cobre `/oferta/x`, não `/oferta2`). Vale em own e clone. Escopo inválido descarta só aquela regra, com aviso.

**Ação de regra `REDIRECIONAR`** (roteamento escolhido pelo operador): a regra carrega o próprio destino (`target`, https). Sai como
302 para esse destino com os parâmetros de campanha (sem `rcid`) e o contador de saltos `dvr=n`. A recuperação (`ENCAMINHAR`) também
soma 1 (`dvr` vai antes do `rcid`, que segue sendo o último parâmetro). Com `dvr >= 2` nenhuma regra `REDIRECIONAR` vale mais (anti-laço),
e destino igual à própria página não redireciona (`rule:<id>:same_page`). O edge tira o `dvr` da requisição antes de falar com a origem. No log é uma decisão `ENCAMINHAR` (o banco exige rcid e location nela), com `reason: rule`. Vale também no próprio site e
no 1º hit em origem own; em clone segue a regra de sempre (só no retorno). Não usa a página de recuperação, o teto por hora nem a
pausa da alocação. Plataformas de anúncio e crawlers de IA saem antes das regras e nunca são redirecionados.

### Invariantes que o código garante (e os testes fixam)

- **Plataformas de anúncio sempre recebem a página completa**: Facebook/Meta, Google (AdsBot,
  Mediapartners, Googlebot), Bing, TikTok e Bytespider estão numa lista fixa no código
  (`packages/core/src/allowlist.ts`) que o painel não edita. Elas não passam por score, rate
  limit nem alocação.
- Crawler de IA é tratado **antes** da allowlist (vai para a página segura), mas UA de plataforma nunca é tratado por nome como IA.
- **Plataforma de anúncio nunca recebe a página segura**, nem por regra, nem por score, nem por `__v`: o passo 2 devolve sempre `COMPLETA`. Não há opção para mudar isso.
- O referer da biblioteca de anúncios **sozinho não isenta ninguém** (é o clique humano de quem achou
  o anúncio): só vale junto de UA de crawler ou ASN da Meta.
- 1º hit de **humano** (score < 85) é sempre `COMPLETA`; ferramenta detectada recebe a página segura já no 1º hit. Exceção: a **primeira carga** no clone nunca redireciona
  (marcador `localStorage` de 24 h, só o instante, nunca a decisão).
- Todo redirect leva `utm_source`, `utm_campaign`, `fbclid`, `gclid`, `ttclid` e um `rcid` próprio.
- Falha do ledger (Redis) **abre** para `COMPLETA`; só `LedgerError` faz isso, qualquer outro erro é bug e propaga.
- Toda decisão é reproduzível a partir do log (`replay`), com `inputHash` contra adulteração ingênua.
- Redirect por JavaScript existe **só no clone** (não há edge lá). No seu domínio é sempre `302`.

## Arquitetura

```
                       ┌──────────────────────────────────────────┐
 visitante ──────────▶ │ apps/edge  (Cloudflare Worker, ~18 KB)   │
 (domínio próprio       │  config  ◀── KV (snapshot publicado)     │
  ou clone proxied)     │  ledger  ◀─▶ Upstash Redis (SET NX, INCR)│
                       │  decide() ─▶ 302 | origem | 403 | 429    │
                       │  POST /o  ◀── snippet do clone           │
                       └───────────────┬──────────────────────────┘
                                       │ fila `desvio-log` (consumida pelo próprio Worker)
                                       ▼ POST /api/ingest (Bearer INGEST_TOKEN, lotes idempotentes)
 packages/db (Postgres) ◀── ingest ── apps/panel (Next.js): login + 2FA, usuários,
   decision_log / beacon_log           auditoria com diff, publica o snapshot no KV
```

| Pasta | Papel |
|---|---|
| `packages/core` | Motor puro, sem I/O: normalização de UA+Client Hints, fingerprint, allowlist, score, alocação, pipeline, replay, avaliador de regras. |
| `packages/snippet` | Fonte e build do domain lock (esbuild, teto de 1250 bytes). |
| `packages/db` | Migrations versionadas (9), runner, auditoria com diff, configuração, publicação, ingestão de log, consultas. |
| `apps/edge` | Worker: handler, adapters (Upstash, KV, fila), proxy para a origem. |
| `apps/panel` | Painel Next.js (App Router): visão geral, alocação, regras, domínios e snippet, log ao vivo, agentes, config, publicação, auditoria, usuários e conta. Recebe o log do edge em `/api/ingest`. |

Decisão do pipeline, ordem fixa e curto-circuito no primeiro match:
`normalize → fingerprint → política(bloqueio de IA) → allowlist → score/rate limit → alocação`.

## Rodando localmente

Requisitos: Node 22 e npm. Sem Docker, o Postgres de desenvolvimento é um binário embutido via npm.

```bash
npm install

# 1) Postgres de dev (persistente em apps/panel/.devdb), com migrations e seed
npm run dev:db -w apps/panel          # deixe rodando; imprime a DATABASE_URL

# 2) variáveis do painel
cat > apps/panel/.env.local <<EOF
DATABASE_URL=postgres://postgres:desvio-dev@127.0.0.1:54330/desvio
TOTP_ENC_KEY=$(openssl rand -base64 32)
EDGE_URL=https://edge.exemplo.com
EOF

# 3) primeiro administrador (a senha gerada aparece UMA vez; o 2FA é ativado no primeiro login)
DATABASE_URL=postgres://postgres:desvio-dev@127.0.0.1:54330/desvio ADMIN_EMAIL=voce@exemplo.com \
  npm run create-admin -w apps/panel

# 4) painel em http://localhost:3100
npm run dev -w apps/panel

# opcional: tráfego sintético para ver as telas com dados
DATABASE_URL=… npm run dev:log -w apps/panel
```

Com Docker: `docker compose up -d` sobe Postgres, Redis e um emulador da API REST do Upstash
(ver o aviso no próprio arquivo: não foi executado onde foi escrito).

## Testes

```bash
npm test                        # suíte inteira (PGlite): core, edge, snippet, db, painel
npm run typecheck               # tsc strict nos cinco pacotes
npm run test:pg -w packages/db  # a suíte do db contra Postgres 17 REAL (binário embutido)
npm run smoke:pg -w packages/db # migrate e seed de verdade contra um Postgres descartável
npm run e2e -w apps/edge        # o edge no runtime REAL do Cloudflare (workerd via wrangler dev), com mocks locais
npm run build                   # bundle do edge (limite 200 KB) e build do painel
```

## Configuração

Ver `.env.example`. Resumo:

- **Painel**: `DATABASE_URL`, `TOTP_ENC_KEY` (32 bytes base64; trocar invalida os 2FA), `EDGE_URL`,
  `INGEST_TOKEN` (32+ caracteres; sem ele `/api/ingest` responde 503) e `CF_ACCOUNT_ID` /
  `CF_KV_NAMESPACE_ID` / `CF_API_TOKEN` para publicar no KV.
- **Edge** (`apps/edge/wrangler.toml`): bindings `CONFIG` (KV) e `LOG_QUEUE` (produtor e consumidor);
  `INGEST_URL` (var); secrets `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` e `INGEST_TOKEN`
  (o mesmo do painel); opcional `ORIGIN_URL`.

## Subindo para produção

1. Postgres (Neon/Supabase): `DATABASE_URL=… npm run migrate -w packages/db`.
2. Cloudflare: criar o KV e a fila, preencher os ids no `wrangler.toml`, `wrangler secret put` do Upstash,
   `npm run deploy -w apps/edge`.
3. Painel: build e deploy do Next (`npm run build -w apps/panel`) com as variáveis acima; criar o admin.
4. No painel: cadastrar os domínios, definir o destino de recuperação, **publicar** e instalar o snippet.
5. Agendar `select purge_logs();` (retenção configurável em Config).

## Limites e pendências conhecidos

**O que foi exercitado de verdade e o que não foi**

- O edge rodou no **workerd real** (`npm run e2e -w apps/edge`): respostas, 302 com atribuição, 403/429, `/o`, e a
  entrega do log pela fila ao painel e ao Postgres (verificado também contra o painel real).
- **Nunca rodou numa conta Cloudflare nem contra um Upstash real.** O Redis do e2e é um mock meu que só entende
  `SET NX EX`, `INCR` e `EXPIRE NX`; a publicação no KV (`apps/panel/src/lib/kv.ts`) e o `wrangler deploy` nunca foram executados.
- O `docker-compose.yml` não foi executado (não havia Docker).
- Arrastar regras com o mouse nunca foi exercitado numa sessão real (a automação não dispara os eventos de drag);
  a lógica de soltar foi testada com eventos sintéticos, e há botões ↑/↓ como alternativa (teclado e touch).

**Funcionalidade que falta**

- **Regras** (semântica fechada): criadas, ordenadas, testadas por dry-run e, depois de ativas e **publicadas**,
  aplicadas no edge. Ordem do pipeline: `normalize → fingerprint → bloqueio de IA → allowlist → score → regras → rate → alocação`.
  - A primeira regra ativa que casa decide (COMPLETA ou ENCAMINHAR, `reason: rule`, id em `obs.ruleId`).
  - **Origem clone:** só no **retorno** do fingerprint (o 1º hit é sempre COMPLETA: protege a impressão do comprador do clone).
  - **Origem own (próprio site, inclusive o host de recuperação):** a regra vale também no **1º hit**, sem tocar o ledger.
    É no site original que o espião chega; o preview de plataforma já saiu antes, pela allowlist e pelo ASN. Sem regra que
    case, own segue COMPLETA `own_host`. ENCAMINHAR em own não tem destino: vira COMPLETA `rule:<id>:own` e não consome o teto.
    Em own `rateLimitApplied` é sempre `false`: o próprio site nunca leva 429.
  - Regra que casa **isenta do 429**: o veredito `policy` fica como foi calculado e o registro marca `rateLimitApplied: false`.
  - **Prioridade e teto.** A regra roda ANTES da alocação por bucket e a regra ENCAMINHAR consome o MESMO teto por hora.
    Uma regra ampla que encaminha muito tem prioridade e pode esgotar o `hourlyCap`: a alocação por bucket passa a
    encontrar `hourly_cap` e zera. Regra COMPLETA nunca consome vaga. Regra larga demais = alocação por bucket
    praticamente desligada; confira o dry-run antes de ativar.
  - Regra ENCAMINHAR degrada para COMPLETA quando a alocação está pausada (`alloc_paused`), quando não há `recoveryUrl`
    https utilizável (`no_destination`) e quando estoura o `hourlyCap` (`hourly_cap`; o contador é o mesmo da alocação
    por bucket). O bucket é ignorado pela regra.
  - Condição: uma folha, ou UM grupo `all`/`any` de 2 a 20 folhas (grupo dentro de grupo, grupo de 1 item e objeto
    que mistura `all`, `any` e campo são recusados). Operadores por campo: `country` (eq, neq, in, contains,
    exists, missing), `asn` (eq, neq, in, gt, gte, lt, lte, exists, missing), `host` e `path` (eq, neq, in, contains),
    `score` (eq, neq, in, gt, gte, lt, lte). `exists`/`missing` só onde o campo pode faltar. Texto só em campo de
    texto, número só em campo numérico.
  - Campos da condição: `country`, `asn`, `host`, `path`, `score`. `neq` exige o campo presente (request sem país nunca
    casa `neq BR`); para "ausente ou diferente" use `any: [missing, neq]`. `exists` e `missing` não levam valor.
  - **Remover um campo da lista bloqueia a publicação das regras ativas que o usam** (`regra ativa inválida`): o painel
    é estrito. No edge, regra malformada é descartada sozinha, com aviso. A tela Regras mostra quantas regras do
    snapshot ativo o parser do edge carrega e quantas descarta, com o motivo (calculado sobre o snapshot publicado,
    não confirma o que um edge real carregou).
- **Fase 2 (feita: variante, regra REDUZIDA, alocação por origem)**
  - **Variante por query: REMOVIDA.** Substituída pela página segura (302 para `safe_url`); a chave `variant` e a migration 017 apagam o que restava. Registros antigos com `variant_unavailable` seguem legíveis no log.
  - **Quem nunca recebe REDUZIDA:** 1º hit no clone, plataformas de anúncio,
    allowlist e crawler de IA (todos decididos antes das regras). Pausar a alocação só afeta ENCAMINHAR. REDUZIDA não
    consome o teto por hora e **não conta em "Recuperados"** (sem rcid).
  - **Origem do tráfego** (`meta`, `google`, `tiktok`, `outros`, por `fbclid`/`gclid`/`ttclid`/`utm_source`, nessa ordem):
    campo `origin` das regras e percentual por origem na alocação (vale o **menor** entre global e origem). O teto por
    hora continua um só para o clone.
  - **Fora desta rodada:** política que produza REDUZIDA (só regra produz) e proteção do preview (só faria sentido
    com preview servido por proxy; pelo ASN da Meta o preview já é allowlist e recebe a página completa).
- Login: bloqueio por usuário (5 falhas, 15 min); **não há limite por IP** nem recuperação de senha por e-mail
  (um administrador reseta a senha na tela Usuários).
- **O seed é fixture.** Ele usa `https://meusite.com.br/` como `recoveryUrl`, o mesmo host da página. Em
  produção use um domínio de recuperação SEPARADO da página principal (senão quem investiga liga os dois
  pontos). Ele ainda precisa estar cadastrado como domínio próprio no painel: a config recusa (`ConfigError`)
  um `recoveryUrl` cujo host não esteja em `ownHosts`.
- O usuário `seed@desvio.local` (só de desenvolvimento) aparece na lista de usuários e aceita "Resetar senha".

**Operação e segurança**

- `npm audit`: 0 vulnerabilidades em dependências de produção; restam 6 em ferramentas de desenvolvimento (vitest 2 e
  seus esbuild/tinypool). O upgrade do vitest não resolve no npm (conflito de dependências) e ficou para depois.
- O snippet pode ser removido de uma cópia por quem a faz; ele só recupera cópias não limpas. O `PCT` vai embutido:
  cópias antigas mantêm o valor da época. **Há uma porcentagem só**: o `PCT` do snippet é `allocation.globalPct` (a config não tem mais `snippetPct`;
  a migration 015 apaga a chave antiga). Mudar o valor só chega a cópias que reinstalarem o código. O código é gerado do **snapshot publicado** (sem publicação, sem código), `globalPct` é gravado inteiro, e `PAUSED` entra no build: código gerado pausado não redireciona, mas **código já instalado continua desviando** até ser reinstalado.
- O log guarda a query crua da requisição (para o replay). A retenção (`purge_logs()`, a agendar) é o limite da exposição.
- Trocar `TOTP_ENC_KEY` invalida todos os 2FA já cadastrados.
