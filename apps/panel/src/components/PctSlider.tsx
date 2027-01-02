'use client';

import { useState } from 'react';

const PRESETS: readonly { label: string; value: number }[] = [
  { label: 'Ninguém (0%)', value: 0 },
  { label: '10%', value: 10 },
  { label: '25%', value: 25 },
  { label: '50%', value: 50 },
  { label: 'Todos (100%)', value: 100 },
];

/** Slider 0-100 com o número, atalhos e prévia do efeito; o valor vai no formulário como `name`. */
export function PctSlider({ name, initial, disabled }: { name: string; initial: number; disabled?: boolean }) {
  const [v, setV] = useState(initial);
  const set = (n: number) => setV(Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0))));
  return (
    <div>
      <div className="row" style={{ alignItems: 'center' }}>
        <div className="field" style={{ flex: 4 }}>
          <input type="range" min={0} max={100} step={1} value={v} disabled={disabled} onChange={(e) => set(Number(e.target.value))} aria-label={name} />
        </div>
        <div className="field" style={{ flex: 1, minWidth: 90 }}>
          <input type="number" name={name} min={0} max={100} step={1} value={v} disabled={disabled} onChange={(e) => set(Number(e.target.value))} aria-label="Porcentagem" />
        </div>
      </div>
      {!disabled && (
        <div className="row" style={{ flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
          {PRESETS.map((p) => (
            <button key={p.value} type="button" className={`btn small${v === p.value ? ' primary' : ''}`} onClick={() => set(p.value)}>
              {p.label}
            </button>
          ))}
        </div>
      )}
      <div
        style={{
          marginTop: 12,
          padding: '12px 14px',
          borderRadius: 8,
          border: '1px solid var(--border)',
          background: 'var(--surface-2)',
        }}
        aria-live="polite"
      >
        <div style={{ height: 12, borderRadius: 999, background: 'var(--border)', overflow: 'hidden', marginBottom: 8 }}>
          <div style={{ width: `${v}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.15s' }} />
        </div>
        {v === 0 ? (
          <p style={{ margin: 0 }}><b>Com 0%, ninguém volta.</b> Quem cai numa cópia do seu site continua nela.</p>
        ) : (
          <p style={{ margin: 0 }}>
            <b>De cada 100 pessoas que caem numa cópia do seu site, {v} voltam para a sua página e {100 - v} continuam na cópia.</b>
          </p>
        )}
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>
          A primeira visita de cada pessoa nunca é desviada. O desvio começa da segunda visita em diante. Os números acima são uma média: o sorteio é feito por visitante e cada um fica sempre do mesmo lado.
        </p>
      </div>
    </div>
  );
}
