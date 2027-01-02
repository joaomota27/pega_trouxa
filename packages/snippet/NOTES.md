# packages/snippet

Domain lock inline (`src/lock.ts`), buildado por `buildSnippet()` em `src/build.ts`
(esbuild, falha acima de 1400 bytes). Constantes injetadas no build: `EDGE`, `GO`, `PCT`,
`V`, `OWN` (hashes dos hostnames próprios, sem www; subdomínios cobertos por sufixo).

## Contrato POST /o
Terminal, fora do pipeline. `text/plain`, `sendBeacon`, resposta ignorada (204).
Corpo: `v, host, b, d, r, tz, sw, rc, atr`. Contrato da v3 (subir `V` para 3 e depois
`snippetMinVersion` para 3 na config, após o rollout, revoga as versões sem `rc`).
- `b`: bucket de cliente (UA + tz + screen.width), `clientBucket` no core.
- `d`: REDIRECT efetivo = `r && b < PCT` (`+(r && b < PCT)`). Primeiro hit é sempre 0. Até aqui era só
  `b < PCT`, o que contava o primeiro hit como redirect e inflava o card; `beaconConsistent` agora
  espera `r === 1 && b < pct` (sem `r` no corpo, cai no critério antigo). Beacon v3 já emitido com
  o `d` antigo aparece como inconsistente: nada foi publicado ainda, então não há legado em campo.
- `rc`: rcid do carregamento (`rc_` + instante base36 + hash). Gerado ANTES do beacon e reusado no
  redirect: junta o clique recuperado à linha de log. `parseBeacon` rejeita rc fora de `^rc_[0-9a-z]{3,40}$`.
- `atr`: query já FILTRADA (cinco parâmetros + rcid, percent-encoded), a mesma do redirect. O banco
  guarda `parseAttribution(atr)` como jsonb, nunca o texto.
- `r`: 1 quando o marcador "visto" já existia. Campo acrescentado ao contrato original.
- `fp` não é enviado: o servidor calcula o fingerprint de servidor (autoridade do ledger).
- `v` permite revogar snippet velho (`parseBeacon` rejeita `v < snippetMinVersion`).
- URL do beacon é ABSOLUTA (`EDGE + '/o'`).

## Primeiro hit (decisão final: marcador localStorage)
Substitui a exceção anterior. `localStorage.dv` guarda só o instante do 1º hit (nunca a
decisão; o bucket continua determinístico). Janela de 24h, igual ao TTL do ledger.
- 1º carregamento: beacon com `r=0`, nenhum redirect.
- Retorno dentro de 24h: `r=1`; se `b < PCT`, `location.replace(GO + '?' + o)`, com `o` a query FILTRADA (sem `.slice`; só o `atr` do beacon é cortado em 300).
- Marcador expirado, relógio voltado ou storage bloqueado: tratado como 1º hit. Relógio voltado
  vira 1º hit de propósito (`n >= t`): o pior caso é um retorno não redirecionado, nunca um redirect indevido.
- Adulteração: o marcador não tem MAC. Quem editar `localStorage.dv` à mão só consegue se
  passar por retorno, e o efeito é um redirect para o próprio `GO`. Risco aceito, sem assinatura no cliente.
O redirect no clone é por JS porque a cópia não tem edge. No domínio próprio só 302.

## Teto de tamanho
`MAX_BYTES = 1400` (era 1250, autoimposto; subiu para caber o escudo anti-IA e a captura de UTMs no guard). Build de referência: 1145 bytes, 105 de folga.
O teto não se renegocia byte a byte: campo novo no snippet só entra com a conta fechada abaixo do teto. Alvo do esbuild
`es2020` (mantém `?.` como escrito; o alvo es2018 estourava o teto). Navegador sem `?.`
(Chrome < 80, Safari < 13.1) falha o parse do script inline: nada roda, nada quebra.

## Ordem de corte se o teto apertar
`atr` (já cortado em 300) → `sw` → nada. Passando disso o teto de 1400 vira requisito real:
nenhum outro campo do beacon é descartável. Cortar `sw` muda o `clientBucket` (o vetor-ouro
precisa ser recalculado, o snippet e o core mudam juntos).

