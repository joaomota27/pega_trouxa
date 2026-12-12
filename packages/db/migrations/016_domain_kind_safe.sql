-- 016: tipo de domínio. `own` = site do operador (vai em ownHosts); `safe` = domínio da página segura (vai em safeHosts,
-- nunca em ownHosts). `decoy_url` vira `safe_url`: a página segura de um domínio `own`, que TEM que estar num host `safe`
-- (essa regra é checada no código e no publish; o banco garante forma e que só domínio `own` leva safe_url).
alter table domains add column kind text not null default 'own';
alter table domains add constraint domains_kind_check check (kind in ('own', 'safe'));

alter table domains rename column decoy_url to safe_url;
alter table domains rename constraint domains_decoy_https to domains_safe_url_https;
alter table domains add constraint domains_safe_url_only_own check (kind = 'own' or safe_url is null);
