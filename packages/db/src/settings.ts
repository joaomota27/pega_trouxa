import { canonicalJson, DEFAULT_WEIGHTS, invalidIpEntry, TRAFFIC_ORIGINS } from '@desvio/core';
import { recordAudit, type Actor, type AuditAction } from './audit';
import { json, type Sql } from './sql';

export const SETTING_KEYS = [
  'recoveryUrl',
  'ownIps',
  'ownAsns',
  'clientIps',
  'clientAsns',
  'datacenterAsns',
  'weights',
  'aiPolicy',
  'rateLimitAt',
  'rateLimitPerMin',
  'snippetPct',
  'snippetMinVersion',
  'snippetCurrentVersion',
  'allocation',
  'variant',
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export class SettingError extends Error {
  constructor(
    readonly key: string,
    why: string,
  ) {
    super(`${key}: ${why}`);
    this.name = 'SettingError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function validateSetting(key: string, v: unknown): void {
  const bad = (why: string): never => {
    throw new SettingError(key, why);
  };
  switch (key as SettingKey) {
    case 'recoveryUrl': {
      if (typeof v !== 'string') return bad('texto esperado');
      try {
        if (new URL(v).protocol !== 'https:') bad('https obrigatório');
      } catch (e) {
        if (e instanceof SettingError) throw e;
        bad('URL inválida');
      }
      return;
    }
    case 'ownIps':
    case 'clientIps': {
      if (!strs(v)) return bad('lista de textos esperada');
      for (const e of v) {
        const why = invalidIpEntry(e);
        if (why) bad(`"${e}": ${why}`);
      }
      return;
    }
    case 'ownAsns':
    case 'clientAsns':
    case 'datacenterAsns':
      if (!Array.isArray(v) || !v.every((x) => isInt(x) && x > 0)) bad('lista de inteiros positivos esperada');
      return;
    case 'weights': {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('objeto esperado');
      for (const [k, w] of Object.entries(v)) {
        if (!(k in DEFAULT_WEIGHTS)) bad(`sinal desconhecido "${k}"`);
        if (!isNum(w) || w < 0 || w > 100) bad(`peso de "${k}" fora de 0-100`);
      }
      return;
    }
    case 'aiPolicy':
      if (v !== 'allow' && v !== 'rate_limit' && v !== 'block') bad('allow | rate_limit | block');
      return;
    case 'rateLimitAt':
      if (!isNum(v) || v < 0 || v > 100) bad('0-100');
      return;
    case 'rateLimitPerMin':
      if (!isInt(v) || v < 1) bad('inteiro >= 1');
      return;
    case 'snippetPct':
      if (!isInt(v) || v < 0 || v > 100) bad('inteiro 0-100');
      return;
    case 'snippetMinVersion':
    case 'snippetCurrentVersion':
      if (!isInt(v) || v < 0) bad('inteiro >= 0');
      return;
    case 'allocation': {
      if (typeof v !== 'object' || v === null) return bad('objeto esperado');
      const a = v as Record<string, unknown>;
      if (typeof a['paused'] !== 'boolean') bad('paused: booleano');
      if (!isNum(a['globalPct']) || a['globalPct'] < 0 || a['globalPct'] > 100) bad('globalPct: 0-100');
      if (!isInt(a['epoch'])) bad('epoch: inteiro');
      if (!isInt(a['hourlyCap']) || a['hourlyCap'] < 0) bad('hourlyCap: inteiro >= 0');
      if (!isInt(a['ttlSec']) || a['ttlSec'] < 60) bad('ttlSec: inteiro >= 60');
      if (a['originPct'] !== undefined) {
        const o = a['originPct'];
        if (typeof o !== 'object' || o === null || Array.isArray(o)) bad('originPct: objeto esperado');
        for (const [k, x] of Object.entries(o as Record<string, unknown>)) {
          if (!(TRAFFIC_ORIGINS as readonly string[]).includes(k)) bad(`originPct: origem desconhecida "${k}"`);
          if (!isNum(x) || x < 0 || x > 100) bad(`originPct.${k}: 0-100`);
        }
      }
      return;
    }
    case 'variant': {
      if (v === null) return; // sem variante
      if (typeof v !== 'object' || Array.isArray(v)) return bad('objeto { param, value } ou null');
      const t = /^[A-Za-z0-9_-]{1,32}$/;
      const o = v as Record<string, unknown>;
      if (typeof o['param'] !== 'string' || !t.test(o['param'])) bad('param: [A-Za-z0-9_-] até 32');
      if (typeof o['value'] !== 'string' || !t.test(o['value'])) bad('value: [A-Za-z0-9_-] até 32');
      return;
    }
    default:
      return bad('configuração desconhecida');
  }
}

export async function getSettings(q: Sql): Promise<Record<string, unknown>> {
  const rows = await q.query<{ key: string; value: unknown }>('select key, value from settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/**
 * Altera configurações e audita (autor + diff) na MESMA transação. Valor igual ao atual
 * não escreve nem audita. Devolve as chaves que mudaram.
 */
export async function updateSettings(
  q: Sql,
  actor: Actor,
  patch: Partial<Record<SettingKey, unknown>>,
  opts: { action?: AuditAction } = {},
): Promise<string[]> {
  for (const [k, v] of Object.entries(patch)) validateSetting(k, v);
  return q.tx(async (t) => {
    const cur = await getSettings(t);
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (k in cur && canonicalJson(cur[k]) === canonicalJson(v)) continue;
      if (k in cur) before[k] = cur[k];
      after[k] = v;
    }
    const changed = Object.keys(after);
    if (changed.length === 0) return [];
    for (const k of changed) {
      await t.query(
        `insert into settings (key, value, updated_by) values ($1, $2::jsonb, $3)
         on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
        [k, json(after[k]), actor.id],
      );
    }
    await recordAudit(t, { actor, entity: 'settings', action: opts.action ?? 'update', before, after });
    return changed;
  });
}

const DEFAULT_ALLOCATION: { paused: boolean; globalPct: number; epoch: number; hourlyCap: number; ttlSec: number; originPct?: Partial<Record<(typeof TRAFFIC_ORIGINS)[number], number>> } = { paused: false, globalPct: 0, epoch: 1, hourlyCap: 1000, ttlSec: 86400 };

/** Altera parte da alocação (slider, pausa, teto, TTL) preservando o resto. */
export function updateAllocation(
  q: Sql,
  actor: Actor,
  partial: Partial<typeof DEFAULT_ALLOCATION>,
  opts: { action?: AuditAction } = {},
): Promise<string[]> {
  return q.tx(async (t) => {
    const cur = (await getSettings(t))['allocation'] as typeof DEFAULT_ALLOCATION | undefined;
    return updateSettings(t, actor, { allocation: { ...DEFAULT_ALLOCATION, ...cur, ...partial } }, opts);
  });
}

/** Retenção de log em dias (tabela `retention`, criada na migration 001). */
export async function setRetentionDays(q: Sql, actor: Actor, days: number): Promise<void> {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new SettingError('logRetentionDays', 'inteiro 1-3650');
  return q.tx(async (t) => {
    const [row] = await t.query<{ log_days: number }>('select log_days from retention where singleton');
    if (row?.log_days === days) return;
    await t.query('update retention set log_days = $1, updated_at = now(), updated_by = $2 where singleton', [days, actor.id]);
    await recordAudit(t, {
      actor,
      entity: 'retention',
      action: 'update',
      before: { logRetentionDays: row?.log_days },
      after: { logRetentionDays: days },
    });
  });
}