## Versões
`snippetMinVersion` (piso) revoga: beacon rejeitado, reservado a snippet ativamente prejudicial.
`snippetCurrentVersion` marca `stale` os beacons entre o piso e a versão atual: entram no
inventário de clones, mas sem `rc` e sem junção por rcid. `atr` de v2 é a search crua; só
`parseAttribution` (cinco chaves) pode ser gravado.

## Mudanças em relação à referência
- Removida a isenção `document.referrer` de `facebook.com/ads`: o clique humano vindo da
  biblioteca de anúncios entra como qualquer visitante (mesma regra do edge). Crawlers
  continuam isentos por UA.
- Beacon agora envia `tz`, `sw` e `r`. `navigator.sendBeacon?.()` dentro de try: ausente ou
  lançando, o redirect roda igual.
- Redirect por `setTimeout(…, 0)`, não `requestAnimationFrame` (rAF não dispara em aba oculta).
- Redirect leva só `utm_source, utm_campaign, fbclid, gclid, ttclid` (nessa ordem) e `rcid`
  por último, igual a `buildRecoveryUrl` do core (teste compara as duas saídas). O `rcid` do
  snippet é gerado no cliente (`rc_` + instante + hash aleatório); no edge é `makeRcid(ts, requestId)`, mesmo formato (ver "Formato e junção do rcid").
- `OWN` compara hostname sem `www` e cada sufixo (cobre subdomínio próprio).

## Formato e junção do rcid
Formato ÚNICO, `RCID_RE = ^rc_[0-9a-z]{3,40}$`, do snippet e do edge: `rc_` + instante base36 + hash base36.
O edge usa `makeRcid(ts, requestId)` (puro: o replay reexecuta `decide`). Nunca derivar do `cf-ray` cru.

HISTÓRICO (join quebrado, corrigido): o rcid do edge era `rc_` + `cf-ray` (maiúscula e hífen, fora do
regex) e NINGUÉM gravava o rcid que o snippet mandava na query. `beacon_log.rc` e `decision_log.rcid`
eram, na prática, duas chaves sem interseção. Agora:
- Chegada: requisição no host do `recoveryUrl` com `rcid` válido na query adota esse rcid em
  `record.rcid` ANTES de qualquer retorno (bloqueio de IA, allowlist e own_host também gravam). Inválido é ignorado.
  Gravar na COMPLETA exigiu a migration 010 (a regra antiga era "rcid só em ENCAMINHAR").
- ENCAMINHAR: o edge gera o próprio rcid (nunca copia o da query) e a chegada do 302 o adota: a mesma
  string liga a decisão ENCAMINHAR à decisão de chegada.
- Precondição: o host do `recoveryUrl` TEM que estar em `ownHosts`; senão a chegada seria tratada como
  clone e redirecionaria de novo. `parseConfig` lança `ConfigError` na carga (e o publish falha).
- Limite: o host de recuperação é comparado por hostname exato (sem www/porta). Um `recoveryUrl` num
  subdomínio próprio só adota rcid nesse subdomínio.

## Operação: ledger_error
`ledger_error` abre para COMPLETA (fail-open): sem ledger não há 1º hit nem alocação, e nada é encaminhado.
Alerta no painel (visão geral): `ledgerHealth` lê o `decision_log` dos últimos 5 min (índice parcial
`decision_log_ledger_error`) e acende um banner quando falhas/decisões passa de 1% com pelo menos 20 decisões;
há também um card de taxa e o filtro `?reason=ledger_error` no log. LIMITES: o alerta só enxerga o que o edge já
gravou (edge ou fila parados = log parado = sem alerta), é visível só com o painel aberto (sem e-mail, push nem
webhook), e o denominador é todo o log da janela, não só as decisões que chegam ao ledger.

## Limites
Quem copia o HTML pode remover o `<script>`: o snippet só alcança cópias não limpas.
