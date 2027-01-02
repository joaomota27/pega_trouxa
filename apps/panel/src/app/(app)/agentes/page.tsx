import { AI_CRAWLERS, DEFAULT_WEIGHTS, PLATFORM_ASNS, PLATFORM_UA, type SignalName } from '@desvio/core';
import { getSettings } from '@desvio/db';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Help, PageHead } from '@/components/ui';
import { sql } from '@/lib/db';
import { requireUser } from '@/lib/session';
import { signalLabel } from '@/lib/words';
import { saveAgentsAction } from './actions';

export const metadata = { title: 'Detecção de robôs' };
export const dynamic = 'force-dynamic';

const LABELS = (n: SignalName): string => signalLabel(n);

export default async function AgentsPage() {
  const user = await requireUser();
  const admin = user.role === 'admin';
  const s = await getSettings(sql());
  const overrides = (s['weights'] ?? {}) as Partial<Record<SignalName, number>>;
  const dc = Array.isArray(s['datacenterAsns']) ? (s['datacenterAsns'] as number[]) : null;

  return (
    <>
      <PageHead eyebrow="Ajustes" title="Detecção de robôs" sub="O sistema dá a cada visita uma nota de 0 (pessoa) a 100 (robô) e decide o que fazer com robôs de IA." />
      <Help>
        <p>A nota soma pistas: se o acesso vem de servidor, se o navegador parece controlado por programa, se ninguém mexeu na página. Nota alta <b>só freia</b> o ritmo de acessos. Nunca bloqueia a pessoa nem muda o que ela vê.</p>
        <p>Robôs de IA conhecidos (ChatGPT, Claude, etc.) podem ser bloqueados. Robôs de anúncios (Meta, Google, TikTok) <b>nunca</b> são bloqueados e sempre veem a página completa.</p>
        <p>Os valores padrão já funcionam bem. Mexa só se souber o que quer.</p>
      </Help>
      <ActionForm action={saveAgentsAction}>
        <div className="grid2">
          <div className="card">
            <h2>Regras gerais</h2>
            <div className="field">
              <label htmlFor="aiPolicy">Quando for um robô de IA conhecido</label>
              <select id="aiPolicy" name="aiPolicy" defaultValue={(s['aiPolicy'] as string | undefined) ?? 'block'} disabled={!admin}>
                <option value="block">bloquear</option>
                <option value="rate_limit">frear o ritmo de acessos</option>
                <option value="allow">deixar passar</option>
              </select>
              <p className="hint">Vale mesmo para quem está na lista de isentos. Robôs de anúncios nunca são bloqueados.</p>
            </div>
            <div className="field">
              <label htmlFor="rateLimitAt">Nota de robô a partir da qual freamos o acesso (0 a 100)</label>
              <input id="rateLimitAt" name="rateLimitAt" type="number" min={0} max={100} defaultValue={(s['rateLimitAt'] as number | undefined) ?? 70} disabled={!admin} />
            </div>
            <div className="field">
              <label htmlFor="rateLimitPerMin">Acessos por minuto permitidos para quem foi freado</label>
              <input id="rateLimitPerMin" name="rateLimitPerMin" type="number" min={1} defaultValue={(s['rateLimitPerMin'] as number | undefined) ?? 30} disabled={!admin} />
            </div>
            <div className="field">
              <label htmlFor="datacenterAsns">Redes de servidor e nuvem (ASN)</label>
              <textarea id="datacenterAsns" name="datacenterAsns" defaultValue={(dc ?? []).join(', ')} placeholder="vazio = usar a lista padrão" disabled={!admin} />
              <p className="hint">Números separados por vírgula ou linha. Visitas vindas dessas redes ganham nota de robô mais alta.</p>
            </div>
          </div>

          <div className="card">
            <h2>Avançado: peso de cada pista</h2>
            <p className="muted">Quantos pontos (de 0 a 100) cada pista soma à nota de robô. Pode deixar como está.</p>
            {(Object.keys(DEFAULT_WEIGHTS) as SignalName[]).map((n) => (
              <div className="row" key={n} style={{ marginBottom: 8, alignItems: 'center' }}>
                <label htmlFor={`w_${n}`} style={{ flex: 4, margin: 0, color: 'var(--text)' }}>{LABELS(n)}</label>
                <input id={`w_${n}`} name={`w_${n}`} type="number" min={0} max={100} defaultValue={overrides[n] ?? DEFAULT_WEIGHTS[n]} style={{ flex: 1, minWidth: 70 }} disabled={!admin} />
              </div>
            ))}
          </div>
        </div>
        {admin && <SubmitButton>Salvar</SubmitButton>}
      </ActionForm>

      <div className="grid2" style={{ marginTop: 18 }}>
        <div className="card">
          <h2>Robôs de IA bloqueáveis (lista fixa)</h2>
          <p className="mono">{AI_CRAWLERS.map(([n]) => n).join(' · ')}</p>
          <p className="hint">Bytespider não está aqui de propósito: pode ser o revisor de anúncios do TikTok.</p>
          <p className="hint">Com <b>bloquear</b> escolhido, os seus domínios também respondem <span className="mono">/robots.txt</span> proibindo estes robôs, e as páginas HTML levam o aviso <span className="mono">noai, noimageai</span> no cabeçalho.</p>
        </div>
        <div className="card">
          <h2>Robôs de anúncios protegidos (lista fixa)</h2>
          <p className="muted">Sempre veem a página completa, sem freio e sem desvio. Esta lista não pode ser editada.</p>
          <p className="mono">{PLATFORM_UA.map((r) => r.source).join(' · ')}</p>
          <p className="mono muted">Redes: {PLATFORM_ASNS.map((a) => `AS${a}`).join(', ')}</p>
        </div>
      </div>
    </>
  );
}
