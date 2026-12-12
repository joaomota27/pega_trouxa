import { LedgerError, type Ledger } from '@desvio/core';

type Cmd = Array<string | number>;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Ledger no Upstash via REST. Operações atômicas:
 *  - touch: SET NX EX (primeira escrita vence)
 *  - incr: INCR + EXPIRE NX no mesmo pipeline
 * Timeout curto: estourou, lança, e o pipeline abre para COMPLETA.
 */
export class UpstashLedger implements Ledger {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly timeoutMs = 20,
    private readonly doFetch: Fetch = (u, i) => fetch(u, i),
  ) {}

  private async pipeline(cmds: Cmd[]): Promise<unknown[]> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.doFetch(`${this.url.replace(/\/$/, '')}/pipeline`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(cmds),
        signal: ctl.signal,
      });
      if (!res.ok) throw new LedgerError('LEDGER_DOWN', `upstash_${res.status}`);
      const out = (await res.json()) as Array<{ result?: unknown; error?: string }>;
      return out.map((x) => {
        if (x.error) throw new LedgerError('LEDGER_DOWN', `upstash_cmd: ${x.error}`);
        return x.result;
      });
    } catch (e) {
      if (e instanceof LedgerError) throw e;
      // abort do timer = TIMEOUT; qualquer outra falha de transporte = DOWN
      throw new LedgerError(ctl.signal.aborted ? 'LEDGER_TIMEOUT' : 'LEDGER_DOWN', undefined, e);
    } finally {
      clearTimeout(timer);
    }
  }

  async touch(fp: string, ttlSec: number): Promise<'new' | 'returning'> {
    const [r] = await this.pipeline([['SET', `fp:${fp}`, '1', 'NX', 'EX', ttlSec]]);
    return r === 'OK' ? 'new' : 'returning';
  }

  async incr(key: string, ttlSec: number): Promise<number> {
    const [n] = await this.pipeline([
      ['INCR', key],
      ['EXPIRE', key, ttlSec, 'NX'],
    ]);
    return Number(n);
  }
}
