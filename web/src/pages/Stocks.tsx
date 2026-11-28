import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { CURRENT } from "../chains";
import { STOCKS, basketsWith, stockHistory, usd, PRICES_AT } from "../data";
import { StockCert } from "../components/Cert";
import { BasketTable } from "../components/BasketTable";
import { Change, Line, Reveal, Stat, go } from "../components/shared";

export function Stocks() {
  const [f, setF] = useState<"All" | "Stocks" | "Funds">("All");
  const [sort, setSort] = useState<"A–Z" | "Movers">("A–Z");
  let list = Object.values(STOCKS).filter((s) => f === "All" || (f === "Funds" ? s.kind === "etf" : s.kind !== "etf"));
  list = sort === "A–Z" ? list.sort((a, b) => a.ticker.localeCompare(b.ticker)) : list.sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h));
  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <div className="eyebrow">{CURRENT.name} · {CURRENT.priceSource} prices</div>
      <h1 className="display" style={{ fontSize: 56, marginTop: 16 }}>
        Stocks, <span className="serif">as tokens.</span>
      </h1>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 40, flexWrap: "wrap", gap: 16 }}>
        <div className="filters">
          {(["All", "Stocks", "Funds"] as const).map((x) => (
            <button key={x} className={f === x ? "on" : undefined} onClick={() => setF(x)}>
              {x}
            </button>
          ))}
        </div>
        <div className="filters">
          {(["A–Z", "Movers"] as const).map((x) => (
            <button key={x} className={sort === x ? "on" : undefined} onClick={() => setSort(x)}>
              {x}
            </button>
          ))}
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "28px 20px", marginTop: 36, justifyItems: "center" }}>
        {list.map((s, i) => (
          <Reveal key={s.ticker} delay={(i % 6) * 50}>
            <StockCert t={s.ticker} size="md" onClick={() => go(`/stock/${s.ticker}`)} />
          </Reveal>
        ))}
      </div>
      <p className="dim" style={{ fontSize: 13, marginTop: 40 }}>
        {Object.values(STOCKS).some((x) => x.live)
          ? `Prices and 24h change: live from the ${CURRENT.priceSource} feeds on ${CURRENT.name}.`
          : `Prices: ${CURRENT.priceSource}, ${new Date(PRICES_AT).toUTCString().slice(5, 22)} UTC · 24h change and charts are demo data on this chain`}
      </p>
    </div>
  );
}

export function StockPage({ t }: { t: string }) {
  const s = STOCKS[t] ?? Object.values(STOCKS)[0];
  const hist = stockHistory(s.ticker);
  const month = (hist[hist.length - 1] / hist[0] - 1) * 100;
  const inside = basketsWith(s.ticker);
  return (
    <div className="wrap" style={{ paddingTop: 32 }}>
      <div className="mono dim" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, letterSpacing: "0.08em" }}>
        <a href="#/stocks">STOCKS</a> <ChevronRight size={13} /> <span className="muted">{s.ticker}</span>
      </div>
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 64, marginTop: 32, alignItems: "start" }}>
        <Reveal>
          <StockCert t={s.ticker} size="lg" style={{ transform: "rotate(-3deg)" }} />
        </Reveal>
        <div>
          <div className="eyebrow">
            {s.ticker} · {s.kind === "etf" ? "Fund" : "Stock"} token · {CURRENT.name}
          </div>
          <h1 className="display" style={{ fontSize: 64, marginTop: 16 }}>
            {s.name}
          </h1>
          <div style={{ display: "flex", alignItems: "baseline", gap: 18, marginTop: 24 }}>
            <span className="figure" style={{ fontSize: 56 }}>
              {usd(s.price)}
            </span>
            <Change v={s.change24h} />
          </div>
          <div style={{ marginTop: 32, paddingTop: 20, borderTop: "1px solid var(--line)" }}>
            <Line data={hist} w={760} h={220} stroke={2} />
          </div>
          <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 32, marginTop: 32 }}>
            <Stat label="30 days" value={<Change v={month} digits={1} />} />
            <Stat label="Price source" value={CURRENT.priceSource} />
            <Stat label="Includes" value="Dividends" />
            <Stat label="In baskets" value={inside.length} />
          </div>
          <div className="mono dim" style={{ fontSize: 12, marginTop: 28 }}>
            TOKEN {s.token}
          </div>
        </div>
      </div>
      {inside.length > 0 && (
        <section style={{ marginTop: 96 }}>
          <h2 className="display h3">
            In {inside.length} basket{inside.length > 1 ? "s" : ""}
          </h2>
          <div style={{ marginTop: 28 }}>
            <BasketTable rows={inside} compact />
          </div>
        </section>
      )}
    </div>
  );
}
