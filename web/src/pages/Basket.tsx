import { useState } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { BASKETS, CHAIN, tracking, usd, weekReturn } from "../data";
import { StockCert } from "../components/Cert";
import { BasketMark, Change, Reveal, Stat, go } from "../components/shared";

const FEE = 0.003;

/** Two series on one scale: the token's market price and its NAV (what's inside). */
function DualChart({ market, nav, h = 300 }: { market: number[]; nav: number[]; h?: number }) {
  const w = 760;
  const all = [...market, ...nav];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const y = (v: number) => h - ((v - min) / (max - min || 1)) * (h - 20) - 10;
  const pts = (d: number[]) => d.map((v, i) => `${((i / (d.length - 1)) * w).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = (d: number[]) => [w, y(d[d.length - 1])];
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-label="Token price and NAV">
      {[0, 1, 2, 3, 4].map((i) => (
        <line key={i} x1="0" x2={w} y1={(i * (h - 1)) / 4 + 0.5} y2={(i * (h - 1)) / 4 + 0.5} stroke="var(--line)" vectorEffect="non-scaling-stroke" />
      ))}
      <polyline points={pts(nav)} fill="none" stroke="var(--accent)" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
      <polyline points={pts(market)} fill="none" stroke="var(--text)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={last(market)[0] - 3} cy={last(market)[1]} r="4" fill="var(--text)" />
    </svg>
  );
}

function Score({ v }: { v: number }) {
  return (
    <div>
      <div className="muted" style={{ fontSize: 14 }}>
        Tracking score
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginTop: 6 }}>
        <span className="figure" style={{ fontSize: 56 }}>
          {v.toFixed(1)}
        </span>
        <span className="mono dim">/ 100</span>
      </div>
      <div style={{ display: "flex", gap: 3, marginTop: 10 }}>
        {Array.from({ length: 20 }, (_, i) => (
          <span key={i} style={{ flex: 1, height: 6, background: i < Math.round(v / 5) ? "var(--text)" : "var(--line-2)" }} />
        ))}
      </div>
    </div>
  );
}

export function BasketPage({ id }: { id: string }) {
  const b = BASKETS.find((x) => x.id === id) ?? BASKETS[0];
  const tr = tracking(b);
  const [range, setRange] = useState<"7D" | "30D">("30D");
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  const [amt, setAmt] = useState("");
  const sl = range === "7D" ? -7 : 0;
  const market = tr.market.slice(sl);
  const nav = tr.nav.slice(sl);
  const price = tr.market[tr.market.length - 1];
  const navNow = tr.nav[tr.nav.length - 1];
  const v = parseFloat(amt) || 0;
  const month = (b.history[b.history.length - 1] / b.history[0] - 1) * 100;
  const token = `0x${(b.id.length * 7919).toString(16).padStart(4, "0")}…${b.symbol.toLowerCase()}`;

  return (
    <div className="wrap" style={{ paddingTop: 32 }}>
      <div className="mono dim" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, letterSpacing: "0.08em" }}>
        <a href="#/markets">MARKETS</a> <ChevronRight size={13} /> <span className="muted">{b.name.toUpperCase()}</span>
      </div>

      {/* header: the token, its price, the numbers on hairlines */}
      <div style={{ display: "flex", alignItems: "center", gap: 20, marginTop: 40 }}>
        <BasketMark basket={b} size={72} />
        <div>
          <h1 className="display" style={{ fontSize: 64 }}>
            {b.name} <span className="dim" style={{ fontFamily: "var(--f-text)", fontSize: 22, letterSpacing: 0 }}>{b.symbol}</span>
          </h1>
          <div className="muted" style={{ fontSize: 15, marginTop: 8 }}>
            {b.blurb} · by {b.creator} · {CHAIN.name}
          </div>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 16, marginTop: 36, flexWrap: "wrap" }}>
        <span className="figure" style={{ fontSize: 64 }}>
          {usd(price)}
        </span>
        <Change v={b.change24h} />
        <span className="dim" style={{ fontSize: 14 }}>
          NAV {usd(navNow)} · {tr.premiumNow >= 0 ? "+" : "−"}
          {Math.abs(tr.premiumNow).toFixed(2)}% {tr.premiumNow >= 0 ? "premium" : "discount"}
        </span>
      </div>
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 40 }}>
        <Stat label="30 days" value={<Change v={month} digits={1} />} />
        <Stat label="This week" value={<Change v={weekReturn(b)} digits={1} />} />
        <Stat label="In League" value={usd(b.staked, 0)} />
        <Stat label="Holders" value={b.holders} />
      </div>

      {/* token vs what's inside, and trade */}
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 380px", gap: 24, marginTop: 64, position: "relative" }}>
                        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "end", flexWrap: "wrap", gap: 16 }}>
            <div>
              <div className="display" style={{ fontSize: 36 }}>
                Token vs <span className="serif">what's inside</span>
              </div>
              <div style={{ display: "flex", gap: 20, marginTop: 14, fontSize: 13 }} className="muted">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 16, height: 2, background: "var(--text)" }} /> ${b.symbol} price
                </span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 16, height: 0, borderTop: "2px dashed var(--accent)" }} /> NAV (the stocks inside)
                </span>
              </div>
            </div>
            <div className="filters">
              {(["7D", "30D"] as const).map((r) => (
                <button key={r} className={range === r ? "on" : undefined} onClick={() => setRange(r)}>
                  {r}
                </button>
              ))}
            </div>
          </div>
          <div style={{ marginTop: 28 }}>
            <DualChart market={market} nav={nav} />
          </div>
          <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 1fr 1fr", gap: 28, marginTop: 32, alignItems: "end" }}>
            <div className="ruled">
              <Score v={tr.score} />
            </div>
            <Stat label="Premium now" value={`${tr.premiumNow >= 0 ? "+" : "−"}${Math.abs(tr.premiumNow).toFixed(2)}%`} />
            <Stat label="Avg gap, 30d" value={`${tr.meanAbs.toFixed(2)}%`} />
            <Stat label="Max gap, 30d" value={`${tr.maxAbs.toFixed(2)}%`} />
          </div>
          <p className="dim" style={{ fontSize: 13, margin: "20px 0 0" }}>
            Anyone can mint or redeem at NAV, so the gap stays small. Market series is demo data until the token trades.
          </p>
        </div>

        <div className="plate plate-lit" style={{ padding: 24, alignSelf: "start", position: "sticky", top: 80 }}>
          <div className="tabs" style={{ gap: 32 }}>
            {(["Buy", "Sell"] as const).map((s) => (
              <button key={s} className={side === s ? "on" : undefined} onClick={() => setSide(s)}>
                {s}
              </button>
            ))}
          </div>
          <label className="eyebrow" style={{ display: "block", margin: "28px 0 10px" }}>
            Amount
          </label>
          <div style={{ position: "relative" }}>
            <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", paddingRight: 74, fontSize: 22 }} />
            <span className="mono dim" style={{ position: "absolute", right: 18, top: 19, fontSize: 13 }}>
              {CHAIN.dollar}
            </span>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            {[25, 100, 500].map((q) => (
              <button key={q} className="mono" onClick={() => setAmt(String(q))} style={{ flex: 1, height: 32, border: "1px solid var(--line-2)", borderRadius: 2, background: "var(--bg-2)", fontSize: 12, color: "var(--text-2)" }}>
                ${q}
              </button>
            ))}
          </div>
          <div style={{ display: "grid", gap: 12, fontSize: 14, margin: "24px 0" }}>
            {[
              [side === "Buy" ? "You get" : "You sell", `${(side === "Buy" ? (v * (1 - FEE)) / price : v / price).toFixed(4)} ${b.symbol}`],
              ["Fee", usd(v * FEE)],
              ["Route", `${b.parts.length} stock swaps`],
            ].map(([k, val]) => (
              <div key={k} style={{ display: "flex", justifyContent: "space-between" }}>
                <span className="muted">{k}</span>
                <span className="num">{val}</span>
              </div>
            ))}
          </div>
          <button className="btn btn-white" style={{ width: "100%" }} disabled={!v}>
            {side} {b.name}
          </button>
          <hr className="divider" style={{ margin: "24px 0 18px" }} />
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }} className="mono">
            <span className="dim">TOKEN</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {token} <Copy size={13} />
            </span>
          </div>
        </div>
      </div>

      {/* inside, as certificates */}
      <section style={{ marginTop: 96 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "end" }}>
          <div>
            <div className="eyebrow">Inside · {b.mode}</div>
            <h2 className="display h3" style={{ marginTop: 16 }}>
              {b.parts.length} stocks, <span className="serif">held for you.</span>
            </h2>
          </div>
          <span className="mono dim hide-sm" style={{ fontSize: 12 }}>
            REDEEM ANY TIME · NO FEE
          </span>
        </div>
        <div style={{ display: "flex", gap: 20, marginTop: 36, flexWrap: "wrap" }}>
          {b.parts.map((p, i) => (
            <Reveal key={p.t} delay={i * 80}>
              <StockCert t={p.t} size="md" weight={p.w} onClick={() => go(`/stock/${p.t}`)} />
              <div style={{ marginTop: 16, height: 2, background: "var(--line-2)" }}>
                <div style={{ height: 2, width: `${p.w * 2}%`, maxWidth: "100%", background: "var(--text)" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginTop: 10 }}>
                <span className="muted">{p.w}% weight</span>
                <span>{usd((navNow * p.w) / 100)}</span>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 96 }}>
        <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 32 }}>
          {[
            ["01", "Rider", "Holds the same stocks forever. Never trades."],
            ["02", "Redeem", "Burn the token, receive the stocks. No fee."],
            ["03", "Priced live", `Chainlink feeds for ${b.parts.map((p) => p.t).join(", ")}.`],
          ].map(([n, k, t]) => (
            <div key={k} className="ruled">
              <div className="rank">{Number(n)}</div>
              <div className="display" style={{ fontSize: 30, marginTop: 20 }}>{k}</div>
              <div className="muted" style={{ marginTop: 8, fontSize: 15 }}>
                {t}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
