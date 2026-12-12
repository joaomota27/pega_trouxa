-- 013: escopo por caminho. `scope` limita onde a regra vale (o caminho e o que está abaixo dele). Nulo = site inteiro.
alter table rules add column scope text;
alter table rules add constraint rules_scope_format
  check (scope is null or (scope ~ '^/[^?#[:space:]]*$' and length(scope) <= 128));
