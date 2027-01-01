import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Sql } from '@desvio/db';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/lib/crypto';
import { testDb } from './db';

const h = vi.hoisted(() => ({ token: undefined as string | undefined, q: undefined as unknown as Sql }));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (n: string) => (n === 'desvio_session' && h.token ? { value: h.token } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), cache: <F,>(f: F) => f }));
vi.mock('@/lib/db', () => ({ sql: () => h.q }));

process.env['TOTP_ENC_KEY'] = randomBytes(32).toString('base64');

const fd = (o: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const count = async (sql: string): Promise<number> => Number((await h.q.query<{ n: string }>(sql))[0]?.n);

async function sessionFor(email: string, role: 'admin' | 'viewer', mfa = true): Promise<string> {
  const [u] = await h.q.query<{ id: string }>(
    `insert into users (email, password_hash, role, account_id) values ($1, 'x', $2, (select id from accounts order by created_at limit 1)) on conflict ((lower(email))) do update set role = excluded.role returning id`,
    [email, role],
  );
  const token = randomBytes(24).toString('base64url');
  await h.q.query(`insert into sessions (id, user_id, mfa_verified, expires_at) values ($1, $2, $3, now() + interval '1 hour')`, [sha256Hex(token), u!.id, mfa]);
  return token;
}

beforeAll(() => undefined);
beforeEach(async () => {
  h.q = await testDb();
  h.token = undefined;
});

describe('guarda das server actions (cadeia real: cookie → sessão no banco → papel)', () => {
  it('leitor é barrado em TODA ação de escrita e nada muda no banco', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    const pub = await import('../src/app/(app)/publicar/actions');
    const dom = await import('../src/app/(app)/dominios/actions');
    const rules = await import('../src/app/(app)/regras/actions');
    const agents = await import('../src/app/(app)/agentes/actions');
    const cfg = await import('../src/app/(app)/config/actions');
    const usr = await import('../src/app/(app)/usuarios/actions');
    const cloak = await import('../src/app/(app)/cloakers/actions');
    h.token = await sessionFor('leitor@x.com', 'viewer');

    const attempts: Array<[string, () => Promise<unknown>]> = [
      ['saveAllocation', () => alloc.saveAllocation(null, fd({ globalPct: '100' }))],
      ['saveOriginPct', () => alloc.saveOriginPct(null, fd({ meta: '10' }))],
      ['resetBuckets', () => alloc.resetBucketsAction()],
      ['publish', () => pub.publishAction()],
      ['resend', () => pub.resendAction()],
      ['addDomain', () => dom.addDomainAction(null, fd({ host: 'a.com' }))],
      ['toggleDomain', () => dom.toggleDomainAction(null, fd({ host: 'a.com', enabled: 'false' }))],
      ['removeDomain', () => dom.removeDomainAction(null, fd({ host: 'a.com' }))],
      ['saveRecovery', () => dom.saveRecoveryAction(null, fd({ recoveryUrl: 'https://x.example/' }))],
      ['saveSnippet', () => dom.saveSnippetAction(null, fd({ snippetCurrentVersion: '3', snippetMinVersion: '1' }))],
      ['createRule', () => rules.createRuleAction(null, fd({ name: 'r', field: 'country', op: 'eq', value: 'BR', action: 'REDUZIDA', advanced: '' }))],
      ['dryRun', () => rules.dryRunAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['activate', () => rules.activateAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['deleteRule', () => rules.deleteRuleAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['reorder', () => rules.reorderAction([])],
      ['saveAgents', () => agents.saveAgentsAction(null, fd({ aiPolicy: 'allow', rateLimitAt: '10', rateLimitPerMin: '1', datacenterAsns: '' }))],
      ['saveLimits', () => cfg.saveLimitsAction(null, fd({ hourlyCap: '5', ttlHours: '1' }))],
      ['saveRetention', () => cfg.saveRetentionAction(null, fd({ days: '1' }))],
      ['saveAllowlist', () => cfg.saveAllowlistAction(null, fd({ ownIps: '', clientIps: '', ownAsns: '', clientAsns: '' }))],
      ['createUser', () => usr.createUserAction(null, fd({ email: 'novo@x.com', role: 'admin' }))],
      ['setRole', () => usr.setRoleAction(null, fd({ id: '00000000-0000-0000-0000-000000000000', role: 'admin' }))],
      ['setDisabled', () => usr.setDisabledAction(null, fd({ id: '00000000-0000-0000-0000-000000000000', disabled: 'true' }))],
      ['resetTotp', () => usr.resetTotpAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['resetPassword', () => usr.resetPasswordAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['unlock', () => usr.unlockAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['createCampaign', () => cloak.createCampaignAction(null, fd({ name: 'c', slug: 'x', offerUrl: 'https://a.com', safeUrl: 'https://b.com' }))],
      ['updateCampaign', () => cloak.updateCampaignAction(null, fd({ id: '00000000-0000-0000-0000-000000000000', name: 'c', slug: 'x', offerUrl: 'https://a.com', safeUrl: 'https://b.com' }))],
      ['toggleCampaign', () => cloak.toggleCampaignAction(null, fd({ id: '00000000-0000-0000-0000-000000000000', next: 'active' }))],
      ['republishCampaign', () => cloak.republishCampaignAction(null, fd({ id: '00000000-0000-0000-0000-000000000000' }))],
      ['deleteCampaign', () => cloak.deleteCampaignAction(null, fd({ id: '00000000-0000-0000-0000-000000000000', slug: 'x' }))],
    ];
    for (const [name, run] of attempts) {
      await expect(run(), name).rejects.toMatchObject({ name: 'ForbiddenError' });
    }
    expect(await count('select count(*) n from audit_log')).toBe(0);
    expect(await count('select count(*) n from users')).toBe(1); // só o próprio leitor: nenhum usuário novo
    expect(await count('select count(*) n from settings')).toBe(0);
    expect(await count('select count(*) n from domains')).toBe(0);
    expect(await count('select count(*) n from config_snapshots')).toBe(0);
    expect(await count('select count(*) n from campaigns')).toBe(0);
    expect(await count('select log_days n from retention')).toBe(30);
  });

  it('sem cookie, sessão inventada ou sessão sem MFA: volta ao login, nada muda', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    h.token = undefined;
    await expect(alloc.resetBucketsAction()).rejects.toThrow('NEXT_REDIRECT:/login');
    h.token = 'inventado';
    await expect(alloc.resetBucketsAction()).rejects.toThrow('NEXT_REDIRECT:/login');
    h.token = await sessionFor('pendente@x.com', 'admin', false);
    await expect(alloc.saveAllocation(null, fd({ globalPct: '50' }))).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(await count('select count(*) n from audit_log')).toBe(0);
  });

  it('administrador consegue, e a auditoria leva o e-mail dele', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    h.token = await sessionFor('chefe@x.com', 'admin');
    expect(await alloc.saveAllocation(null, fd({ globalPct: '40' }))).toMatchObject({ ok: true });
    expect(await alloc.resetBucketsAction()).toMatchObject({ ok: true });
    const rows = await h.q.query<{ actor_label: string; action: string }>('select actor_label, action from audit_log order by id');
    expect(rows).toEqual([
      { actor_label: 'chefe@x.com', action: 'update' },
      { actor_label: 'chefe@x.com', action: 'reset_buckets' },
    ]);
  });

  it('valida entrada: percentual fora da faixa não grava', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    h.token = await sessionFor('chefe@x.com', 'admin');
    expect(await alloc.saveAllocation(null, fd({ globalPct: '150' }))).toMatchObject({ ok: false });
    expect(await alloc.saveAllocation(null, fd({ globalPct: 'abc' }))).toMatchObject({ ok: false });
    expect(await count('select count(*) n from settings')).toBe(0);
  });

  it('percentual fracionário vira inteiro (12,5 → 13) e o código das cópias continua gerável', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    h.token = await sessionFor('chefe@x.com', 'admin');
    expect(await alloc.saveAllocation(null, fd({ globalPct: '12.5' }))).toMatchObject({ ok: true });
    const [row] = await h.q.query<{ value: { globalPct: number } }>(`select value from settings where key = 'allocation'`);
    expect(row?.value.globalPct).toBe(13);
    expect(Number.isInteger(row?.value.globalPct)).toBe(true);
  });

  it('senha temporária: nenhuma página nem ação de escrita abre até trocar; a troca é liberada', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    const acc = await import('../src/app/(app)/conta/actions');
    h.token = await sessionFor('novo@x.com', 'admin');
    await h.q.query(`update users set must_change_password = true`);
    await expect(alloc.resetBucketsAction()).rejects.toThrow('NEXT_REDIRECT:/conta');
    await expect(alloc.saveAllocation(null, fd({ globalPct: '5' }))).rejects.toThrow('NEXT_REDIRECT:/conta');
    expect(await count('select count(*) n from audit_log')).toBe(0);
    // trocar a senha é permitido (usa requireSessionUser); sucesso redireciona para /
    const hash = await (await import('../src/lib/crypto')).hashPassword('senha-temporaria-123');
    await h.q.query('update users set password_hash = $1', [hash]);
    expect(await acc.changePasswordAction(null, fd({ current: 'errada-errada-1', next: 'uma-senha-nova-longa', confirm: 'uma-senha-nova-longa' }))).toMatchObject({ ok: false });
    expect(await acc.changePasswordAction(null, fd({ current: 'senha-temporaria-123', next: 'uma-senha-nova-longa', confirm: 'outra-coisa-diferente' }))).toMatchObject({ ok: false });
    await expect(acc.changePasswordAction(null, fd({ current: 'senha-temporaria-123', next: 'uma-senha-nova-longa', confirm: 'uma-senha-nova-longa' }))).rejects.toThrow('NEXT_REDIRECT:/');
    expect(await alloc.resetBucketsAction()).toMatchObject({ ok: true });
  }, 30_000);

  it('desativar o usuário derruba a sessão na hora, mesmo sendo admin', async () => {
    const alloc = await import('../src/app/(app)/alocacao/actions');
    h.token = await sessionFor('chefe@x.com', 'admin');
    await h.q.query(`update users set disabled = true`);
    await expect(alloc.resetBucketsAction()).rejects.toThrow('NEXT_REDIRECT:/login');
  });

  it('replay é leitura: o leitor pode, e sem sessão não pode', async () => {
    const log = await import('../src/app/(app)/log/[id]/actions');
    h.token = await sessionFor('leitor@x.com', 'viewer');
    expect(await log.replayAction(null, fd({ id: 'nao-existe' }))).toMatchObject({ ok: false, message: 'Linha não encontrada.' });
    h.token = undefined;
    await expect(log.replayAction(null, fd({ id: 'x' }))).rejects.toThrow('NEXT_REDIRECT:/login');
  });
});

describe('varredura estática: nenhuma action nova fica sem guarda', () => {
  const ALLOWED_WITHOUT_ADMIN = new Set(['loginAction', 'twoFactorAction', 'enrollAction', 'logoutAction', 'replayAction', 'changePasswordAction']);

  function actionFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? actionFiles(p) : n === 'actions.ts' ? [p] : [];
    });
  }

  it('toda função exportada de actions.ts chama requireAdmin() (ou está na lista explícita)', () => {
    const files = actionFiles(new URL('../src/app', import.meta.url).pathname);
    expect(files.length).toBeGreaterThanOrEqual(8);
    let seen = 0;
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      expect(src.startsWith("'use server'"), f).toBe(true);
      for (const m of src.matchAll(/export async function (\w+)\(/g)) {
        const name = m[1]!;
        seen++;
        const body = src.slice(m.index!, m.index! + 500);
        if (ALLOWED_WITHOUT_ADMIN.has(name)) continue;
        expect(body, `${f}: ${name} sem requireAdmin()`).toContain('await requireAdmin()');
      }
    }
    expect(seen).toBeGreaterThanOrEqual(27);
  });
});
