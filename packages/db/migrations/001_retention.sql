-- 001: retenção de log. Primeira migration de propósito: nenhuma tabela de log existe
-- sem política de retenção definida e uma função que a aplique.

create table retention (
  singleton  boolean primary key default true check (singleton),
  log_days   integer not null default 30 check (log_days between 1 and 3650),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

insert into retention (singleton, log_days) values (true, 30);

-- Apaga decision_log e beacon_log além da retenção. As tabelas nascem nas migrations 004
-- e 005; plpgsql resolve os nomes só na chamada. Agendar (pg_cron, cron externo) é da infra.
create function purge_logs()
returns table (decision_deleted bigint, beacon_deleted bigint)
language plpgsql as $$
declare
  cutoff timestamptz;
  d bigint;
  b bigint;
begin
  select now() - make_interval(days => log_days) into cutoff from retention where singleton;
  delete from decision_log where ts < cutoff;
  get diagnostics d = row_count;
  delete from beacon_log where ts < cutoff;
  get diagnostics b = row_count;
  return query select d, b;
end $$;
