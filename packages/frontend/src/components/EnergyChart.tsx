/** エネルギー密度の推移（実線）と目標（点線）。実験中に届いた admin_state ごとに 1 点 */
export function EnergyChart({ history, target }: { history: number[]; target: number | null }) {
  if (history.length < 2) return <p>（実験を開始すると推移が出ます）</p>;
  const W = 600, H = 160, left = 48, right = 590, top = 10, bottom = 130;
  const lo = Math.min(...history, target ?? Infinity), hi = Math.max(...history, target ?? -Infinity);
  const pad = Math.max((hi - lo) * 0.1, Math.abs(hi) * 0.02, 1e-6);
  const minY = lo - pad, maxY = hi + pad;
  const X = (i: number) => left + (i / (history.length - 1)) * (right - left);
  const Y = (v: number) => bottom - ((v - minY) / (maxY - minY)) * (bottom - top);
  const pts = history.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: 640 }} role="img" aria-label="エネルギー密度の推移">
        <line x1={left} y1={bottom} x2={right} y2={bottom} stroke="#888" />
        <line x1={left} y1={top} x2={left} y2={bottom} stroke="#888" />
        <text x={left - 4} y={top + 8} textAnchor="end" fontSize="10">{maxY.toFixed(2)}</text>
        <text x={left - 4} y={bottom} textAnchor="end" fontSize="10">{minY.toFixed(2)}</text>
        <text x={(left + right) / 2} y={bottom + 24} textAnchor="middle" fontSize="10">直近 {history.length} tick</text>
        {target !== null && <line x1={left} x2={right} y1={Y(target)} y2={Y(target)} stroke="#3B6EB5" strokeDasharray="5 4" />}
        <polyline points={pts} fill="none" stroke="#1A1A1A" strokeWidth={1.5} />
      </svg>
      <p style={{ fontSize: 12 }}>黒：今の密度　青の点線：目標の密度</p>
    </div>
  );
}
