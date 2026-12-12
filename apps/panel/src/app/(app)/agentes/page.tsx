import { AI_CRAWLERS, DEFAULT_WEIGHTS, PLATFORM_ASNS, PLATFORM_UA, type SignalName } from '@desvio/core';
import { getSettings } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { saveAgentsAction } from './actions';

export const metadata = { title: 'Agentes' };
export const dynamic = 'force-dynamic';

const LABELS: Record<SignalName, string> = {
  asn_datacenter: 'ASN de datacenter/cloud',
  ua_automation: 'UA de automação conhecido',
  hints_missing: 'Client Hints ausentes (Chromium)',
  hints_inconsistent: 'Client Hints inconsistentes com o UA',
  lang_missing: 'Sem Accept-Language',
  headers_minimal: 'Cabeçalhos mínimos de cliente HTTP',
  webdriver: 'navigator.webdriver (beacon)',
  no_plugins: 'Sem plugins (beacon)',
  no_touch: 'UA móvel sem touch (beacon)',
  gpu_fail: 'Falha de canvas/WebGL/áudio/fontes (beacon)',
  tz_mismatch: 'Timezone x IP divergentes (beacon)',
  lang_mismatch: 'Idioma x Accept-Language divergentes (beacon)',
  interaction: 'Sem mouse/scroll em 4 s (beacon)',
  subresources: 'Sem sub-recursos em 2 s (beacon)',
};

export default async function AgentsPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const s = await getSettings(sql());
  const overrides = (s['weights'] ?? {}) as Partial<Record<SignalName, number>>;
  const dc = Array.isArray(s['datacenterAsns']) ? (s['datacenterAsns'] as number[]) : null;

  return (
    <>
      <PageHead title="Agentes" sub="Score composto de automação (0 a 100) e política para crawlers de IA. Score alto só aplica rate limit: nunca troca o conteúdo e nunca bloqueia." />
      <ActionForm action={saveAgentsAction}>
        <div className="grid2">
          <div className="card">
            <h2>Política e limiares</h2>
            <div className="field">
              <label htmlFor="aiPolicy">Crawler de IA identificado</label>
              <select id="aiPolicy" name="aiPolicy" defaultValue={(s['aiPolicy'] as string | undefined) ?? 'block'} disabled={!admin}>
                <option value="block">bloquear (403)</option>
                <option value="rate_limit">rate limit (429)</option>
                <option value="allow">permitir</option>
              </select>
              <p className="hint">Roda antes da allowlist. Plataformas de anúncio nunca são bloqueadas por nome.</p>
            </div>
            <div className="field">
              <label htmlFor="rateLimitAt">Score a partir do qual há rate limit</label>
              <input id="rateLimitAt" name="rateLimitAt" type="number" min={0} max={100} defaultValue={(s['rateLimitAt'] as number | undefined) ?? 70} disabled={!admin} />
            </div>
            <div className="field">
              <label htmlFor="rateLimitPerMin">Requisições por minuto por fingerprint sob rate limit</label>
              <input id="rateLimitPerMin" name="rateLimitPerMin" type="number" min={1} defaultValue={(s['rateLimitPerMin'] as number | undefined) ?? 30} disabled={!admin} />
            </div>
            <div className="field">
              <label htmlFor="datacenterAsns">ASNs de datacenter/cloud</label>
              <textarea id="datacenterAsns" name="datacenterAsns" defaultValue={(dc ?? []).join(', ')} placeholder="vazio = lista padrão do sistema" disabled={!admin} />
              <p className="hint">Separe por vírgula ou linha. Lista vazia desliga o sinal.</p>
            </div>
          </div>

          <div className="card">
            <h2>Pesos dos sinais</h2>
            <p className="muted">Contribuição máxima de cada sinal ao score, de 0 a 100.</p>
            {(Object.keys(DEFAULT_WEIGHTS) as SignalName[]).map((n) => (
              <div className="row" key={n} style={{ marginBottom: 8, alignItems: 'center' }}>
                <label htmlFor={`w_${n}`} style={{ flex: 4, margin: 0, color: 'var(--text)' }}>{LABELS[n]}</label>
                <input id={`w_${n}`} name={`w_${n}`} type="number" min={0} max={100} defaultValue={overrides[n] ?? DEFAULT_WEIGHTS[n]} style={{ flex: 1, minWidth: 70 }} disabled={!admin} />
              </div>
            ))}
          </div>
        </div>
        {admin && <SubmitButton>Salvar agentes</SubmitButton>}
      </ActionForm>

      <div className="grid2" style={{ marginTop: 18 }}>
        <div className="card">
          <h2>Crawlers de IA (fixo no código)</h2>
          <p className="mono">{AI_CRAWLERS.map(([n]) => n).join(' · ')}</p>
          <p className="hint">Bytespider fica de fora: pode ser o revisor do TikTok.</p>
        </div>
        <div className="card">
          <h2>Plataformas de anúncio (fixo no código)</h2>
          <p className="muted">Sempre página completa, sem score, sem rate limit, sem alocação. Não editável aqui.</p>
          <p className="mono">{PLATFORM_UA.map((r) => r.source).join(' · ')}</p>
          <p className="mono muted">ASNs: {PLATFORM_ASNS.map((a) => `AS${a}`).join(', ')}</p>
        </div>
      </div>
    </>
  );
}
