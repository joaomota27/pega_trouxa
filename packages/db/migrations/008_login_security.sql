-- 008: segurança de login do painel: bloqueio por tentativas e proteção contra replay de TOTP.

alter table users
  add column failed_logins   integer not null default 0 check (failed_logins >= 0),
  add column locked_until    timestamptz,
  -- último passo de 30 s do TOTP aceito; código de passo menor ou igual é replay
  add column totp_last_step  bigint;

-- Códigos de recuperação: a coluna used_at já marca o uso. Hash único por usuário.
create unique index recovery_codes_user_hash on recovery_codes (user_id, code_hash);
