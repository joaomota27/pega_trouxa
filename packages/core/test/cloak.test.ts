import { describe, expect, it } from 'vitest';
import { decideCloak, inSplit, type CloakCampaign, type CloakFilters } from '../src/cloak';
import { parseCampaign } from '../src/cloak-config';
import { decideCloneGuard, cloneFp, type CloneCtx } from '../src/clone-guard';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HINTS_MAC = { 'sec-ch-ua': '"Chromium";v="131"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' };

const filters = (over: Partial<CloakFilters> = {}): CloakFilters => ({
  countries: { mode: 'allow', list: [] },
  languages: { mode: 'allow', list: [] },
  device: 'any',
  blockVpn: true,
  blockEmulated: true,
  blockSpyTools: true,
  blockReferer: true,
  blockBots: true,
  onlyAds: false,
  ...over,
});

const campaign = (over: Partial<CloakCampaign> = {}): CloakCampaign => ({
  id: 'c1',
  slug: 'vsl01',
  status: 'active',
  shadow: false,
  filters: filters(),
  blockedIps: [],
  blockedAsns: [],
  blockedUas: [],
  ...over,
});

const ua = (u: string, extra: Record<string, string> = {}) => ({ 'user-agent': u, 'accept-language': 'pt-BR,pt;q=0.9', ...extra });

describe('ordem do pipeline', () => {
  it('humano comum recebe oferta', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(CHROME_MAC, HINTS_MAC) }, campaign()).code).toBe('default');
  });

  it('revisor de plataforma recebe safe, mesmo com país permitido', () => {
    const c = campaign({ filters: filters({ countries: { mode: 'allow', list: ['BR'] } }) });
    expect(decideCloak({ ip: '1.1.1.1', country: 'US', headers: ua('facebookexternalhit/1.1') }, c)).toMatchObject({
      verdict: 'SAFE',
      code: 'reviewer_ua',
    });
  });

  it('ASN da Meta sozinho NÃO manda para a safe (Instagram in-app é comprador)', () => {
    expect(decideCloak({ ip: '1.1.1.1', asn: 32934, headers: ua(IPHONE) }, campaign()).code).toBe('default');
  });

  it('referer de biblioteca + ASN da Meta manda para a safe', () => {
    const headers = ua(CHROME_MAC, { referer: 'https://www.facebook.com/ads/library/?id=1' });
    expect(decideCloak({ ip: '1.1.1.1', asn: 32934, headers }, campaign()).code).toBe('reviewer_referer');
  });

  it('spy tool pelo UA', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua('AdSpy/2.0') }, campaign()).code).toBe('spy_ua');
  });

  it('spy tool pelo referer', () => {
    const headers = ua(CHROME_MAC, { referer: 'https://app.bigspy.com/ad/1' });
    expect(decideCloak({ ip: '1.1.1.1', headers }, campaign()).code).toBe('spy_referer');
  });

  it('desligar spy tools deixa o AdSpy passar', () => {
    const c = campaign({ filters: filters({ blockSpyTools: false }) });
    expect(decideCloak({ ip: '1.1.1.1', headers: ua('AdSpy/2.0') }, c).code).toBe('default');
  });

  it('headless recebe safe', () => {
    const u = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36';
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(u) }, campaign()).code).toBe('bot_headless');
  });

  it('sem user-agent recebe safe', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: {} }, campaign()).code).toBe('bot_no_ua');
  });

  it('robô de IA conhecido recebe safe, mesmo com filtros de bot desligados', () => {
    const gpt = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)';
    const claude = 'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)';
    const off = campaign({ filters: filters({ blockBots: false }) });
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(gpt) }, campaign())).toMatchObject({ verdict: 'SAFE', code: 'bot_ai' });
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(claude) }, off)).toMatchObject({ verdict: 'SAFE', code: 'bot_ai' });
  });

  it('revisor de plataforma continua vindo antes de robô de IA', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua('facebookexternalhit/1.1') }, campaign()).code).toBe('reviewer_ua');
  });

  it('modo só anúncio: sem marca de anúncio na URL recebe safe, com marca recebe oferta', () => {
    const c = campaign({ filters: filters({ onlyAds: true }) });
    const chrome = { ip: '1.1.1.1', headers: ua(CHROME_MAC, HINTS_MAC) };
    expect(decideCloak(chrome, c)).toMatchObject({ verdict: 'SAFE', code: 'no_ad_marker' });
    expect(decideCloak({ ...chrome, search: '' }, c).code).toBe('no_ad_marker');
    expect(decideCloak({ ...chrome, search: '?__v=1' }, c).code).toBe('no_ad_marker');
    expect(decideCloak({ ...chrome, search: '?utm_source=facebook&utm_campaign=x' }, c).code).toBe('default');
    expect(decideCloak({ ...chrome, search: '?fbclid=abc123' }, c).code).toBe('default');
    expect(decideCloak({ ...chrome, search: '?gclid=xyz' }, c).code).toBe('default');
    expect(decideCloak({ ...chrome, search: '?ttclid=xyz' }, c).code).toBe('default');
    expect(decideCloak({ ...chrome, search: '?fbclid=' }, c).code).toBe('no_ad_marker');
  });

  it('modo só anúncio desligado: link direto continua abrindo a oferta', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(CHROME_MAC, HINTS_MAC) }, campaign()).code).toBe('default');
  });

  it('celular emulado recebe safe', () => {
    const headers = ua(IPHONE, { 'sec-ch-ua': '"Chromium";v="131"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"Windows"' });
    expect(decideCloak({ ip: '1.1.1.1', headers }, campaign()).code).toBe('emulated_mobile');
  });

  it('iPhone de verdade passa (Safari não manda Client Hints)', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(IPHONE) }, campaign()).code).toBe('default');
  });

  it('país fora da allowlist recebe safe', () => {
    const c = campaign({ filters: filters({ countries: { mode: 'allow', list: ['BR'] } }) });
    expect(decideCloak({ ip: '1.1.1.1', country: 'PT', headers: ua(CHROME_MAC) }, c).code).toBe('filter_country');
  });

  it('país permitido passa', () => {
    const c = campaign({ filters: filters({ countries: { mode: 'allow', list: ['BR'] } }) });
    expect(decideCloak({ ip: '1.1.1.1', country: 'BR', headers: ua(CHROME_MAC) }, c).code).toBe('default');
  });

  it('VPN pelo ASN', () => {
    expect(decideCloak({ ip: '1.1.1.1', asn: 9009, headers: ua(CHROME_MAC) }, campaign()).code).toBe('filter_vpn');
  });

  it('blocklist de IP e de UA vêm antes do revisor', () => {
    const c = campaign({ blockedIps: ['9.9.9.9'] });
    expect(decideCloak({ ip: '9.9.9.9', headers: ua('facebookexternalhit/1.1') }, c).code).toBe('block_ip');
  });

  it('campanha pausada recebe safe', () => {
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(CHROME_MAC) }, campaign({ status: 'paused' })).code).toBe('campaign_paused');
  });
});

