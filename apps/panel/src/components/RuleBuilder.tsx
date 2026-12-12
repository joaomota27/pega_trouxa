'use client';

import { useEffect, useMemo, useState } from 'react';
import type { RuleField, RuleOp } from '@desvio/core';
import { RULE_FIELDS } from '@desvio/core';
import type { ActionState } from '@/lib/form';
import {
  ACTION_LABEL, DEFAULT_ACTION, ENCAMINHAR_WARNING, changeField, changeOp, emptyRow, FIELD_LABEL, KNOWN_ASNS, OP_LABEL, opsFor, ORIGIN_LABEL, ORIGIN_VALUES, DEVICE_LABEL, DEVICE_VALUES, LIBRARY_LABEL, LIBRARY_VALUES,
  SCORE_PRESETS, sentence, toFormFields, type ActionName, type CondRow, type Join,
} from '@/lib/rule-builder';
import { ActionForm, SubmitButton } from './ActionForm';

const ISO = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
  'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM ' +
  'PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');
const PRIORITY = ['BR', 'US', 'PT', 'AR', 'MX', 'CO', 'CL', 'ES', 'GB', 'DE', 'FR', 'IT'];

/**
 * A lista é montada só no navegador (depois da hidratação): os nomes e a ordenação vêm do ICU de
 * cada ambiente, e o servidor e o Chrome divergem, o que quebraria a hidratação.
 */
function useCountries(): { code: string; name: string }[] {
  const [list, setList] = useState<{ code: string; name: string }[]>([]);
  useEffect(() => {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
    } catch {
      names = null;
    }
    const all = ISO.map((code) => ({ code, name: names?.of(code) ?? code }));
    const first = PRIORITY.map((c) => all.find((x) => x.code === c)!).filter(Boolean);
    const rest = all.filter((x) => !PRIORITY.includes(x.code)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    setList([...first, ...rest]);
  }, []);
  return list;
}

function Checks({ options, selected, onChange }: { options: { value: string; label: string }[]; selected: string[]; onChange: (v: string[]) => void }) {
  const [filter, setFilter] = useState('');
  const shown = options.filter((o) => o.label.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div>
      {options.length > 12 && <input type="text" placeholder="Filtrar…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrar opções" />}
      <div className="checks">
        {shown.map((o) => (
          <label key={o.value} className="check">
            <input
              type="checkbox"
              checked={selected.includes(o.value)}
              onChange={(e) => onChange(e.target.checked ? [...selected, o.value] : selected.filter((x) => x !== o.value))}
            />{' '}
            {o.label}
          </label>
        ))}
        {shown.length === 0 && <span className="muted">Nada encontrado.</span>}
      </div>
    </div>
  );
}

