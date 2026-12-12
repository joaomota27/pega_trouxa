'use server';

import { DEFAULT_WEIGHTS, type SignalName } from '@desvio/core';
import { updateSettings } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, intList, messageOf, num, str, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';

export async function saveAgentsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    // só grava o que difere do padrão: o diff de auditoria fica limpo e o padrão pode evoluir
    const weights: Partial<Record<SignalName, number>> = {};
    for (const name of Object.keys(DEFAULT_WEIGHTS) as SignalName[]) {
      const w = num(fd, `w_${name}`);
      if (!Number.isFinite(w) || w < 0 || w > 100) return fail(`Peso de "${name}" deve estar entre 0 e 100.`);
      if (w !== DEFAULT_WEIGHTS[name]) weights[name] = w;
    }
    const changed = await updateSettings(sql(), actorOf(user), {
      weights,
      rateLimitAt: num(fd, 'rateLimitAt'),
      rateLimitPerMin: num(fd, 'rateLimitPerMin'),
      aiPolicy: str(fd, 'aiPolicy'),
      datacenterAsns: intList(str(fd, 'datacenterAsns')),
    });
    revalidatePath('/', 'layout');
    return done(changed.length ? `Salvo (${changed.join(', ')}). Publique para valer.` : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
