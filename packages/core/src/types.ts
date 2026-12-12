/**
 * Saídas de conteúdo. REDUZIDA = a MESMA página sem a camada comercial (headline e ângulo preservados),
 * servida pela origem. Só uma regra ativa a produz; a alocação só decide COMPLETA e ENCAMINHAR.
 */
export type Decision = 'COMPLETA' | 'ENCAMINHAR' | 'REDUZIDA';

/** Política de bot/IA. Dimensão separada da Decision e nunca troca o conteúdo. */
export type PolicyAction = 'allow' | 'rate_limit' | 'block';

export type Origin = 'clone' | 'own';

export type Reason =
  | 'allowlist'
  | 'ai_policy'
  | 'own_host'
  | 'alloc_paused'
  | 'first_hit'
  | 'bucket_out'
  | 'hourly_cap'
  | 'alloc_hit'
  | 'ledger_error'
  /** alocação disse ENCAMINHAR mas o recoveryUrl não é um https utilizável: abre para COMPLETA */
  | 'no_destination'
  /** decidido por uma regra ativa do snapshot */
  | 'rule'
  /** score alto (ferramenta): página segura já no 1º hit */
  | 'safe_score'
  /** pediram a página segura (IA, score alto, regra, teste) mas o domínio não tem `safe_url`: abre para COMPLETA */
  | 'safe_unavailable'
  /** visão de teste do operador (`?__v=1|2`) em host próprio */
  | 'preview';

export interface RequestInput {
  requestId: string;
  /** epoch ms */
  ts: number;
  host: string;
  ip: string;
  asn?: number;
  country?: string;
  /** timezone derivada do IP (ex.: request.cf.timezone) */
  ipTimezone?: string;
  /** pathname + search */
  path: string;
  /** chaves em minúsculas */
  headers: Readonly<Record<string, string>>;
}
