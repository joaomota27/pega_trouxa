import { LedgerError, type Ledger, type LedgerErrorCode } from './ledger';

/** Ledger em memória: testes e dev local. Mesma semântica do Redis. */
export class MemoryLedger implements Ledger {
  private readonly seen = new Map<string, number>();
  private readonly counters = new Map<string, { n: number; exp: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  touch(fp: string, ttlSec: number): Promise<'new' | 'returning'> {
    const t = this.now();
    const exp = this.seen.get(fp);
    if (exp !== undefined && exp > t) return Promise.resolve('returning');
    this.seen.set(fp, t + ttlSec * 1000);
    return Promise.resolve('new');
  }

  incr(key: string, ttlSec: number): Promise<number> {
    const t = this.now();
    const cur = this.counters.get(key);
    const n = cur && cur.exp > t ? cur.n + 1 : 1;
    this.counters.set(key, { n, exp: cur && cur.exp > t ? cur.exp : t + ttlSec * 1000 });
    return Promise.resolve(n);
  }

  /** Só para asserções em teste. */
  peek(key: string): number {
    const cur = this.counters.get(key);
    return cur && cur.exp > this.now() ? cur.n : 0;
  }
}

/** Ledger fora do ar: toda chamada rejeita com LedgerError. Único, usado por core e edge. */
export class FailingLedger implements Ledger {
  constructor(private readonly code: LedgerErrorCode = 'LEDGER_DOWN') {}
  touch(): Promise<'new' | 'returning'> {
    return Promise.reject(new LedgerError(this.code));
  }
  incr(): Promise<number> {
    return Promise.reject(new LedgerError(this.code));
  }
}

/**
 * Adaptador de teste que CEDE o controle antes e depois de cada operação,
 * entrelaçando chamadas concorrentes (Promise.all). Cada operação interna continua
 * atômica: o teste prova que `allocate` não depende de ler-e-depois-escrever.
 */
export class YieldingLedger implements Ledger {
  constructor(
    private readonly inner: Ledger,
    private readonly yields = 1,
  ) {}

  private async gap(): Promise<void> {
    for (let i = 0; i < this.yields; i++) await new Promise<void>((r) => setTimeout(r, 0));
  }

  async touch(fp: string, ttlSec: number): Promise<'new' | 'returning'> {
    await this.gap();
    const r = await this.inner.touch(fp, ttlSec);
    await this.gap();
    return r;
  }

  async incr(key: string, ttlSec: number): Promise<number> {
    await this.gap();
    const r = await this.inner.incr(key, ttlSec);
    await this.gap();
    return r;
  }
}
