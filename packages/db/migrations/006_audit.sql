-- 006: auditoria de toda alteração de config: autor, entidade, diff e estado antes/depois.
-- Append-only: UPDATE e DELETE são bloqueados por trigger.

create table audit_log (
  id          bigint generated always as identity primary key,
  ts          timestamptz not null default now(),
  -- sem FK para users: apagar o usuário não pode reescrever a história
  actor_id    uuid,
  actor_label text not null,
  entity      text not null,
  entity_id   text,
  action      text not null check (action in ('create', 'update', 'delete', 'publish', 'reset_buckets')),
  before      jsonb,
  after       jsonb,
  diff        jsonb not null,
  constraint audit_log_diff_array check (jsonb_typeof(diff) = 'array')
);
create index audit_log_ts on audit_log (ts desc);
create index audit_log_entity on audit_log (entity, entity_id, ts desc);
create index audit_log_actor on audit_log (actor_id, ts desc);

create function audit_log_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log é append-only';
end $$;

create trigger audit_log_no_update_delete
  before update or delete on audit_log
  for each row execute function audit_log_immutable();
