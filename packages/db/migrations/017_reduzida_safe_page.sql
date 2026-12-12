-- 017: REDUZIDA passa a ser a página segura, servida por 302 para `safe_url`. Então ela LEVA location (e nunca rcid).
-- REDUZIDA antiga (variante por query, sem location) continua válida no histórico: location é opcional nela.
alter table decision_log drop constraint decision_log_location_iff_encaminhar;
alter table decision_log add constraint decision_log_location_by_decision
  check ((decision <> 'ENCAMINHAR' or location is not null) and (decision in ('ENCAMINHAR', 'REDUZIDA') or location is null));

alter table decision_log drop constraint decision_log_location_needs_rcid;
alter table decision_log add constraint decision_log_location_needs_rcid
  check (location is null or rcid is not null or decision = 'REDUZIDA');

-- REDUZIDA nunca leva rcid (era garantido pela ausência de location; agora é explícito)
alter table decision_log add constraint decision_log_reduzida_no_rcid check (decision <> 'REDUZIDA' or rcid is null);

-- variante por query saiu: a chave de configuração não existe mais
delete from settings where key = 'variant';
