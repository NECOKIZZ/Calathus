import { useState } from "react";
import { Plus, Minus, Check, X } from "lucide-react";
import { BASKETS, STOCKS, basketById, usd } from "../data";
import { round, standings } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketMark, Change, Line, SectionHead, StockLogo, go } from "../components/shared";

// ------------------------------------------------------------------ hero
function HeroCard() {
  const b = basketById("ai-kings");
  return (
    <div style={{ position: "relative", width: 480, height: 540, flex: "none" }} className="hide-md">
      {/* solid shapes the glass sits on */}
      {/* forest goes behind the glass; chartreuse only touches its edge, so text stays clear */}
      <div style={{ position: "absolute", right: 0, top: 0, width: 330, height: 330, background: "var(--forest)", borderRadius: 12 }} />
      <div style={{ position: "absolute", left: 8, bottom: 56, width: 96, height: 96, background: "var(--lime)", borderRadius: "50%" }} />
      <div className="glass" style={{ position: "absolute", left: 104, top: 56, width: 360, padding: 28 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <BasketMark basket={b} size={40} />
          <div>
            <div style={{ fontWeight: 600 }}>{b.name}</div>
            <div className="dim" style={{ fontSize: 13 }}>
              {b.parts.length} stocks
            </div>
          </div>
        </div>
        <div className="num" style={{ fontSize: 40, fontWeight: 700, marginTop: 24, letterSpacing: "-0.02em" }}>
          {usd(b.price)}
        </div>
        <div style={{ fontSize: 14 }}>
          <Change v={b.change24h} /> <span className="dim">today</span>
        </div>
        <div style={{ margin: "22px 0 18px" }}>
          <Line data={b.history} w={302} h={84} stroke={2} />
        </div>
        <div style={{ display: "grid", gap: 12 }}>
          {b.parts.map((p) => (
            <div key={p.t} style={{ display: "grid", gridTemplateColumns: "24px 56px 1fr 40px", alignItems: "center", gap: 10, fontSize: 14 }}>
              <StockLogo t={p.t} size={22} />
              <span>{p.t}</span>
              <span style={{ height: 4, background: "var(--line)", borderRadius: 2 }}>
                <span style={{ display: "block", height: 4, width: `${p.w * 2}%`, background: "var(--lime)", borderRadius: 2 }} />
              </span>
              <span className="r num muted" style={{ textAlign: "right" }}>
                {p.w}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <section className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 48, paddingTop: 96 }}>
      <div style={{ maxWidth: 620 }}>
        <h1 className="display h1">
          Own the market.
          <br />
          One basket
          <br />
          at a time.
        </h1>
        <p className="lead" style={{ maxWidth: 480 }}>
          Real tokenized stocks, held on-chain. Redeem any time.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            go("/markets");
          }}
          className="hero-form"
          style={{ display: "flex", gap: 16, marginTop: 40, flexWrap: "wrap" }}
        >
          <input className="field" type="email" placeholder="Enter email" aria-label="Email" style={{ width: 280 }} />
          <button className="btn btn-white" style={{ height: 56, padding: "0 32px" }}>
            Get started
          </button>
        </form>
        <div style={{ display: "flex", gap: "12px 36px", marginTop: 64, alignItems: "center", flexWrap: "wrap" }}>
          {["Robinhood Chain", "Base", "Elysium"].map((c) => (
            <span key={c} style={{ fontVariationSettings: '"wdth" 125', fontWeight: 600, fontSize: 13, letterSpacing: "0.12em", color: "var(--text-2)", whiteSpace: "nowrap" }}>
              {c.toUpperCase()}
            </span>
          ))}
        </div>
      </div>
      <HeroCard />
    </section>
  );
}

// ------------------------------------------------------------------ builder showcase
const PICKS = ["NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSM", "AMD", "TSLA", "SPY", "QQQ", "MU"];

export function Builder() {
  const [chosen, setChosen] = useState<string[]>(["NVDA", "MSFT", "TSM"]);
  const toggle = (t: string) => setChosen((c) => (c.includes(t) ? c.filter((x) => x !== t) : c.length >= 10 ? c : [...c, t]));
  const w = chosen.length ? Math.floor(100 / chosen.length) : 0;
  const ok = chosen.length >= 3;
  return (
    <div style={{ position: "relative", marginTop: 72 }}>
      <div style={{ position: "absolute", left: 64, right: 64, top: -28, bottom: -28, background: "var(--forest)", borderRadius: 12 }} />
      <div className="glass stack-sm" style={{ position: "relative", display: "grid", gridTemplateColumns: "1.2fr 1fr", minHeight: 460 }}>
        <div style={{ padding: 32, borderRight: "1px solid var(--line)" }}>
          <div className="dim" style={{ fontSize: 13, marginBottom: 16 }}>
            Stocks
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
            {PICKS.filter((t) => STOCKS[t]).map((t) => {
              const on = chosen.includes(t);
              return (
                <button
                  key={t}
                  onClick={() => toggle(t)}
                  style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 8, textAlign: "left", background: on ? "var(--hover)" : undefined }}
                >
                  <StockLogo t={t} size={28} />
                  <span style={{ flex: 1 }}>
                    <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{t}</span>
                    <span className="dim num" style={{ display: "block", fontSize: 12 }}>
                      {usd(STOCKS[t].price)}
                    </span>
                  </span>
                  <span style={{ color: on ? "var(--lime)" : "var(--text-3)" }}>{on ? <Check size={18} /> : <Plus size={18} />}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ padding: 32, display: "flex", flexDirection: "column" }}>
          <div className="dim" style={{ fontSize: 13, marginBottom: 16 }}>
            Your basket
          </div>
          <div style={{ display: "grid", gap: 14, flex: 1, alignContent: "start" }}>
            {chosen.map((t, i) => (
              <div key={t} style={{ display: "grid", gridTemplateColumns: "28px 60px 1fr 44px 20px", alignItems: "center", gap: 10, fontSize: 14 }}>
                <StockLogo t={t} size={24} />
                <span>{t}</span>
                <span style={{ height: 4, background: "var(--line)", borderRadius: 2 }}>
                  <span style={{ display: "block", height: 4, width: `${w + (i === 0 ? 100 - w * chosen.length : 0)}%`, background: "var(--lime)", borderRadius: 2 }} />
                </span>
                <span className="num muted" style={{ textAlign: "right" }}>
                  {w + (i === 0 ? 100 - w * chosen.length : 0)}%
                </span>
                <button onClick={() => toggle(t)} aria-label={`Remove ${t}`} className="dim">
                  <X size={15} />
                </button>
              </div>
            ))}
            {!chosen.length && <span className="dim">Pick at least 3.</span>}
          </div>
          <hr className="divider" style={{ margin: "20px 0" }} />
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 20 }}>
            <span className="muted">Seed</span>
            <span className="num">$10.00</span>
          </div>
          <button className="btn btn-lime" disabled={!ok} style={{ opacity: ok ? 1 : 0.4 }} onClick={() => go("/create")}>
            {ok ? "Create basket" : `Add ${3 - chosen.length} more`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ league teaser
function LeagueTeaser() {
  const r = round();
  const table = standings(r.pot).slice(0, 5);
  return (
    <section className="wrap section">
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 1.15fr", gap: 72, alignItems: "center" }}>
        <div>
          <h2 className="display h2" style={{ textAlign: "left" }}>
            Play the week.
          </h2>
          <p className="lead" style={{ maxWidth: 400 }}>
            Stake your shares. The best baskets split the pot every Monday.
          </p>
          <div style={{ display: "flex", gap: 48, marginTop: 40 }}>
            <div>
              <div className="dim" style={{ fontSize: 13 }}>
                Pot so far
              </div>
              <div className="num" style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>
                {usd(r.pot)}
              </div>
            </div>
            <div>
              <div className="dim" style={{ fontSize: 13 }}>
                Ends in
              </div>
              <div className="num" style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>
                {r.endsIn}
              </div>
            </div>
          </div>
          <a href="#/league" className="btn btn-line" style={{ marginTop: 40 }}>
            Open the League
          </a>
        </div>
        <div style={{ position: "relative" }}>
          <div style={{ position: "absolute", right: -28, bottom: -28, width: "62%", height: "70%", background: "var(--forest)", borderRadius: 12 }} className="hide-sm" />
          <div className="glass" style={{ position: "relative", padding: "12px 12px" }}>
            {table.map((x) => (
              <div key={x.b.id} onClick={() => go(`/basket/${x.b.id}`)} style={{ display: "grid", gridTemplateColumns: "28px 40px 1fr auto auto", gap: 14, alignItems: "center", padding: "14px 12px", cursor: "pointer", borderRadius: 8 }}>
                <span className="num" style={{ color: x.rank === 1 ? "var(--lime)" : "var(--text-3)", fontWeight: 600 }}>
                  {x.rank}
                </span>
                <BasketMark basket={x.b} size={36} />
                <span style={{ fontWeight: 600 }}>{x.b.name}</span>
                <Change v={x.r} />
                <span className="num muted" style={{ width: 70, textAlign: "right" }}>
                  {x.wins ? usd(x.prize) : "—"}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ numbers + FAQ
function Numbers() {
  const items: [string, string][] = [
    [String(Object.keys(STOCKS).length), "stocks and funds"],
    ["3", "chains"],
    ["0%", "to mint or redeem in kind"],
  ];
  return (
    <section className="wrap section">
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}>
        {items.map(([n, l], i) => (
          <div key={l} style={{ padding: "48px 32px", borderLeft: i ? "1px solid var(--line)" : undefined }}>
            <div className="display" style={{ fontSize: 64 }}>
              {n}
            </div>
            <div className="muted" style={{ marginTop: 8 }}>
              {l}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const FAQ: [string, string][] = [
  ["What is a basket?", "A token that holds real tokenized stocks in fixed amounts. One share is a slice of everything inside."],
  ["Can I get the stocks out?", "Yes. Redeem a basket any time and receive the stock tokens it holds, with no fee."],
  ["Where do prices come from?", "Chainlink feeds for each stock token, including dividends."],
  ["How does the League work?", "Stake shares and pay 0.02% a day. Each week the top half of baskets split the pot, most to first place."],
  ["Who can use Calathus?", "Holders of tokenized stocks outside the US, on Robinhood Chain and Base, with Elysium next."],
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section className="wrap section">
      <h2 className="display h2">Questions</h2>
      <div style={{ marginTop: 64 }}>
        {FAQ.map(([q, a], i) => (
          <div key={q} style={{ borderBottom: "1px solid var(--line)" }}>
            <button onClick={() => setOpen(open === i ? null : i)} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "28px 0", fontSize: 22, textAlign: "left" }} aria-expanded={open === i}>
              {q}
              {open === i ? <Minus size={20} /> : <Plus size={20} />}
            </button>
            {open === i && (
              <p className="muted" style={{ margin: "-8px 0 28px", fontSize: 17, maxWidth: 720 }}>
                {a}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function Home() {
  return (
    <>
      <Hero />
      <section className="wrap section">
        <SectionHead title="Popular baskets" link={{ href: "#/markets", label: "All markets" }} />
        <BasketTable rows={BASKETS.slice(0, 5)} compact />
      </section>
      <section className="wrap section">
        <h2 className="display h2">Build your own</h2>
        <p className="lead center">Pick stocks. Set weights. Seed it with $10.</p>
        <Builder />
      </section>
      <LeagueTeaser />
      <Numbers />
      <Faq />
    </>
  );
}
