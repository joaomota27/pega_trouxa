'use server';

import { setRetentionDays, updateAllocation, updateSettings } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, intList, messageOf, num, str, textList, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';

const refresh = () => revalidatePath('/', 'layout');

export async function saveLimitsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const hourlyCap = num(fd, 'hourlyCap');
    const ttlSec = Math.round(num(fd, 'ttlHours') * 3600);
    if (!Number.isInteger(hourlyCap) || hourlyCap < 0) return fail('Teto por hora: inteiro, 0 ou mais (0 nunca encaminha).');
    if (!Number.isFinite(ttlSec) || ttlSec < 60) return fail('TTL do fingerprint: ao menos 1 minuto.');
    const changed = await updateAllocation(sql(), actorOf(user), { hourlyCap, ttlSec });
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveRetentionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await setRetentionDays(sql(), actorOf(user), num(fd, 'days'));
    refresh();
    return done('Retenção salva. Vale já no próximo purge_logs() (não precisa publicar).');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function saveAllowlistAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const changed = await updateSettings(sql(), actorOf(user), {
      ownIps: textList(str(fd, 'ownIps')),
      clientIps: textList(str(fd, 'clientIps')),
      ownAsns: intList(str(fd, 'ownAsns')),
      clientAsns: intList(str(fd, 'clientAsns')),
    });
    refresh();
    return done(changed.length ? 'Salvo. Publique para valer.' : 'Nada mudou.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