describe('sombra e fail-open', () => {
  it('sombra decide safe mas entrega oferta', () => {
    const r = decideCloak({ ip: '1.1.1.1', headers: ua('facebookexternalhit/1.1') }, campaign({ shadow: true }));
    expect(r).toMatchObject({ verdict: 'SAFE', delivered: 'OFFER', shadow: true });
  });

  it('erro inesperado abre para oferta', () => {
    const broken = { ...campaign(), filters: undefined } as unknown as CloakCampaign;
    expect(decideCloak({ ip: '1.1.1.1', headers: ua(CHROME_MAC) }, broken)).toMatchObject({
      verdict: 'OFFER',
      code: 'fail_open',
    });
  });

  it('split só vale acima de zero', () => {
    expect(inSplit(10, 20)).toBe(true);
    expect(inSplit(25, 20)).toBe(false);
    expect(inSplit(5, 0)).toBe(false);
  });
});

describe('parseCampaign', () => {
  const base = {
    id: 'c1', accountId: 'a1', slug: 'vsl01', version: 'v1', status: 'active',
    offerUrl: 'https://x.com/o', safeUrl: 'https://s.com/w',
  };

  it('aplica padrões nos campos ausentes', () => {
    const c = parseCampaign(base);
    expect(c?.filters.blockSpyTools).toBe(true);
    expect(c?.cloneGuard.mode).toBe('off');
    expect(c?.splitPct).toBe(0);
  });

  it('recusa http', () => {
    expect(() => parseCampaign({ ...base, offerUrl: 'http://x.com' })).toThrow(/https/);
  });

  it('recusa slug inválido', () => {
    expect(parseCampaign({ ...base, slug: 'VSL 01' })).toBeNull();
  });

  it('clone guard ativo sem segredo é erro', () => {
    expect(() => parseCampaign({ ...base, cloneGuard: { mode: 'redirect' } })).toThrow(/cloneSecret/);
  });
});

describe('guard de clone', () => {
  const guard = { mode: 'redirect' as const, target: 'backend' as const, pct: 40, firstHit: false, hourlyCap: 200, paused: false };
  const ctx = (over: Partial<CloneCtx> = {}): CloneCtx => ({
    host: 'clone.com', isOwn: false, returning: true, dvr: 0, rnd: 10, capCount: 0, ...over,
  });

  it('host próprio não é clone', () => {
    expect(decideCloneGuard(ctx({ isOwn: true }), guard, true).code).toBe('not_clone');
  });

  it('primeiro acesso segura, retorno redireciona', () => {
    expect(decideCloneGuard(ctx({ returning: false }), guard, true).code).toBe('first_hit_hold');
    expect(decideCloneGuard(ctx(), guard, true).action).toBe('redirect');
  });

  it('firstHit ligado redireciona já no primeiro acesso', () => {
    expect(decideCloneGuard(ctx({ returning: false }), { ...guard, firstHit: true }, true).action).toBe('redirect');
  });

  it('bucket fora do percentual segura', () => {
    expect(decideCloneGuard(ctx({ rnd: 40 }), guard, true).code).toBe('bucket_out');
  });

  it('teto por hora segura', () => {
    // capCount já inclui a requisição atual: 200 ainda cabe, 201 estoura o teto de 200.
    expect(decideCloneGuard(ctx({ capCount: 200 }), guard, true).code).toBe('hit');
    expect(decideCloneGuard(ctx({ capCount: 201 }), guard, true).code).toBe('hourly_cap');
  });

  it('dois saltos param o guard', () => {
    expect(decideCloneGuard(ctx({ dvr: 2 }), guard, true).code).toBe('hops');
  });

  it('modo beacon nunca redireciona', () => {
    expect(decideCloneGuard(ctx(), { ...guard, mode: 'beacon' }, true).code).toBe('hit');
  });

  it('sem destino não redireciona', () => {
    expect(decideCloneGuard(ctx(), guard, false).code).toBe('no_target');
  });

  it('fingerprint é estável e muda com o aparelho', () => {
    const a = cloneFp({ ua: IPHONE, lang: 'pt', platform: 'iOS', tz: 'America/Sao_Paulo' });
    expect(a).toBe(cloneFp({ ua: IPHONE, lang: 'pt', platform: 'iOS', tz: 'America/Sao_Paulo' }));
    expect(a).not.toBe(cloneFp({ ua: CHROME_MAC, lang: 'pt', platform: 'macOS', tz: 'America/Sao_Paulo' }));
  });
});