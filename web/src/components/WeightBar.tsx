// What a basket holds, as one bar: a segment per holding, as wide as its weight, in its brand's colour,
// with the tickers under it (each opens its page). Like kickoffstocks' ETF page.
import { BRAND_COLOR } from "../brandColors";
import { StockLogo } from "./shared";

export function WeightBar({ parts }: { parts: { t: string; w: number }[] }) {
  const color = (t: string) => BRAND_COLOR[t.replace(/^i(?=[A-Z])/, "")] ?? "var(--text-3)";
  return (
    <div className="wbar">
      <div className="wbar-track" role="img" aria-label={parts.map((p) => `${p.t} ${p.w}%`).join(", ")}>
        {parts.map((p) => (
          <span key={p.t} style={{ flex: `${p.w} 0 0`, background: color(p.t), opacity: /^i[A-Z]/.test(p.t) ? 0.55 : 1 }} />
        ))}
      </div>
      <div className="wbar-legend">
        {parts.map((p) => (
          <a key={p.t} href={`#/stock/${p.t}`} className="wbar-item">
            <StockLogo t={p.t.replace(/^i(?=[A-Z])/, "")} size={18} />
            <b>{p.t}</b>
            <span className="dim num">{p.w}%</span>
          </a>
        ))}
      </div>
    </div>
  );
}
