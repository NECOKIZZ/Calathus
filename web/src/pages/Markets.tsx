import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { BASKETS, STOCKS, PRICES_AT, usd } from "../data";
import { round } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketMark, Change, StockLogo, go } from "../components/shared";

const TAGS: Record<string, string[]> = {
  "ai-kings": ["Tech", "Chips"],
  "core-four": ["Core"],
  "big-tech": ["Tech", "Core"],
  "chip-stack": ["Chips"],
  frontier: ["Bold"],
  steady: ["Core"],
};
const FILTERS = ["All", "Tech", "Chips", "Core", "Bold"];
const month = (h: number[]) => (h[h.length - 1] / h[0] - 1) * 100;

function Panel({ title, children, href }: { title: string; children: React.ReactNode; href?: string }) {
  return (
    <div className="glass" style={{ padding: "20px 20px 16px" }}>
      <a href={href} style={{ display: "inline-flex", alignItems: "center", gap: 2, fontWeight: 600, fontSize: 15 }}>
        {title} {href && <ChevronRight size={16} />}
      </a>
      <div style={{ marginTop: 16 }}>{children}</div>
    </div>
  );
}

export function Markets() {
  const [tab, setTab] = useState<"Baskets" | "Stocks">("Baskets");
  const [f, setF] = useState("All");
  const r = round();
  const top = [...BASKETS].sort((a, b) => month(b.history) - month(a.history)).slice(0, 3);
  const movers = [...BASKETS].sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h)).slice(0, 3);
  const rows = BASKETS.filter((b) => f === "All" || TAGS[b.id]?.includes(f));
  const stocks = Object.values(STOCKS).sort((a, b) => a.ticker.localeCompare(b.ticker));

  const mini = (list: typeof BASKETS, val: (b: (typeof BASKETS)[number]) => number) =>
    list.map((b) => (
      <div key={b.id} onClick={() => go(`/basket/${b.id}`)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", cursor: "pointer", fontSize: 14 }}>
        <BasketMark basket={b} size={26} />
        <span style={{ flex: 1 }}>{b.name}</span>
        <span className="num">{usd(b.price)}</span>
        <span style={{ width: 64, textAlign: "right" }}>
          <Change v={val(b)} digits={1} />
        </span>
      </div>
    ));

  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: 40 }}>
        Markets
      </h1>

      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 16, marginTop: 32, position: "relative" }}>
        <span className="glow glow-a" style={{ width: 640, height: 260, left: "10%", top: 0 }} />
        <span className="glow glow-c" style={{ width: 300, height: 220, right: 0, top: 20 }} />
        <Panel title="Top this month">{mini(top, (b) => month(b.history))}</Panel>
        <Panel title="Moving today">{mini(movers, (b) => b.change24h)}</Panel>
        <Panel title="League" href="#/league">
          <div className="dim" style={{ fontSize: 13 }}>
            Pot so far
          </div>
          <div className="num" style={{ fontSize: 28, fontWeight: 700, margin: "2px 0 12px" }}>
            {usd(r.pot)}
          </div>
          <div style={{ height: 4, background: "var(--line)", borderRadius: 2 }}>
            <div style={{ height: 4, width: `${r.elapsed * 100}%`, background: "var(--accent)", borderRadius: 2 }} />
          </div>
          <div className="dim" style={{ fontSize: 13, marginTop: 8 }}>
            Ends in {r.endsIn}
          </div>
        </Panel>
        <Panel title="Prices">
          <div style={{ fontSize: 14, display: "grid", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Source</span>
              <span>Chainlink</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Chain</span>
              <span>Robinhood</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Updated</span>
              <span className="num">{new Date(PRICES_AT).toUTCString().slice(17, 22)} UTC</span>
            </div>
          </div>
        </Panel>
      </div>

      <div className="tabs" style={{ marginTop: 56 }}>
        {(["Baskets", "Stocks"] as const).map((t) => (
          <button key={t} className={tab === t ? "on" : undefined} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>

      {tab === "Baskets" ? (
        <>
          <div className="filters" style={{ margin: "20px 0 28px" }}>
            {FILTERS.map((x) => (
              <button key={x} className={f === x ? "on" : undefined} onClick={() => setF(x)}>
                {x}
              </button>
            ))}
          </div>
          <BasketTable rows={rows} />
        </>
      ) : (
        <div style={{ overflowX: "auto", margin: "28px -16px 0" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="r">Price</th>
                <th className="r">24h</th>
                <th className="r hide-sm">In baskets</th>
                <th className="r">Action</th>
              </tr>
            </thead>
            <tbody>
              {stocks.map((s) => {
                const n = BASKETS.filter((b) => b.parts.some((p) => p.t === s.ticker)).length;
                return (
                  <tr key={s.ticker}>
                    <td>
                      <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <StockLogo t={s.ticker} size={30} />
                        <span>
                          <span style={{ display: "block", fontWeight: 600 }}>{s.ticker}</span>
                          <span className="dim" style={{ display: "block", fontSize: 13 }}>
                            {s.name}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="r num">{usd(s.price)}</td>
                    <td className="r">
                      <Change v={s.change24h} />
                    </td>
                    <td className="r num hide-sm">{n || "—"}</td>
                    <td className="r">
                      <a href="#/create" style={{ color: "var(--accent)", fontWeight: 600, fontSize: 14 }}>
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
  );
}
