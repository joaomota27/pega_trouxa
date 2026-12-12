'use server';

import { activateRule, createRule, deleteRule, dryRunRule, reorderRules } from '@desvio/db';
import { revalidatePath } from 'next/cache';
import { sql } from '@/lib/db';
import { done, fail, messageOf, str, type ActionState } from '@/lib/form';
import { actorOf, requireAdmin } from '@/lib/session';
import { buildCondition } from '@/lib/rule-form';

const refresh = () => revalidatePath('/regras');

export async function createRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const name = str(fd, 'name');
    if (!name) return fail('Dê um nome à regra.');
    const action = str(fd, 'action');
    if (action !== 'COMPLETA' && action !== 'ENCAMINHAR' && action !== 'REDUZIDA' && action !== 'REDIRECIONAR') return fail('Ação inválida.');
    const condition = buildCondition({ field: str(fd, 'field'), op: str(fd, 'op'), value: str(fd, 'value'), advanced: str(fd, 'advanced') });
    await createRule(sql(), actorOf(user), { name, condition, action, target: action === 'REDIRECIONAR' ? str(fd, 'target') : null, scope: str(fd, 'scope') || null });
    refresh();
    return done('Regra criada como rascunho. Rode o dry-run antes de ativar.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function dryRunAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    const r = await dryRunRule(sql(), actorOf(user), str(fd, 'id'));
    refresh();
    return done(`Casaria ${r.matched} de ${r.total} decisões das últimas ${r.windowHours}h.`);
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function activateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await activateRule(sql(), actorOf(user), str(fd, 'id'));
    refresh();
    return done('Regra ativa.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

export async function deleteRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await deleteRule(sql(), actorOf(user), str(fd, 'id'));
    refresh();
    return done('Regra removida.');
  } catch (e) {
    return fail(messageOf(e));
  }
}

/** Chamada direta do componente de arrastar-e-soltar com a lista completa de ids. */
export async function reorderAction(ids: string[]): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await reorderRules(sql(), actorOf(user), ids);
    refresh();
    return done('Ordem salva.');
  } catch (e) {
    return fail(messageOf(e));
  }
}
