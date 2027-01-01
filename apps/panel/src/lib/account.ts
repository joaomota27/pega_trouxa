import 'server-only';
import type { Sql } from '@desvio/db';

/** Conta dona do usuário logado (campanhas e domínios pertencem a ela). */
export async function accountIdOf(q: Sql, userId: string): Promise<string> {
  const [row] = await q.query<{ account_id: string }>('select account_id from users where id = $1', [userId]);
  if (!row) throw new Error('conta do usuário não encontrada');
  return row.account_id;
}
