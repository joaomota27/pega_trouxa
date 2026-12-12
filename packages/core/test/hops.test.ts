import { describe, expect, it } from 'vitest';
import { decide, MemoryLedger, parseCondition, type DecisionRecord, type DesvioConfig, type Rule } from '../src';
import { cfg, req } from './helpers';

/** Segue os 302 como um navegador seguiria, até parar ou estourar o limite (laço). */
async function follow(c: DesvioConfig, start: string, headers: Record<string, string> = {}, max = 10) {
  const ledger = new MemoryLedger();
  const chain: DecisionRecord[] = [];
  let url = new URL(start);
  for (let i = 0; i < max; i++) {
    const rec = await decide(req({ requestId: `r${i}`, host: url.hostname, path: url.pathname + url.search, headers }), c, ledger);
    chain.push(rec);
    if (rec.decision !== 'ENCAMINHAR' || !rec.location) return { chain, looped: false };
    url = new URL(rec.location);
  }
  return { chain, looped: true };
}

const redir = (id: string, condition: unknown, target: string): Rule => ({ id, name: id, action: 'REDIRECIONAR', target, condition: parseCondition(condition) });
const META = { field: 'origin', op: 'eq', value: 'meta' };
const SPY = { 'user-agent': 'python-requests/2.31', accept: '*/*' }; // com MID: score 70 (chega nas regras; >= 85 iria à página segura)
const MID = { weights: { hints_inconsistent: 0 } };
const own = ['a.com', 'b.com'];

describe('saltos de redirecionamento (anti-laço)', () => {
  it('fase 0: a.com redireciona para a.com/rec (a própria recuperação) e termina em 1 salto', async () => {
    const c = cfg({ ownHosts: own, recoveryUrl: 'https://a.com/rec', rules: [redir('r', META, 'https://a.com/rec')] });
    const { chain, looped } = await follow(c, 'https://a.com/?fbclid=1');
    expect(looped).toBe(false);
    expect(chain.filter((r) => r.decision === 'ENCAMINHAR')).toHaveLength(1);
    expect(chain.at(-1)?.decision).toBe('COMPLETA');
  });

  it('ciclo A↔B termina em no máximo 2 saltos', async () => {
    const c = cfg({
      ownHosts: own,
      recoveryUrl: 'https://a.com/rec',
      rules: [
        redir('ab', { all: [{ field: 'host', op: 'eq', value: 'a.com' }, META] }, 'https://b.com/'),
        redir('ba', { all: [{ field: 'host', op: 'eq', value: 'b.com' }, META] }, 'https://a.com/'),
      ],
    });
    const { chain, looped } = await follow(c, 'https://a.com/?fbclid=1');
    expect(looped).toBe(false);
    expect(chain.filter((r) => r.decision === 'ENCAMINHAR').length).toBeLessThanOrEqual(2);
  });

  it('dois saltos já feitos: dvr=2 não redireciona mais, qualquer regra REDIRECIONAR', async () => {
    const c = cfg({ ownHosts: own, recoveryUrl: 'https://a.com/rec', rules: [redir('r', META, 'https://b.com/')] });
    const r = await decide(req({ host: 'a.com', path: '/?fbclid=1&dvr=2' }), c, new MemoryLedger());
    expect(r.decision).toBe('COMPLETA');
    const um = await decide(req({ host: 'a.com', path: '/?fbclid=1&dvr=1' }), c, new MemoryLedger());
    expect(um.decision).toBe('ENCAMINHAR');
    expect(new URL(um.location!).searchParams.get('dvr')).toBe('2');
  });

  it('dvr forjado ou lixo: número grande só desliga o redirecionamento do próprio visitante; texto vale 0', async () => {
    const c = cfg({ ownHosts: own, recoveryUrl: 'https://a.com/rec', rules: [redir('r', META, 'https://b.com/')] });
    expect((await decide(req({ host: 'a.com', path: '/?fbclid=1&dvr=99' }), c, new MemoryLedger())).decision).toBe('COMPLETA');
    const lixo = await decide(req({ host: 'a.com', path: '/?fbclid=1&dvr=abc' }), c, new MemoryLedger());
    expect(lixo.decision).toBe('ENCAMINHAR');
    expect(new URL(lixo.location!).searchParams.get('dvr')).toBe('1');
  });

  it('recuperação carrega a contagem: comprador (score baixo) para na página de recuperação', async () => {
    const c = cfg({ ownHosts: own, recoveryUrl: 'https://a.com/rec', rules: [redir('spy', { field: 'score', op: 'gte', value: 70 }, 'https://b.com/decoy')] });
    const ledger = new MemoryLedger();
    await decide(req({ requestId: 'p', host: 'clone.example', path: '/?fbclid=1' }), c, ledger);
    const volta = await decide(req({ requestId: 'q', host: 'clone.example', path: '/?fbclid=1' }), c, ledger);
    expect(volta.decision).toBe('ENCAMINHAR');
    expect(new URL(volta.location!).searchParams.get('dvr')).toBe('1');
    const chegada = await decide(req({ requestId: 's', host: 'a.com', path: new URL(volta.location!).pathname + new URL(volta.location!).search }), c, ledger);
    expect(chegada.decision).toBe('COMPLETA');
  });

  it('espião (score alto) desce um salto para o decoy e para', async () => {
    const c = cfg({ ...MID, ownHosts: own, recoveryUrl: 'https://a.com/rec', rules: [redir('spy', { field: 'score', op: 'gte', value: 70 }, 'https://b.com/decoy')] });
    const { chain, looped } = await follow(c, 'https://a.com/oferta', SPY);
    expect(looped).toBe(false);
    expect(chain).toHaveLength(2);
    expect(chain[0]).toMatchObject({ decision: 'ENCAMINHAR' });
    expect(chain[1]).toMatchObject({ decision: 'COMPLETA', origin: 'own' });
  });
});
