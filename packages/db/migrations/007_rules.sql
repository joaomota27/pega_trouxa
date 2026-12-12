-- 007: regras do painel. Nenhuma ativa sem dry-run. Ainda sem consumidor no pipeline:
-- a tabela existe para o painel, o motor de regras é trabalho futuro.
-- REDUZIDA entra na fase 2 (altera o check de `action`).

create table rules (
  id             uuid primary key default gen_random_uuid(),
  position       integer not null,
  name           text not null,
  condition      jsonb not null,
  action         text not null check (action in ('COMPLETA', 'ENCAMINHAR')),
  status         text not null default 'draft' check (status in ('draft', 'dry_run', 'active')),
  dry_run_at     timestamptz,
  dry_run_matched integer check (dry_run_matched >= 0),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- reordenar por drag-and-drop troca posições dentro de uma transação
  constraint rules_position_unique unique (position) deferrable initially deferred,
  constraint rules_active_requires_dry_run check (status <> 'active' or dry_run_at is not null)
);