/** Lista pronta + "Outro…" que abre um campo numérico. */
function PresetNumber({ value, onChange, presets, label }: { value: string; onChange: (v: string) => void; presets: { value: string; label: string }[]; label: string }) {
  const [custom, setCustom] = useState(value !== '' && !presets.some((p) => p.value === value));
  return (
    <div className="stack">
      <select aria-label={label} value={custom ? '__outro' : value} onChange={(e) => (e.target.value === '__outro' ? (setCustom(true), onChange('')) : (setCustom(false), onChange(e.target.value)))}>
        <option value="">Escolha…</option>
        {presets.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        <option value="__outro">Outro número…</option>
      </select>
      {custom && <input type="number" inputMode="numeric" aria-label={`${label}: número`} value={value} onChange={(e) => onChange(e.target.value)} placeholder="digite o número" />}
    </div>
  );
}

function ValueEditor({ row, set, domains, countries }: { row: CondRow; set: (r: CondRow) => void; domains: string[]; countries: { code: string; name: string }[] }) {
  if (row.op === 'exists' || row.op === 'missing') return <span className="muted">(sem valor)</span>;
  const many = row.op === 'in';
  const one = (v: string) => set({ ...row, value: v });
  const list = (v: string[]) => set({ ...row, values: v });

  switch (row.field) {
    case 'country': {
      const opts = countries.map((c) => ({ value: c.code, label: `${c.name} (${c.code})` }));
      if (many) return <Checks options={opts} selected={row.values} onChange={list} />;
      if (row.op === 'contains') return <input type="text" value={row.value} onChange={(e) => one(e.target.value.toUpperCase())} placeholder="parte do código, ex.: B" />;
      return (
        <select aria-label="País" value={row.value} onChange={(e) => one(e.target.value)}>
          <option value="">Escolha o país…</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'origin': {
      const opts = ORIGIN_VALUES.map((v) => ({ value: v, label: ORIGIN_LABEL[v] ?? v }));
      if (many) return <Checks options={opts} selected={row.values} onChange={list} />;
      return (
        <select aria-label="Origem do tráfego" value={row.value} onChange={(e) => one(e.target.value)}>
          <option value="">Escolha a origem…</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'library': {
      const opts = LIBRARY_VALUES.map((v) => ({ value: v, label: LIBRARY_LABEL[v] ?? v }));
      if (many) return <Checks options={opts} selected={row.values} onChange={list} />;
      return (
        <select aria-label="Biblioteca de anúncios" value={row.value} onChange={(e) => one(e.target.value)}>
          <option value="">Escolha a biblioteca…</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'device': {
      const opts = DEVICE_VALUES.map((v) => ({ value: v, label: DEVICE_LABEL[v] ?? v }));
      if (many) return <Checks options={opts} selected={row.values} onChange={list} />;
      return (
        <select aria-label="Aparelho" value={row.value} onChange={(e) => one(e.target.value)}>
          <option value="">Escolha o aparelho…</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'host': {
      const opts = domains.map((d) => ({ value: d, label: d }));
      if (row.op === 'contains') return <input type="text" value={row.value} onChange={(e) => one(e.target.value)} placeholder="parte do domínio, ex.: oferta" />;
      if (domains.length === 0) return <input type="text" value={row.value} onChange={(e) => one(e.target.value)} placeholder="seudominio.com.br" />;
      if (many) return <Checks options={opts} selected={row.values} onChange={list} />;
      return (
        <select aria-label="Domínio" value={row.value} onChange={(e) => one(e.target.value)}>
          <option value="">Escolha o domínio…</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    case 'asn': {
      const opts = KNOWN_ASNS.map((a) => ({ value: String(a.asn), label: `${a.label} (AS${a.asn})` }));
      if (many) {
        return (
          <div className="stack">
            <Checks options={opts} selected={row.values} onChange={list} />
            <input type="text" aria-label="Outros ASNs" placeholder="outros números de ASN, separados por vírgula" value={row.values.filter((v) => !opts.some((o) => o.value === v)).join(', ')}
              onChange={(e) => list([...row.values.filter((v) => opts.some((o) => o.value === v)), ...e.target.value.split(/[\s,;]+/).filter(Boolean)])} />
          </div>
        );
      }
      if (['gt', 'gte', 'lt', 'lte'].includes(row.op)) return <input type="number" inputMode="numeric" value={row.value} onChange={(e) => one(e.target.value)} placeholder="número do ASN" />;
      return <PresetNumber key={`${row.op}`} value={row.value} onChange={one} presets={opts} label="Rede (ASN)" />;
    }
    case 'score': {
      const presets = SCORE_PRESETS.map((p) => ({ value: String(p.value), label: p.label }));
      if (many) return <input type="text" value={row.values.join(', ')} onChange={(e) => list(e.target.value.split(/[\s,;]+/).filter(Boolean))} placeholder="números separados por vírgula" />;
      return <PresetNumber key={`${row.op}`} value={row.value} onChange={one} presets={presets} label="Score" />;
    }
    default:
      if (many) return <textarea rows={2} value={row.values.join(', ')} onChange={(e) => list(e.target.value.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean))} placeholder="/oferta, /checkout" />;
      return <input type="text" value={row.value} onChange={(e) => one(e.target.value)} placeholder={row.field === 'path' ? '/oferta' : ''} />;
  }
}

const ACTION_HINT: Record<ActionName, string> = {
  COMPLETA: 'O visitante vê a página inteira, sem redirecionar. Também isenta do limite de requisições.',
  ENCAMINHAR: 'Manda o visitante para a página de recuperação. Só funciona em tráfego de clone, e respeita a pausa e o teto por hora.',
  REDUZIDA: 'Redireciona o visitante para a página segura do site (cadastre-a em Meus sites e código). Sem página segura, mostra a página completa. Não vale para robôs de anúncios, que sempre veem a página completa.',
  REDIRECIONAR: 'Manda o visitante para o endereço que você escolher abaixo, já na primeira visita e também no seu próprio site. Não depende da página de recuperação, do “Quanto desviar” nem do máximo por hora. Os dados da campanha (utm, fbclid…) vão junto.',
};

export function RuleBuilder({ action, domains }: { action: (p: ActionState, fd: FormData) => Promise<ActionState>; domains: string[] }) {
  const countries = useCountries();
  const [rows, setRows] = useState<CondRow[]>([emptyRow()]);
  const [join, setJoin] = useState<Join>('all');
  const [act, setAct] = useState<ActionName>(DEFAULT_ACTION);
  const [target, setTarget] = useState('');
  const [scope, setScope] = useState('');

  const out = useMemo(() => {
    try {
      return { fields: toFormFields(rows, join), error: null as string | null };
    } catch (e) {
      return { fields: { field: '', op: '', value: '', advanced: '' }, error: e instanceof Error ? e.message : 'condição incompleta' };
    }
  }, [rows, join]);

  const setRow = (i: number, r: CondRow) => setRows(rows.map((x, j) => (j === i ? r : x)));
  const reset = () => {
    setRows([emptyRow()]);
    setJoin('all');
    setAct(DEFAULT_ACTION);
    setTarget('');
    setScope('');
  };

  return (
    <ActionForm action={action} onSuccess={reset}>
      <div className="field" style={{ maxWidth: 420 }}>
        <label htmlFor="name">1. Dê um nome à regra</label>
        <input id="name" name="name" type="text" required placeholder="ex.: Robôs de fora do Brasil" />
      </div>

      <p className="step">2. Quando isto acontecer…</p>
      {rows.map((r, i) => (
        <div key={i} className="cond">
          {i > 0 && (
            <div className="join">
              <select aria-label="Ligação entre condições" value={join} onChange={(e) => setJoin(e.target.value as Join)}>
                <option value="all">E (todas precisam valer)</option>
                <option value="any">OU (basta uma valer)</option>
              </select>
            </div>
          )}
          <div className="row">
            <div className="field" style={{ flex: 2 }}>
              <label>O quê</label>
              <select value={r.field} onChange={(e) => setRow(i, changeField(r, e.target.value as RuleField))}>
                {RULE_FIELDS.map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Condição</label>
              <select value={r.op} onChange={(e) => setRow(i, changeOp(r, e.target.value as RuleOp))}>
                {opsFor(r.field).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: 2 }}>
              <label>Valor</label>
              <ValueEditor key={`${r.field}-${r.op}`} row={r} set={(nr) => setRow(i, nr)} domains={domains} countries={countries} />
            </div>
            {rows.length > 1 && (
              <div className="field" style={{ flex: 0 }}>
                <label>&nbsp;</label>
                <button type="button" className="small" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remover esta condição">Remover</button>
              </div>
            )}
          </div>
        </div>
      ))}
      {rows.length < 20 && (
        <button type="button" className="small" onClick={() => setRows([...rows, emptyRow()])}>+ Adicionar outra condição</button>
      )}

      <div className="field" style={{ maxWidth: 420, marginTop: 12 }}>
        <label htmlFor="scope">Vale em (opcional)</label>
        <input id="scope" name="scope" type="text" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="/oferta" />
        <p className="hint">Deixe vazio para valer no site inteiro. Preenchido (ex.: <code>/oferta</code>), a regra só vale nessa página e nas que ficam abaixo dela, e não vale em <code>/obrigado</code>, por exemplo. Comece com <code>/</code>, sem domínio.</p>
      </div>

      <p className="step">3. …faça isto</p>
      <div className="field" style={{ maxWidth: 420 }}>
        <select aria-label="Ação" value={act} onChange={(e) => setAct(e.target.value as ActionName)}>
          {(Object.keys(ACTION_LABEL) as ActionName[]).map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
        </select>
        <p className="hint">{ACTION_HINT[act]}</p>
        {act === 'ENCAMINHAR' && <div className="banner" role="note" data-testid="encaminhar-warning"><span>{ENCAMINHAR_WARNING}</span></div>}
      </div>
      {act === 'REDIRECIONAR' && (
        <div className="field" style={{ maxWidth: 520 }}>
          <label htmlFor="target">Para onde mandar (endereço completo, começando com https://)</label>
          <input id="target" name="target" type="text" required value={target} onChange={(e) => setTarget(e.target.value)} placeholder="https://oferta.meusite.com.br/pagina" />
          <p className="hint">Precisa ser https. Se o destino também passa por este sistema, ele não é redirecionado de novo (o link leva uma marca que evita o laço).</p>
        </div>
      )}

      <input type="hidden" name="field" value={out.fields.field} />
      <input type="hidden" name="op" value={out.fields.op} />
      <input type="hidden" name="value" value={out.fields.value} />
      <input type="hidden" name="advanced" value={out.fields.advanced} />
      <input type="hidden" name="action" value={act} />

      <div className="banner info" data-testid="rule-sentence" style={{ marginTop: 14 }}>
        <span>{out.error ? <>Falta preencher: {out.error}.</> : sentence(rows, join, act, (field, v) => (field === 'country' ? countries.find((c) => c.code === v)?.name : undefined), target, scope)}</span>
      </div>
      <SubmitButton>Criar rascunho</SubmitButton>
    </ActionForm>
  );
}
