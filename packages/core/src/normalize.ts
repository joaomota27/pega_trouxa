export type Family = 'chrome' | 'edge' | 'opera' | 'firefox' | 'safari' | 'other';
export type Platform = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'chromeos' | 'unknown';

export interface Hints {
  present: boolean;
  platform: Platform;
  mobile: boolean | null;
  /** minúsculas */
  brands: string[];
}

export interface NormalizedClient {
  ua: string;
  /** minúsculas, espaços colapsados */
  uaNorm: string;
  family: Family;
  major: number;
  platform: Platform;
  mobile: boolean;
  headless: boolean;
  automationUa: boolean;
  hints: Hints;
  /** navegador que deveria enviar Client Hints de baixa entropia */
  hintsExpected: boolean;
  /** true quando ausente (ausência é outro sinal) */
  hintsConsistent: boolean;
  /** subtag primária do Accept-Language, '' se ausente */
  lang: string;
}

const AUTOMATION_UA =
  /headlesschrome|phantomjs|selenium|puppeteer|playwright|python-requests|python-urllib|aiohttp|httpx|^curl\/|wget\/|go-http-client|okhttp|node-fetch|undici|axios\/|libwww|^java\/|scrapy|apache-httpclient/;

function uaFamily(ua: string): Family {
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return 'edge';
  if (/OPR\/|Opera/.test(ua)) return 'opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

function uaMajor(ua: string, family: Family): number {
  const re: Record<Family, RegExp | null> = {
    chrome: /(?:Chrome|CriOS)\/(\d+)/,
    edge: /Edg(?:e|A|iOS)?\/(\d+)/,
    opera: /OPR\/(\d+)/,
    firefox: /(?:Firefox|FxiOS)\/(\d+)/,
    safari: /Version\/(\d+)/,
    other: null,
  };
  const m = re[family]?.exec(ua);
  return m?.[1] ? Number(m[1]) : 0;
}

function uaPlatform(ua: string): Platform {
  if (/Android/.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/.test(ua)) return 'macos';
  if (/Linux|X11/.test(ua)) return 'linux';
  return 'unknown';
}

function hintPlatform(raw: string | undefined): Platform {
  if (!raw) return 'unknown';
  const v = raw.replace(/"/g, '').trim().toLowerCase();
  switch (v) {
    case 'windows':
      return 'windows';
    case 'macos':
      return 'macos';
    case 'linux':
      return 'linux';
    case 'android':
      return 'android';
    case 'ios':
      return 'ios';
    case 'chrome os':
    case 'chromeos':
      return 'chromeos';
    default:
      return 'unknown';
  }
}

function parseBrands(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const m of raw.matchAll(/"([^"]+)"\s*;\s*v="[^"]*"/g)) {
    if (m[1]) out.push(m[1].toLowerCase());
  }
  return out;
}

const BRAND_FOR: Partial<Record<Family, readonly string[]>> = {
  chrome: ['google chrome', 'chromium'],
  edge: ['microsoft edge', 'chromium'],
  opera: ['opera', 'chromium'],
};

/** UA e Client Hints são normalizados juntos; nada compara UA cru. */
export function normalize(headers: Readonly<Record<string, string>>): NormalizedClient {
  const ua = (headers['user-agent'] ?? '').trim();
  const uaNorm = ua.toLowerCase().replace(/\s+/g, ' ');
  const family = uaFamily(ua);
  const major = uaMajor(ua, family);
  const platform = uaPlatform(ua);
  const mobile = /Mobi|iPhone|iPod/.test(ua);
  const headless = /HeadlessChrome/i.test(ua);

  const rawBrands = headers['sec-ch-ua'];
  const present = rawBrands !== undefined && rawBrands !== '';
  const mobHint = headers['sec-ch-ua-mobile'];
  const hints: Hints = {
    present,
    platform: hintPlatform(headers['sec-ch-ua-platform']),
    mobile: mobHint === '?1' ? true : mobHint === '?0' ? false : null,
    brands: parseBrands(rawBrands),
  };

  const chromium = family === 'chrome' || family === 'edge' || family === 'opera';
  const hintsExpected = chromium && major >= 89 && platform !== 'ios';

  let hintsConsistent = true;
  if (present) {
    const expectedBrands = BRAND_FOR[family];
    if (!expectedBrands) hintsConsistent = false; // firefox/safari não enviam
    else if (!hints.brands.some((b) => expectedBrands.includes(b))) hintsConsistent = false;
    if (hints.platform !== 'unknown' && platform !== 'unknown' && hints.platform !== platform) {
      hintsConsistent = false;
    }
    if (hints.mobile !== null && hints.mobile !== mobile) hintsConsistent = false;
  }

  const al = (headers['accept-language'] ?? '').split(',')[0] ?? '';
  const lang = al.split(';')[0]?.trim().split('-')[0]?.toLowerCase() ?? '';

  return {
    ua,
    uaNorm,
    family,
    major,
    platform,
    mobile,
    headless,
    automationUa: headless || AUTOMATION_UA.test(uaNorm),
    hints,
    hintsExpected,
    hintsConsistent,
    lang,
  };
}

/** Aparelho para o campo `device` das regras: celular se o UA diz Mobi/iPhone ou o Client Hint diz ?1. */
export function deviceOf(c: Pick<NormalizedClient, 'mobile' | 'hints'>): 'desktop' | 'mobile' {
  return c.mobile || c.hints.mobile === true ? 'mobile' : 'desktop';
}

export function deviceFromHeaders(headers: Readonly<Record<string, string>>): 'desktop' | 'mobile' {
  return deviceOf(normalize(headers));
}
