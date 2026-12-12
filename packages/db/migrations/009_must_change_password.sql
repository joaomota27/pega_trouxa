-- 009: senha temporária. Usuário criado ou resetado por um administrador troca a senha no primeiro acesso.

alter table users add column must_change_password boolean not null default false;
