-- 002: usuários, 2FA e sessões do painel.

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  password_hash text not null,
  role          text not null check (role in ('admin', 'viewer')),
  -- segredo TOTP cifrado pela aplicação; nunca em claro
  totp_secret   text,
  totp_enabled  boolean not null default false,
  disabled      boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint users_totp_needs_secret check (not totp_enabled or totp_secret is not null)
);
create unique index users_email_lower on users (lower(email));

create table recovery_codes (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references users (id) on delete cascade,
  code_hash text not null,
  used_at   timestamptz
);
create index recovery_codes_user on recovery_codes (user_id);

create table sessions (
  -- hash do token; o token em claro nunca é guardado
  id           text primary key,
  user_id      uuid not null references users (id) on delete cascade,
  mfa_verified boolean not null default false,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null
);
create index sessions_user on sessions (user_id);
create index sessions_expires on sessions (expires_at);

alter table retention add constraint retention_updated_by_fk
  foreign key (updated_by) references users (id) on delete set null;
