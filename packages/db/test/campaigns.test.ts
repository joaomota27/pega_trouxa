import { parseCampaign } from '@desvio/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addDomain, campaignBodies, campaignClicks, campaignCodes, campaignDaily, campaignStats, CampaignError, createCampaign,
  deleteCampaign, duplicateCampaign, getCampaign, ingest, listCampaigns, setDomainEnabled, setStatus, updateCampaign,
  type CampaignInput, type Sql,
} from '../src';
import { ACTOR, makeDb } from './helpers';

let q: Sql;
let accountId: string;

const input = (over: Partial<CampaignInput> = {}): CampaignInput => ({
  name: 'Oferta X',
  slug: 'oferta-x',
  platform: 'meta',
  offerUrl: 'https://meusite.com.br/oferta',
  safeUrl: 'https://meusite.com.br/artigo',
  safeFallback: null,
  domainId: null,
  shadow: false,
  challenge: false,
  splitPct: 0,
  filters: {
    countries: { mode: 'allow', list: ['BR'] },
    languages: { mode: 'allow', list: ['pt'] },
    device: 'mobile',
    blockVpn: true,
    blockEmulated: true,
    blockSpyTools: true,
    blockReferer: true,
    blockBots: true,
    onlyAds: false,
  },
  cloneGuard: { mode: 'redirect', target: 'safe', pct: 40, firstHit: false, hourlyCap: 200, paused: false },
  ...over,
});

beforeEach(async () => {
  ({ q } = await makeDb());
  const [acc] = await q.query<{ id: string }>('select id from accounts order by created_at limit 1');
  accountId = acc!.id;
});

