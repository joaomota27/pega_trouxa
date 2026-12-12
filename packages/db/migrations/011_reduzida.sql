-- 011: fase 2. REDUZIDA vira decisão possível (só por regra), `reduced` vira ação do edge e
-- `rules.action` aceita REDUZIDA. REDUZIDA nunca tem rcid obrigatório nem location (constraints da 010 já cobrem).

alter table decision_log drop constraint decision_log_decision_check;
alter table decision_log add constraint decision_log_decision_check
  check (decision in ('COMPLETA', 'ENCAMINHAR', 'REDUZIDA'));

alter table decision_log drop constraint decision_log_action_check;
alter table decision_log add constraint decision_log_action_check
  check (action in ('served', 'redirected', 'blocked', 'rate_limited', 'reduced'));

alter table rules drop constraint rules_action_check;
alter table rules add constraint rules_action_check
  check (action in ('COMPLETA', 'ENCAMINHAR', 'REDUZIDA'));
