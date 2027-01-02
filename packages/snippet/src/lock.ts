// Guard de clone, inline no HTML da página de oferta. Roda só quando a página está num host que não
// é seu: avisa o edge e, se ele mandar um destino assinado, navega. Constantes substituídas no build.
declare const EDGE: string; // origem ABSOLUTA do edge, sem barra final
declare const CAMP: string; // slug da campanha
declare const OWN: string; // hashes dos hostnames próprios (sem www), separados por vírgula. STRING, nunca array
declare const V: number; // versão do guard (revogação)

(() => {
  const w = window as unknown as { __dv?: number };
  if (w.__dv) return;
  w.__dv = 1;

  const h = (s: string) => {
    let x = 5381;
    for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0;
    return x.toString(36);
  };
  const p = location.hostname.replace(/^www\./, '').split('.');

  // Escudo anti-IA: no seu domínio, navegador automatizado (robô, headless ou agente de IA)
  // não lê a página: o conteúdo é trocado por um aviso quando o HTML termina de chegar.
  if (p.some((_, i) => OWN.split(',').includes(h(p.slice(i).join('.'))))) {
    if (
      navigator.webdriver ||
      /headless|puppeteer|playwright|selenium|chatgpt|claude|perplexity|gemini|openai|firecrawl|scrapy|cursor/i.test(navigator.userAgent || '')
    ) {
      const wipe = () => {
        document.documentElement.innerHTML = '<body style="font:18px system-ui;padding:2rem">Conteúdo protegido contra robôs e IA.</body>';
      };
      if (document.readyState === 'loading') addEventListener('DOMContentLoaded', wipe);
      else wipe();
    }
    return;
  }

  const q = new URLSearchParams(location.search);
  const dvr = +(q.get('dvr') || 0);

  // Marcador "visto": só o instante do 1º acesso, nunca a decisão. Sem storage = sempre 1º acesso.
  let first = 1;
  try {
    const t = Number(localStorage.getItem('dv'));
    if (t > 0 && Date.now() >= t && Date.now() - t < 864e5) first = 0;
    else localStorage.setItem('dv', String(Date.now()));
  } catch (e) {}

  // Beacon é best-effort: falhou, a página do clone fica como está.
  try {
    const x = new XMLHttpRequest();
    x.open('POST', EDGE + '/g', true);
    x.setRequestHeader('content-type', 'application/json');
    x.onload = () => {
      if (x.status !== 200) return;
      const r = JSON.parse(x.responseText) as { go?: string | null };
      // replace, não href: sem entrada no histórico, o voltar não faz pingue-pongue
      if (r.go) location.replace(r.go);
    };
    x.send(JSON.stringify({ v: V, c: CAMP, host: location.hostname, q: location.search.slice(0, 300), dvr, first }));
  } catch (e) {}
})();
