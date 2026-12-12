-- 003: domínios próprios, configuração e snapshots publicados para o edge.

create table domains (
  id         uuid primary key default gen_random_uuid(),
  host       text not null,
  label      text,
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  -- sempre normalizado: minúsculo, sem porta, sem www, sem ponto final
  constraint domains_host_normalized check (host = lower(host) and host !~ '[:/\s]' and host !~ '^www\.' and host !~ '\.$'),
  constraint domains_host_unique unique (host)
);

-- Uma linha por chave de DesvioConfig (alocação, pesos, limiares, IPs, ASNs...).
create table settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references users (id) on delete set null
);

-- Snapshot imutável que o painel publica no KV do edge. `version` é hash do conteúdo.
create table config_snapshots (
  version    text primary key,
  body       jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid references users (id) on delete set null,
  active     boolean not null default false
);
create unique index config_snapshots_one_active on config_snapshots (active) where active;
