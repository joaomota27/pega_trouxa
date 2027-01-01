// Domain lock inline no HTML. É o ÚNICO código que roda quando a página está fora
// dos domínios próprios (clone sem edge). Constantes substituídas no build.
// Ordem fixa: marcador → (atribuição + rcid) → beacon → redirect.
declare const EDGE: string; // origem ABSOLUTA do edge, sem barra final
declare const GO: string; // destino de recuperação, sem query nem hash
declare const PCT: number; // 0-100
declare const PAUSED: number; // 1 = alocação pausada no build: o código só avisa o edge, nunca redireciona
declare const V: number; // versão do snippet (revogação via snippetMinVersion)
declare const OWN: string; // hashes dos hostnames próprios (sem www), separados por vírgula. STRING, nunca array:
// o esbuild içaria um array para `var` global na página do cliente

(() => {
  const w = window as unknown as { __d?: number };
  if (w.__d) return;
  w.__d = 1;
  const h = (s: string) => {
    let x = 5381;
    for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0;
    return x.toString(36);
  };
  const p = location.hostname.replace(/^www\./, '').split('.');
  for (let i = 0; i < p.length; i++) if (OWN.split(',').includes(h(p.slice(i).join('.')))) return;
  const ua = navigator.userAgent;
  if (/facebookexternalhit|Facebot|AdsBot|Googlebot|bingbot/i.test(ua)) return;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const sw = screen.width;
  const b = parseInt(h(ua + tz + sw), 36) % 100;
  const n = Date.now();
  // Marcador "visto": só o instante do 1º hit, nunca a decisão. Sem storage = sem retorno.
  let r = 0;
  try {
    const t = Number(localStorage.getItem('dv'));
    if (t > 0 && n >= t && n - t < 864e5) r = 1;
    else localStorage.setItem('dv', String(n));
  } catch (e) {}
  // Atribuição filtrada e rcid: gerados UMA vez por carregamento, antes do beacon.
  // O beacon (rc, atr) e o redirect usam o mesmo `o`: o clique recuperado se junta ao log.
  const q = new URLSearchParams(location.search);
  const o = new URLSearchParams();
  for (const k of ['utm_source', 'utm_campaign', 'fbclid', 'gclid', 'ttclid']) {
    const v = q.get(k);
    if (v !== null) o.set(k, v);
  }
  o.set('rcid', 'rc_' + n.toString(36) + h(String(Math.random())));
  // d = REDIRECT efetivo: retorno E bucket dentro do PCT. Primeiro hit é sempre 0.
  const d = +(r && !PAUSED && b < PCT);
  // Beacon é best-effort: ausente, lançando ou falhando, o redirect abaixo roda igual.
  try {
    navigator.sendBeacon?.(
      EDGE + '/o',
      JSON.stringify({ v: V, host: location.hostname, b, d, r, tz, sw, rc: o.get('rcid'), atr: o.toString().slice(0, 300) }),
    );
  } catch (e) {}
  // setTimeout, não rAF: rAF não dispara em aba oculta.
  if (d) setTimeout(() => location.replace(GO + '?' + o), 0);
})();
