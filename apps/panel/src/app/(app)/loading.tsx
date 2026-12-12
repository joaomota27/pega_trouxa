// Mostrado na hora ao trocar de aba: o menu e o layout ficam, só o miolo espera os dados.
export default function Loading() {
  return (
    <div role="status" aria-label="Carregando" aria-busy="true">
      <div className="card" style={{ minHeight: 70 }}>
        <div className="skeleton" style={{ width: '32%', height: 22 }} />
        <div className="skeleton" style={{ width: '55%', height: 14, marginTop: 12 }} />
      </div>
      <div className="card" style={{ minHeight: 220 }}>
        <div className="skeleton" style={{ width: '100%', height: 14 }} />
        <div className="skeleton" style={{ width: '92%', height: 14, marginTop: 12 }} />
        <div className="skeleton" style={{ width: '78%', height: 14, marginTop: 12 }} />
      </div>
    </div>
  );
}
