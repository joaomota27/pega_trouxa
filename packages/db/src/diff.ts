import { canonicalJson } from '@desvio/core';

export interface DiffEntry {
  path: string;
  op: 'add' | 'remove' | 'change';
  before?: unknown;
  after?: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Diff estrutural. Objetos descem por chave; arrays e escalares são folhas. */
export function jsonDiff(before: unknown, after: unknown, path = ''): DiffEntry[] {
  if (isObj(before) && isObj(after)) {
    const out: DiffEntry[] = [];
    for (const k of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      const p = path === '' ? k : `${path}.${k}`;
      if (!(k in before)) out.push({ path: p, op: 'add', after: after[k] });
      else if (!(k in after)) out.push({ path: p, op: 'remove', before: before[k] });
      else out.push(...jsonDiff(before[k], after[k], p));
    }
    return out;
  }
  if (canonicalJson(before) === canonicalJson(after)) return [];
  return [{ path: path === '' ? '$' : path, op: 'change', before, after }];
}
