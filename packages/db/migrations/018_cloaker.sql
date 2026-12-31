-- Contas (o banco nasceu single-tenant; a conta entra aqui para as campanhas terem dono).
create table accounts (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  plan          text not null default 'free' check (plan in ('free','starter','pro','unlimited')),
  clicks_limit  int not null default 1000,
  backend_url   text check (backend_url ~ '^https://'),
  -- sha256() é nativo do PG 11+: não depende de pgcrypto
  clone_secret  text not null default encode(sha256(random()::text::bytea), 'hex'),
  created_at    timestamptz not null default now()
);

alter table users add column account_id uuid references accounts (id) on delete set null;
insert into accounts (name) values ('principal');
update users set account_id = (select id from accounts order by created_at limit 1);
alter table users alter column account_id set not null;

create table campaigns (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references accounts (id) on delete cascade,
  name          text not null,
  slug          text not null unique,
  platform      text not null check (platform in ('meta','google','tiktok','kwai','taboola','mgid','outros')),
  domain_id     uuid references domains (id),
  offer_url     text not null check (offer_url ~ '^https://'),
  safe_url      text not null check (safe_url ~ '^https://'),
  safe_fallback text check (safe_fallback ~ '^https://'),
  status        text not null default 'draft' check (status in ('draft','active','paused','archived')),
  shadow        boolean not null default false,
  challenge     boolean not null default false,
  split_pct     int not null default 0 check (split_pct between 0 and 100),
  blocked_ips   text[] not null default '{}',
  blocked_asns  int[] not null default '{}',
  blocked_uas   text[] not null default '{}',
  filters       jsonb not null default
    '{"countries":{"mode":"allow","list":[]},"languages":{"mode":"allow","list":[]},"device":"any","blockVpn":true,"blockEmulated":true,"blockSpyTools":true,"blockReferer":true,"blockBots":true}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index campaigns_account_idx on campaigns (account_id, status);

create table clicks (
  id          bigserial primary key,
  campaign_id uuid not null references campaigns (id) on delete cascade,
  ts          timestamptz not null,
  verdict     text not null check (verdict in ('offer','safe')),
  delivered   text not null check (delivered in ('offer','safe')),
  code        text not null,
  shadow      boolean not null default false,
  test        boolean not null default false,
  country     text,
  asn         int,
  as_org      text,
  ua          text,
  referer     text,
  search      text,
  fp          text,
  rcid        text,
  created_at  timestamptz not null default now()
);
create index clicks_campaign_idx on clicks (campaign_id, ts desc);
create index clicks_ts_idx on clicks (ts desc) where test = false;

alter table domains
  add column account_id uuid references accounts (id) on delete cascade,
  add column verify_token text,
  add column verified_at timestamptz;
