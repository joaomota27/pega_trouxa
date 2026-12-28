alter table accounts
  add column backend_url text check (backend_url ~ '^https://'),
  add column clone_secret text not null default encode(gen_random_bytes(32), 'hex');

alter table campaigns
  add column clone_guard jsonb not null default
    '{"mode":"off","target":"backend","pct":40,"firstHit":false,"hourlyCap":200,"paused":false}';

create table clone_hits (
  id          bigserial primary key,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  ts          timestamptz not null default now(),
  host        text not null,
  fp          text not null,
  rcid        text,
  dvr         int not null default 0,
  action      text not null check (action in ('beacon','redirect','stay')),
  code        text not null,
  ua          text,
  country     text,
  redirected  boolean not null default false
);
create index clone_hits_campaign_idx on clone_hits (campaign_id, ts desc);
create unique index clone_hits_dedupe on clone_hits (campaign_id, fp, host) where action = 'beacon';