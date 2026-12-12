-- 014: página alternativa (sem preço) por domínio próprio. Em REDUZIDA o edge busca esta URL em vez de pedir ?param=value à origem.
alter table domains add column decoy_url text;
alter table domains add constraint domains_decoy_https
  check (decoy_url is null or (decoy_url ~ '^https://[^[:space:]]+$' and length(decoy_url) <= 2048));
