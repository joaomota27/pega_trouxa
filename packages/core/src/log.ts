import { RCID_RE, type BeaconV1 } from './clone';
import type { DecisionRecord } from './pipeline';
import type { RequestInput } from './types';

/**
 * `reduced` = o visitante foi mandado (302) para a página segura (REDUZIDA). Linhas antigas com ação `served` e decisão
 * REDUZIDA são do tempo da variante por query.
 */
export type EnforcedAction = 'served' | 'redirected' | 'blocked' | 'rate_limited' | 'reduced';

/** Linha emitida pelo edge para a fila de log; o db a persiste e o replay a consome. */
export type EdgeLogRow =
  | {
      kind: 'decision';
      /** headers reduzidos ao que o pipeline lê: suficiente para o replay */
      input: RequestInput;
      record: DecisionRecord;
      action: EnforcedAction;
      status: number;
    }
  | {
      kind: 'beacon';
      ts: number;
      requestId: string;
      fp: string;
      country: string | null;
      asn: number | null;
      ok: boolean;
      reason: string | null;
      beacon: BeaconV1 | null;
      /** `d` reportado bate com allocation.globalPct da config (o PCT do snippet)? */
      consistent: boolean | null;
      configVersion: string;
    }
  | {
      /** clique no link do anúncio, decidido pelo cloaker (/go/:slug) ou pelo guard de clone (/g) */
      kind: 'click';
      campaignId: string;
      ts: number;
      verdict: 'offer' | 'safe';
      delivered: 'offer' | 'safe';
      code: string;
      shadow: boolean;
      test: boolean;
      country: string | null;
      asn: number | null;
      asOrg: string | null;
      ua: string | null;
      referer: string | null;
      search: string;
      fp: string;
      rcid: string | null;
    };

/** O clique isolado, para quem só trafega esse tipo. */
export type ClickRow = Extract<EdgeLogRow, { kind: 'click' }>;

// ── Validação de linhas vindas da rede (fila → ingestão) ────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNullableNum = (v: unknown): boolean => v === null || isNum(v);
const isNullableStr = (v: unknown): boolean => v === null || isStr(v);

function decisionRowError(r: Record<string, unknown>): string | null {
  if (!['served', 'redirected', 'blocked', 'rate_limited', 'reduced'].includes(r['action'] as string)) return 'action inválida';
  if (!isNum(r['status'])) return 'status inválido';
  const i = r['input'];
  const d = r['record'];
  if (!isObj(i) || !isStr(i['requestId']) || !isNum(i['ts']) || !isStr(i['host']) || !isStr(i['ip']) || !isStr(i['path'])) return 'input inválido';
  if (!isObj(i['headers']) || !Object.values(i['headers']).every(isStr)) return 'headers inválidos';
  if (!isObj(d)) return 'record inválido';
  const strs = ['requestId', 'host', 'path', 'search', 'inputHash', 'reason', 'rule', 'fp', 'configVersion'] as const;
  for (const k of strs) if (!isStr(d[k])) return `record.${k} inválido`;
  if (!isNum(d['ts'])) return 'record.ts inválido';
  if (d['decision'] !== 'COMPLETA' && d['decision'] !== 'ENCAMINHAR' && d['decision'] !== 'REDUZIDA') return 'record.decision inválida';
  if (d['origin'] !== 'own' && d['origin'] !== 'clone') return 'record.origin inválida';
  if (!isNum(d['score']) || !Number.isInteger(d['score']) || d['score'] < 0 || d['score'] > 100) return 'record.score inválido';
  if (!isNullableStr(d['location']) || !isNullableStr(d['rcid'])) return 'record.location/rcid inválidos';
  if (!isNullableNum(d['bucket']) || !isNullableNum(d['effectivePct'])) return 'record.bucket/effectivePct inválidos';
  if (d['decision'] === 'ENCAMINHAR' && (d['rcid'] === null || d['location'] === null)) return 'ENCAMINHAR exige rcid e location';
  if (d['rcid'] !== null && !(typeof d['rcid'] === 'string' && RCID_RE.test(d['rcid']))) return 'rcid fora do formato';
  if (d['location'] !== null && d['decision'] === 'COMPLETA') return 'location só existe em ENCAMINHAR e REDUZIDA';
  if (d['decision'] === 'REDUZIDA' && (d['rcid'] !== null || d['location'] === null)) return 'REDUZIDA exige location e nunca leva rcid';
  const p = d['policy'];
  if (!isObj(p) || !['allow', 'rate_limit', 'block'].includes(p['action'] as string)) return 'record.policy inválida';
  if (!isObj(d['signals']) || !isObj(d['obs'])) return 'record.signals/obs inválidos';
  return null;
}

