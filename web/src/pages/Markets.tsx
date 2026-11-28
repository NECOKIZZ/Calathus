import { useState } from "react";
import { BASKETS, STOCKS, PRICES_AT, usd } from "../data";
import { round } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketMark, Change, Stat, StockLogo, go } from "../components/shared";
import { CURRENT } from "../chains";

const TAGS: Record<string, string[]> = {
  "ai-kings": ["Tech", "Chips"],
  "core-four": ["Core"],
  "big-tech": ["Tech", "Core"],
  "chip-stack": ["Chips"],
  frontier: ["Bold"],
  steady: ["Core"],
};
const FILTERS = ["Any", "Tech", "Chips", "Core", "Bold"];

/** A side list with a title row on a hairline (Montra's "Moving now"). */
function Rail({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", paddingBottom: 14 }}>
        <span style={{ fontWeight: 500 }}>{title}</span>
        {note && <span className="dim" style={{ fontSize: 13 }}>{note}</span>}
      </div>
      {children}
    </div>
  );
}

export function Markets() {
  const [tab, setTab] = useState<"Baskets" | "Stocks">("Baskets");
  const [f, setF] = useState("Any");
  const r = round();
  const movers = [...BASKETS].sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h)).slice(0, 5);
  const rows = BASKETS.filter((b) => f === "Any" || TAGS[b.id]?.includes(f));
  const stocks = Object.values(STOCKS).sort((a, b) => a.ticker.localeCompare(b.ticker));
  // held in baskets: from the chain when live (NAV × shares); a demo estimate in preview
  const tvl = BASKETS.reduce((s, b) => s + (b.address ? b.price * (b.supply ?? 0) : b.staked * 3.2), 0);

  return (
    <div className="wrap" style={{ paddingTop: 56 }}>
      <h1 className="display" style={{ fontSize: 56 }}>
        Markets
      </h1>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 40 }}>
        <Stat label="Held in baskets" value={usd(tvl, 0)} sub={`${BASKETS.length} basket${BASKETS.length === 1 ? "" : "s"}`} />
        <Stat label="League pot" value={usd(r.pot)} sub={`Ends in ${r.endsIn}`} />
        <Stat label="Stocks" value={Object.keys(STOCKS).length} sub={`with ${CURRENT.priceSource} prices`} />
        <Stat label="Prices" value={Object.values(STOCKS).some((x) => x.live) ? "Live" : `${new Date(PRICES_AT).toUTCString().slice(17, 22)}`} sub={Object.values(STOCKS).some((x) => x.live) ? `${CURRENT.priceSource} feeds · ${CURRENT.name}` : `UTC snapshot · ${CURRENT.name}`} />
      </div>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 288px", gap: 48, marginTop: 88 }}>
        <div>
          <div className="tabs">
            {(["Baskets", "Stocks"] as const).map((t) => (
              <button key={t} className={tab === t ? "on" : undefined} onClick={() => setTab(t)}>
                {t}
              </button>
            ))}
          </div>

          {tab === "Baskets" ? (
            <>
              <div className="filters" style={{ margin: "20px 0 20px" }}>
                {FILTERS.map((x) => (
                  <button key={x} className={f === x ? "on" : undefined} onClick={() => setF(x)}>
                    {x}
                  </button>
                ))}
              </div>
              <BasketTable rows={rows} compact />
            </>
          ) : (
            <div style={{ overflowX: "auto", margin: "20px -12px 0" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th style={{ width: 32 }}>#</th>
                    <th>Stock</th>
                    <th className="r">Price</th>
                    <th className="r">24h</th>
                    <th className="r hide-sm">In baskets</th>
                    <th className="r" />
                  </tr>
                </thead>
                <tbody>
                  {stocks.map((s, i) => {
                    const n = BASKETS.filter((b) => b.parts.some((p) => p.t === s.ticker)).length;
                    return (
                      <tr key={s.ticker} onClick={() => go(`/stock/${s.ticker}`)}>
                        <td className="rank">{i + 1}</td>
                        <td>
                          <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                            <StockLogo t={s.ticker} size={32} />
                            <span>
                              <span style={{ fontWeight: 500 }}>{s.name}</span> <span className="dim">{s.ticker}</span>
                            </span>
                          </span>
                        </td>
                        <td className="r num">{usd(s.price)}</td>
                        <td className="r">
                          <Change v={s.change24h} />
                        </td>
                        <td className="r num hide-sm">{n || "—"}</td>
                        <td className="r">
                          <a href="#/create" className="btn-text" style={{ height: "auto", fontSize: 14 }} onClick={(e) => e.stopPropagation()}>
                            Add to basket
                          </a>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="hide-md" style={{ display: "grid", gap: 56, alignContent: "start" }}>
          <Rail title="Moving now" note="24h">
            {movers.map((b, i) => (
              <div key={b.id} onClick={() => go(`/basket/${b.id}`)} style={{ display: "grid", gridTemplateColumns: "20px 32px 1fr auto", alignItems: "center", gap: 12, padding: "12px 0", cursor: "pointer" }}>
                <span className="dim" style={{ fontSize: 14 }}>{i + 1}</span>
                <BasketMark basket={b} size={32} />
                <span style={{ lineHeight: 1.3 }}>
                  <span style={{ display: "block", fontWeight: 500, fontSize: 15 }}>{b.name}</span>
                  <span className="dim" style={{ fontSize: 13 }}>{b.address ? `${b.parts.length} stocks` : `${b.holders} holders`}</span>
                </span>
                <span style={{ textAlign: "right", lineHeight: 1.3 }}>
                  <span className="num" style={{ display: "block", fontSize: 15 }}>{usd(b.price)}</span>
                  <Change v={b.change24h} />
                </span>
              </div>
            ))}
          </Rail>
          <Rail title="League" note={`Ends in ${r.endsIn}`}>
            <div className="ruled">
              <div className="muted" style={{ fontSize: 14 }}>Pot so far</div>
              <div className="figure" style={{ fontSize: 40, marginTop: 10 }}>{usd(r.pot)}</div>
              <div style={{ height: 2, background: "var(--line-2)", marginTop: 18 }}>
                <div style={{ height: 2, width: `${r.elapsed * 100}%`, background: "var(--text)" }} />
              </div>
              <a href="#/league" className="btn-text" style={{ height: "auto", marginTop: 18, fontSize: 14 }}>
                See the table
              </a>
            </div>
          </Rail>
        </aside>
      </div>
    </div>
  );
}
