'use server';

import { replay } from '@desvio/core';
import { getReplayRow, getSnapshot } from '@desvio/db';
import { sql } from '@/lib/db';
import { done, fail, messageOf, str, type ActionState } from '@/lib/form';
import { requireUser } from '@/lib/session';

/** Reexecuta a decisão com a MESMA config (versão gravada no log) e compara. */
export async function replayAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  await requireUser();
  try {
    const q = sql();
    const row = await getReplayRow(q, str(fd, 'id'));
    if (!row) return fail('Linha não encontrada.');
    const cfg = await getSnapshot(q, row.record.configVersion);
    if (!cfg) return fail(`A config ${row.record.configVersion} não está mais nos snapshots: não dá para reproduzir.`);
    const r = await replay(row, cfg);
    return r.ok ? done('Reproduzido: a decisão sai idêntica com a mesma entrada e a mesma config.') : fail(`Divergiu: ${r.diff.join(' | ')}`);
  } catch (e) {
    return fail(messageOf(e));
  }
}
