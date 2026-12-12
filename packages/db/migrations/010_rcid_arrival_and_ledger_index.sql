-- 010: o rcid também é gravado na CHEGADA no host de recuperação (adotado do snippet), em
-- decisões COMPLETA. A regra antiga "rcid só em ENCAMINHAR" vira "ENCAMINHAR exige rcid".
-- `location` e ENCAMINHAR andam juntos nos dois sentidos: nunca 302 sem destino (e exige rcid, constraint da 004).

alter table decision_log drop constraint decision_log_rcid_iff_encaminhar;
alter table decision_log add constraint decision_log_encaminhar_has_rcid
  check (decision <> 'ENCAMINHAR' or rcid is not null);
alter table decision_log add constraint decision_log_location_iff_encaminhar
  check ((decision = 'ENCAMINHAR') = (location is not null));

-- Formato único do rcid (snippet e edge). VALIDADO na hora: sem linhas em produção, nada a poupar.
-- Num banco de DEV com linhas antigas (rc_ + cf-ray/uuid) isto falha de propósito: apague apps/panel/.devdb.
alter table decision_log add constraint decision_log_rcid_format
  check (rcid is null or rcid ~ '^rc_[0-9a-z]{3,40}$');

-- Fail-open do ledger: consulta "quanto abriu para COMPLETA por ledger fora" sem varrer o log.
create index decision_log_ledger_error on decision_log (ts desc) where reason = 'ledger_error';
