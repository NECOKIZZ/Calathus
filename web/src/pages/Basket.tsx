import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { BASKETS, CHAIN, STOCKS, pct, usd, weekReturn } from "../data";
import { BasketMark, Change, Line, Logos, Stat, StockLogo } from "../components/shared";

const FEE = 0.003;

export function BasketPage({ id }: { id: string }) {
  const b = BASKETS.find((x) => x.id === id) ?? BASKETS[0];
  const [range, setRange] = useState<"7D" | "30D">("30D");
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  const [amt, setAmt] = useState("");
  const data = range === "7D" ? b.history.slice(-7) : b.history;
  const v = parseFloat(amt) || 0;
  const month = (b.history[b.history.length - 1] / b.history[0] - 1) * 100;

  return (
    <div className="wrap" style={{ paddingTop: 32 }}>
      <div className="dim" style={{ fontSize: 14, display: "flex", alignItems: "center", gap: 4 }}>
        <a href="#/markets">Markets</a> <ChevronRight size={14} /> <span className="muted">{b.name}</span>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 16, marginTop: 28, flexWrap: "wrap" }}>
        <BasketMark basket={b} size={52} />
        <div>
          <h1 className="display" style={{ fontSize: 36 }}>
            {b.name}
          </h1>
          <div className="dim" style={{ fontSize: 14, marginTop: 4 }}>
            {b.symbol} · by {b.creator}
          </div>
        </div>
      </div>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "auto repeat(4, 1fr)", gap: 48, alignItems: "end", marginTop: 32 }}>
        <div>
          <div className="num" style={{ fontSize: 44, fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1 }}>
            {usd(b.price)}
          </div>
          <div style={{ marginTop: 8 }}>
            <Change v={b.change24h} /> <span className="dim">24h</span>
          </div>
        </div>
        <Stat label="30d" value={<Change v={month} digits={1} />} />
        <Stat label="This week" value={<Change v={weekReturn(b)} digits={1} />} />
        <Stat label="In League" value={usd(b.staked, 0)} />
        <Stat label="Holders" value={b.holders} />
      </div>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 380px", gap: 24, marginTop: 40 }}>
        <div className="glass" style={{ padding: 28 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontWeight: 600 }}>Price</span>
            <div className="filters">
              {(["7D", "30D"] as const).map((r) => (
                <button key={r} className={range === r ? "on" : undefined} onClick={() => setRange(r)}>
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 28 }}>
            <svg width="100%" height="300" viewBox="0 0 700 300" preserveAspectRatio="none" aria-label="Price chart">
              {[0, 1, 2, 3].map((i) => (
                <line key={i} x1="0" x2="700" y1={i * 100 + 1} y2={i * 100 + 1} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            <div style={{ marginTop: -300 }}>
              <Line data={data} w={700} h={300} stroke={2} />
            </div>
          </div>
        </div>

        <div className="glass" style={{ padding: 28, alignSelf: "start" }}>
          <div className="tabs" style={{ gap: 32 }}>
            {(["Buy", "Sell"] as const).map((s) => (
              <button key={s} className={side === s ? "on" : undefined} onClick={() => setSide(s)}>
                {s}
              </button>
            ))}
          </div>
          <label className="dim" style={{ display: "block", fontSize: 13, margin: "28px 0 8px" }}>
            Amount
          </label>
          <div style={{ position: "relative" }}>
            <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", paddingRight: 70 }} />
            <span className="dim" style={{ position: "absolute", right: 18, top: 17, fontSize: 15 }}>
              {CHAIN.dollar}
            </span>
          </div>
          <div style={{ display: "grid", gap: 12, fontSize: 14, margin: "24px 0" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">{side === "Buy" ? "You get" : "You sell"}</span>
              <span className="num">
                {(side === "Buy" ? (v * (1 - FEE)) / b.price : v / b.price).toFixed(4)} {b.symbol}
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Fee</span>
              <span className="num">{usd(v * FEE)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Route</span>
              <span>{b.parts.length} swaps</span>
            </div>
          </div>
          <button className="btn btn-lime" style={{ width: "100%" }} disabled={!v}>
            {side} {b.name}
          </button>
          <hr className="divider" style={{ margin: "24px 0 18px" }} />
          <a href="#/league" style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
            <span className="muted">Stake in the League</span>
            <span style={{ color: "var(--lime)" }}>0.02% / day</span>
          </a>
        </div>
      </div>

      <section style={{ marginTop: 72 }}>
        <h2 className="display h3">Inside</h2>
        <div style={{ marginTop: 24, overflowX: "auto", margin: "24px -16px 0" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Stock</th>
                <th>Weight</th>
                <th className="r">Price</th>
                <th className="r">24h</th>
              </tr>
            </thead>
            <tbody>
              {b.parts.map((p) => {
                const s = STOCKS[p.t];
                return (
                  <tr key={p.t} style={{ cursor: "default" }}>
                    <td>
                      <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <StockLogo t={p.t} size={30} />
                        <span>
                          <span style={{ display: "block", fontWeight: 600 }}>{p.t}</span>
                          <span className="dim" style={{ display: "block", fontSize: 13 }}>
                            {s.name}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td style={{ width: "40%" }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 14 }}>
                        <span style={{ flex: 1, height: 4, background: "var(--line)", borderRadius: 2 }}>
                          <span style={{ display: "block", height: 4, width: `${p.w}%`, background: "var(--lime)", borderRadius: 2 }} />
                        </span>
                        <span className="num" style={{ width: 40 }}>
                          {p.w}%
                        </span>
                      </span>
                    </td>
                    <td className="r num">{usd(s.price)}</td>
                    <td className="r">
                      <Change v={s.change24h} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section style={{ marginTop: 72 }}>
        <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 16 }}>
          {[
            ["Type", `${b.mode}. Holds the same stocks, never trades.`],
            ["Redeem", "Any time, for the stock tokens inside. No fee."],
            ["Prices", "Chainlink, per token, dividends included."],
          ].map(([k, t]) => (
            <div key={k} className="glass" style={{ padding: 24 }}>
              <div style={{ fontWeight: 600 }}>{k}</div>
              <div className="muted" style={{ marginTop: 8, fontSize: 14 }}>
                {t}
              </div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 32 }}>
          <Logos basket={b} size={28} max={6} /> <span className="dim" style={{ fontSize: 13, marginLeft: 8 }}>{pct(month, 1)} in 30 days</span>
        </div>
      </section>
    </div>
  );
}
