-- 005: uma linha por POST /o, inclusive os rejeitados (motivo em `reason`).
-- É o inventário de clones: `host` é o domínio onde o snippet rodou.

create table beacon_log (
  ts             timestamptz not null,
  request_id     text not null,
  -- fingerprint de SERVIDOR (autoridade do ledger), não o bucket de cliente
  fp             text not null,
  country        text,
  asn            integer,
  ok             boolean not null,
  reason         text,
  v              smallint,
  -- snippet mais antigo que a versão atual: aceito no inventário, sem junção por rc
  stale          boolean not null default false,
  host           text,
  -- bucket de cliente (UA + tz + screen); b < PCT => d = 1
  b              smallint check (b between 0 and 99),
  d              smallint check (d in (0, 1)),
  -- 1 = o marcador "visto" já existia (retorno)
  r              smallint check (r in (0, 1)),
  tz             text,
  sw             integer,
  -- rcid do carregamento, o mesmo do redirect; junta com decision_log.rcid e o destino
  rc             text,
  -- cinco parâmetros de campanha filtrados; jsonb, nunca texto livre
  atr            jsonb not null default '{}'::jsonb,
  consistent     boolean,
  config_version text not null,
  primary key (ts, request_id),
  constraint beacon_log_stale_without_rc check (not stale or rc is null),
  constraint beacon_log_rejected_has_reason check (ok or reason is not null),
  constraint beacon_log_accepted_has_host check (not ok or host is not null),
  constraint beacon_log_atr_object check (jsonb_typeof(atr) = 'object')
);

create index beacon_log_ts on beacon_log (ts desc);
create index beacon_log_host on beacon_log (host, ts desc) where host is not null;
create index beacon_log_fp on beacon_log (fp, ts desc);
-- NÃO único: retry do beacon e o mesmo visitante em dois carregamentos podem repetir rc.
create index beacon_log_rc on beacon_log (rc) where rc is not null;