describe('campanhas do cloaker', () => {
  it('cria, lista, atualiza e exclui com auditoria', async () => {
    const id = await createCampaign(q, accountId, ACTOR, input());
    const [row] = await listCampaigns(q, accountId);
    expect(row).toMatchObject({ id, slug: 'oferta-x', status: 'draft', split_pct: 0 });
    expect(row?.updated_at).toBeInstanceOf(Date);

    await updateCampaign(q, accountId, ACTOR, id, input({ name: 'Oferta Y', splitPct: 25 }));
    expect((await getCampaign(q, accountId, id))).toMatchObject({ name: 'Oferta Y', split_pct: 25 });

    await deleteCampaign(q, accountId, ACTOR, id);
    expect(await listCampaigns(q, accountId)).toEqual([]);
    const [audit] = await q.query<{ n: number }>("select count(*)::int as n from audit_log where entity = 'campaign'");
    expect(audit?.n).toBe(3);
  });

  it('recusa slug repetido e entrada inválida', async () => {
    await createCampaign(q, accountId, ACTOR, input());
    await expect(createCampaign(q, accountId, ACTOR, input({ name: 'Outra' }))).rejects.toBeInstanceOf(CampaignError);
    await expect(createCampaign(q, accountId, ACTOR, input({ slug: 'Slug Ruim' }))).rejects.toBeInstanceOf(CampaignError);
    await expect(createCampaign(q, accountId, ACTOR, input({ slug: 'outra', offerUrl: 'http://x.com' }))).rejects.toBeInstanceOf(CampaignError);
    await expect(createCampaign(q, accountId, ACTOR, input({ slug: 'outra', splitPct: 101 }))).rejects.toBeInstanceOf(CampaignError);
    expect(await listCampaigns(q, accountId)).toHaveLength(1);
  });

  it('ativar exige domínio existente e ligado; sem domínio ativa direto', async () => {
    const id = await createCampaign(q, accountId, ACTOR, input());
    await setStatus(q, accountId, ACTOR, id, 'active');
    expect((await getCampaign(q, accountId, id))?.status).toBe('active');

    const d = await addDomain(q, ACTOR, 'https://meusite.com.br');
    const withDomain = await createCampaign(q, accountId, ACTOR, input({ slug: 'com-dominio', domainId: d.id }));
    await setStatus(q, accountId, ACTOR, withDomain, 'active');
    expect((await getCampaign(q, accountId, withDomain))?.status).toBe('active');

    await setDomainEnabled(q, ACTOR, d.host, false);
    const outro = await createCampaign(q, accountId, ACTOR, input({ slug: 'desligado', domainId: d.id }));
    await expect(setStatus(q, accountId, ACTOR, outro, 'active')).rejects.toBeInstanceOf(CampaignError);
  });

  it('corpo publicado no KV passa pelo MESMO parseCampaign do edge', async () => {
    const d = await addDomain(q, ACTOR, 'https://meusite.com.br');
    const id = await createCampaign(q, accountId, ACTOR, input({ domainId: d.id }));
    const [body] = await campaignBodies(q, accountId);
    expect(body).toMatchObject({ id, slug: 'oferta-x', status: 'draft', offerUrl: 'https://meusite.com.br/oferta' });
    const parsed = parseCampaign(body);
    expect(parsed).toMatchObject({ id, slug: 'oferta-x', status: 'draft', splitPct: 0, cloneGuard: { mode: 'redirect', target: 'safe', pct: 40 } });
    expect(parsed?.cloneSecret).toBe(body?.cloneSecret);
    expect(parsed?.cloneSecret).toMatch(/^[0-9a-f]{64}$/);

    await setStatus(q, accountId, ACTOR, id, 'paused');
    const [paused] = await campaignBodies(q, accountId);
    expect(parseCampaign(paused)?.status).toBe('paused');
  });

  it('conta cliques por campanha, ignorando testes com __v', async () => {
    const id = await createCampaign(q, accountId, ACTOR, input());
    const base = {
      kind: 'click' as const, campaignId: id, ts: Date.now(), code: 'default', shadow: false, test: false,
      country: 'BR', asn: null, asOrg: null, ua: null, referer: null, search: '', fp: 'fp1', rcid: null,
    };
    // cliques usam (campaign_id, ts, fp) sem chave única: cada um é gravado
    await ingest(q, [
      { ...base, verdict: 'offer', delivered: 'offer' },
      { ...base, verdict: 'safe', delivered: 'safe', code: 'reviewer_ua' },
      { ...base, verdict: 'offer', delivered: 'offer', test: true },
    ]);
    const [st] = await campaignStats(q, accountId);
    expect(st).toMatchObject({ campaign_id: id, total: 2, offer: 1, safe: 1, last24: 2 });
  });

  it('detalha cliques, motivos e série diária da campanha', async () => {
    const id = await createCampaign(q, accountId, ACTOR, input());
    const now = Date.now();
    const base = {
      kind: 'click' as const, campaignId: id, shadow: false, test: false,
      country: 'BR', asn: 123, asOrg: 'Operadora', ua: 'Mozilla/5.0 (iPhone)', referer: 'https://facebook.com', search: '', fp: 'fp1', rcid: null,
    };
    await ingest(q, [
      { ...base, ts: now - 2 * 86_400_000, verdict: 'offer', delivered: 'offer', code: 'default' },
      { ...base, ts: now - 1000, verdict: 'safe', delivered: 'safe', code: 'reviewer_ua' },
      { ...base, ts: now - 500, verdict: 'safe', delivered: 'offer', code: 'spy_ua', shadow: true },
      { ...base, ts: now, verdict: 'offer', delivered: 'offer', code: 'default', test: true },
    ]);

    const clicks = await campaignClicks(q, accountId, id, 2);
    expect(clicks).toHaveLength(2);
    expect(clicks[0]).toMatchObject({ test: true, code: 'default' });
    expect(clicks[1]).toMatchObject({ code: 'spy_ua', shadow: true, delivered: 'offer', country: 'BR', as_org: 'Operadora' });

    const codes = await campaignCodes(q, accountId, id);
    expect(codes).toEqual(
      expect.arrayContaining([
        { delivered: 'offer', code: 'default', total: 1 },
        { delivered: 'safe', code: 'reviewer_ua', total: 1 },
        { delivered: 'offer', code: 'spy_ua', total: 1 },
      ]),
    );
    expect(codes).toHaveLength(3);

    const daily = await campaignDaily(q, accountId, id, 7);
    expect(daily.reduce((a, r) => a + r.total, 0)).toBe(3);
    expect(daily.reduce((a, r) => a + r.offer, 0)).toBe(2);
    expect(daily.reduce((a, r) => a + r.safe, 0)).toBe(1);
    expect(daily.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day))).toBe(true);

    // outra conta não enxerga os cliques
    expect(await campaignClicks(q, '00000000-0000-0000-0000-000000000000', id)).toEqual([]);
    expect(await campaignCodes(q, '00000000-0000-0000-0000-000000000000', id)).toEqual([]);
  });

  it('duplica a campanha como rascunho com apelido novo', async () => {
    const d = await addDomain(q, ACTOR, 'https://meusite.com.br');
    const id = await createCampaign(q, accountId, ACTOR, input({ domainId: d.id, splitPct: 30 }));
    await setStatus(q, accountId, ACTOR, id, 'active');
    const first = await duplicateCampaign(q, accountId, ACTOR, id);
    expect(first.slug).toBe('oferta-x-copia');
    const copy = await getCampaign(q, accountId, first.id);
    expect(copy).toMatchObject({ status: 'draft', name: 'Oferta X (cópia)', split_pct: 30, domain_id: d.id, offer_url: 'https://meusite.com.br/oferta' });
    expect(copy?.clone_guard).toEqual(input().cloneGuard);

    const second = await duplicateCampaign(q, accountId, ACTOR, id);
    expect(second.slug).toBe('oferta-x-copia-2');
    expect(await listCampaigns(q, accountId)).toHaveLength(3);
  });
});
