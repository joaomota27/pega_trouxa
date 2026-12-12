-- 004: uma linha por decisão do edge. `input` e `record` guardam o necessário para o replay;
-- as colunas escalares existem para filtro e agregação.

create table decision_log (
  ts             timestamptz not null,
  request_id     text not null,
  host           text not null,
  path           text not null,
  country        text,
  asn            integer,
  fp             text not null,
  score          smallint not null check (score between 0 and 100),
  decision       text not null check (decision in ('COMPLETA', 'ENCAMINHAR')),
  reason         text not null,
  rule           text not null,
  origin         text not null check (origin in ('own', 'clone')),
  -- o que o edge de fato fez (a decisão pode virar 429 por rate limit)
  action         text not null check (action in ('served', 'redirected', 'blocked', 'rate_limited')),
  status         smallint not null,
  policy_action  text not null check (policy_action in ('allow', 'rate_limit', 'block')),
  bucket         smallint check (bucket between 0 and 99),
  effective_pct  smallint check (effective_pct between 0 and 100),
  -- id do clique recuperado e destino; só existem quando a decisão é ENCAMINHAR
  rcid           text,
  location       text,
  -- cinco parâmetros de campanha, já filtrados (parseAttribution); nunca a query crua
  attribution    jsonb not null default '{}'::jsonb,
  signals        jsonb not null default '{}'::jsonb,
  input_hash     text not null,
  config_version text not null,
  -- entrada completa (headers reduzidos) e registro da decisão: base do replay
  input          jsonb not null,
  record         jsonb not null,
  -- (ts, request_id): reentrega da fila é idempotente (ON CONFLICT DO NOTHING)
  primary key (ts, request_id),
  constraint decision_log_rcid_iff_encaminhar check ((decision = 'ENCAMINHAR') = (rcid is not null)),
  constraint decision_log_location_needs_rcid check (location is null or rcid is not null),
  constraint decision_log_attribution_object check (jsonb_typeof(attribution) = 'object')
);

create index decision_log_ts on decision_log (ts desc);
create index decision_log_host on decision_log (host, ts desc);
create index decision_log_fp on decision_log (fp, ts desc);
create index decision_log_decision on decision_log (decision, ts desc);
-- NÃO único: o mesmo visitante pode ser recuperado duas vezes, e a fila pode reentregar.
create index decision_log_rcid on decision_log (rcid) where rcid is not null;
