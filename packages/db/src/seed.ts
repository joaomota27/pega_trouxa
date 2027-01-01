import type { Actor } from './audit';
import { addDomain, DomainError } from './domains';
import { publishConfig } from './publish';
import { createRule } from './rules';
import { updateSettings } from './settings';
import type { Sql } from './sql';

export const SEED_EMAIL = 'seed@desvio.local';

/**
 * Dados de desenvolvimento, idempotentes. Cria um usuário de sistema DESABILITADO (autor da
 * auditoria, sem login possível), um domínio de exemplo, configurações e a primeira publicação.
 * Nunca rodar em produção: o script recusa.
 */
export async function seedDev(q: Sql): Promise<{ actor: Actor; version: string }> {
  await q.query(
    `insert into users (email, password_hash, role, disabled, account_id) values ($1, '!disabled', 'admin', true, (select id from accounts order by created_at limit 1)) on conflict do nothing`,
    [SEED_EMAIL],
  );
  const [u] = await q.query<{ id: string }>('select id from users where lower(email) = lower($1)', [SEED_EMAIL]);
  if (!u) throw new Error('usuário de seed ausente');
  const actor: Actor = { id: u.id, label: SEED_EMAIL };

  try {
    await addDomain(q, actor, 'meusite.com.br', 'exemplo');
  } catch (e) {
    if (!(e instanceof DomainError && e.code === 'exists')) throw e;
  }
  await updateSettings(q, actor, {
    recoveryUrl: 'https://meusite.com.br/',
    aiPolicy: 'block',
    rateLimitAt: 70,
    rateLimitPerMin: 30,
    snippetMinVersion: 1,
    snippetCurrentVersion: 3,
    allocation: { paused: false, globalPct: 0, epoch: 1, hourlyCap: 1000, ttlSec: 86400 },
  });
  const [anyRule] = await q.query('select 1 from rules limit 1');
  if (!anyRule) {
    await createRule(q, actor, { name: 'exemplo (rascunho)', condition: { field: 'country', op: 'eq', value: 'BR' }, action: 'COMPLETA' });
  }
  const { cfg } = await publishConfig(q, actor);
  return { actor, version: cfg.version };
}
