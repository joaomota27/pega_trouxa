-- 012: ação REDIRECIONAR. A regra carrega o próprio destino (`target`, https), que o edge usa em um 302.
-- No log a decisão continua ENCAMINHAR (a constraint exige rcid e location), então decision_log não muda.

alter table rules add column target text;

alter table rules drop constraint rules_action_check;
alter table rules add constraint rules_action_check
  check (action in ('COMPLETA', 'ENCAMINHAR', 'REDUZIDA', 'REDIRECIONAR'));

-- destino se, e somente se, a ação é REDIRECIONAR; sempre https
alter table rules add constraint rules_target_iff_redirecionar
  check ((action = 'REDIRECIONAR') = (target is not null));
alter table rules add constraint rules_target_https
  check (target is null or target ~ '^https://[^\s]+$');