function beaconRowError(r: Record<string, unknown>): string | null {
  if (!isNum(r['ts']) || !isStr(r['requestId']) || !isStr(r['fp']) || !isStr(r['configVersion'])) return 'beacon: campos básicos inválidos';
  if (typeof r['ok'] !== 'boolean' || !isNullableStr(r['reason'])) return 'beacon: ok/reason inválidos';
  if (!isNullableStr(r['country']) || !isNullableNum(r['asn'])) return 'beacon: country/asn inválidos';
  if (r['consistent'] !== null && typeof r['consistent'] !== 'boolean') return 'beacon: consistent inválido';
  const b = r['beacon'];
  if (b === null) return r['ok'] ? 'beacon aceito sem corpo' : null;
  if (!isObj(b) || !isNum(b['v']) || !isStr(b['host']) || !isNum(b['b']) || !isNum(b['d']) || !isStr(b['tz']) || !isNum(b['sw']) || !isStr(b['atr'])) {
    return 'beacon.corpo inválido';
  }
  if (typeof b['stale'] !== 'boolean') return 'beacon.stale inválido';
  if (b['rc'] !== undefined && !isStr(b['rc'])) return 'beacon.rc inválido';
  return null;
}

function clickRowError(r: Record<string, unknown>): string | null {
  if (!isStr(r['campaignId']) || !isNum(r['ts']) || !isStr(r['fp']) || !isStr(r['code'])) return 'click: campos básicos inválidos';
  if (r['verdict'] !== 'offer' && r['verdict'] !== 'safe') return 'click: verdict inválido';
  if (r['delivered'] !== 'offer' && r['delivered'] !== 'safe') return 'click: delivered inválido';
  if (typeof r['shadow'] !== 'boolean' || typeof r['test'] !== 'boolean') return 'click: shadow/test inválidos';
  if (!isNullableStr(r['country']) || !isNullableNum(r['asn']) || !isNullableStr(r['asOrg'])) return 'click: country/asn/asOrg inválidos';
  if (!isNullableStr(r['ua']) || !isNullableStr(r['referer']) || !isStr(r['search'])) return 'click: ua/referer/search inválidos';
  if (!isNullableStr(r['rcid'])) return 'click: rcid inválido';
  if (r['rcid'] !== null && !(typeof r['rcid'] === 'string' && RCID_RE.test(r['rcid']))) return 'click: rcid fora do formato';
  return null;
}

export type ParsedLogRows = { ok: true; rows: EdgeLogRow[] } | { ok: false; error: string };

/**
 * Confere o formato das linhas que chegam pela rede antes de gravar. Não substitui as
 * constraints do banco: evita erro de SQL e lixo óbvio. Recusa o lote inteiro no primeiro problema.
 */
export function parseEdgeLogRows(raw: unknown, max = 100): ParsedLogRows {
  if (!Array.isArray(raw)) return { ok: false, error: 'rows deve ser uma lista' };
  if (raw.length === 0) return { ok: true, rows: [] };
  if (raw.length > max) return { ok: false, error: `no máximo ${max} linhas por lote` };
  for (const [i, r] of raw.entries()) {
    if (!isObj(r)) return { ok: false, error: `linha ${i}: objeto esperado` };
    const kind = r['kind'];
    const err =
      kind === 'decision' ? decisionRowError(r) : kind === 'beacon' ? beaconRowError(r) : kind === 'click' ? clickRowError(r) : 'kind desconhecido';
    if (err) return { ok: false, error: `linha ${i}: ${err}` };
  }
  return { ok: true, rows: raw as EdgeLogRow[] };
}
