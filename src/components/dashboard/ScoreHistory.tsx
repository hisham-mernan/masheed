// The two compliance scores over time, from the daily snapshots. Plain SVG, no client code.
type Point = { taken_on: string; regulatory: number | null; maturity: number | null; capped: boolean };

const W = 640, H = 180, PAD = 28;

export default function ScoreHistory({ points }: { points: Point[] }) {
  if (points.length < 2) {
    return <p style={{ color: "var(--text-muted)", fontSize: "0.88rem", margin: 0 }}>يُحفظ المؤشر مرة كل يوم يُفتح فيه. يظهر الاتجاه بعد يومين من التسجيل.</p>;
  }
  const t0 = Date.parse(points[0].taken_on), t1 = Date.parse(points[points.length - 1].taken_on);
  const x = (d: string) => PAD + ((Date.parse(d) - t0) / Math.max(t1 - t0, 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - (v / 100) * (H - PAD * 2);
  const line = (key: "regulatory" | "maturity") =>
    points.filter((p) => p[key] !== null).map((p) => `${x(p.taken_on).toFixed(1)},${y(p[key]!).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  return (
    <figure style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="تطور مؤشري الامتثال" style={{ width: "100%", height: "auto" }}>
        {[0, 59, 100].map((v) => (
          <g key={v}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke={v === 59 ? "#F59E0B" : "#E7E2EF"} strokeDasharray={v === 59 ? "4 4" : undefined} />
            <text x={W - PAD + 4} y={y(v) + 4} fontSize="10" fill="#6B6478">{v}%</text>
          </g>
        ))}
        <polyline points={line("regulatory")} fill="none" stroke="#8561AD" strokeWidth="2.5" strokeLinejoin="round" />
        <polyline points={line("maturity")} fill="none" stroke="#0EA5E9" strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" />
        <text x={PAD} y={H - 6} fontSize="10" fill="#6B6478">{points[0].taken_on}</text>
        <text x={W - PAD} y={H - 6} fontSize="10" fill="#6B6478" textAnchor="end">{last.taken_on}</text>
      </svg>
      <figcaption style={{ display: "flex", gap: "1rem", fontSize: "0.8rem", color: "var(--text-muted)", flexWrap: "wrap" }}>
        <span><span style={{ display: "inline-block", width: 14, height: 3, background: "#8561AD", verticalAlign: "middle", marginInlineEnd: 6 }} />الامتثال النظامي</span>
        <span><span style={{ display: "inline-block", width: 14, height: 3, background: "#0EA5E9", verticalAlign: "middle", marginInlineEnd: 6 }} />نضج الحوكمة</span>
        <span><span style={{ display: "inline-block", width: 14, height: 0, borderTop: "2px dashed #F59E0B", verticalAlign: "middle", marginInlineEnd: 6 }} />سقف 59% عند وجود قاعدة حرجة غير مستوفاة</span>
      </figcaption>
    </figure>
  );
}
