'use server';

import { TRAFFIC_ORIGINS } from '@desvio/core';
import { resetBuckets, updateAllocation } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, messageOf, num, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';

export async function saveAllocation(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const rawPct = num(fd, 'globalPct');
  if (!Number.isFinite(rawPct) || rawPct < 0 || rawPct > 100) return fail('Percentual deve estar entre 0 e 100.');
  // inteiro: o código das cópias (snippet) só aceita 0 a 100 inteiro; 12,5 viraria 13 em vez de quebrar a geração do código
  const globalPct = Math.round(rawPct);
  try {
    const changed = await updateAllocation(sql(), actorOf(user), { globalPct, paused: fd.get('paused') === 'on' });
    revalidatePath('/', 'layout');
    return done(changed.length ? 'Salvo. Publique para o edge passar a usar.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveOriginPct(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const originPct: Record<string, number> = {};
  for (const o of TRAFFIC_ORIGINS) {
    const raw = fd.get(o);
    if (typeof raw !== 'string' || raw.trim() === '') continue; // vazio = sem teto próprio, vale o global
    const n = Number(raw.replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 100) return fail(`${o}: percentual entre 0 e 100.`);
    originPct[o] = n;
  }
  try {
    const changed = await updateAllocation(sql(), actorOf(user), { originPct });
    revalidatePath('/', 'layout');
    return done(changed.length ? 'Salvo. Publique para o edge passar a usar.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function resetBucketsAction(): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const epoch = await resetBuckets(sql(), actorOf(user));
    revalidatePath('/', 'layout');
    return done(`Buckets redistribuídos (época ${epoch}). Publique para valer.`);
  } catch (e) {
    return fail(messageOf(e));
  }
}
