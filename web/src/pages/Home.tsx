import { useEffect, useRef, useState } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { Plus, Minus, X, ArrowRight } from "lucide-react";
import { BASKETS, STOCKS, basketById, tracking, usd } from "../data";
import { round, standings } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketCert, StockCert } from "../components/Cert";
import { BasketMark, Change, Reveal, SectionHead, go } from "../components/shared";
import { ABOUT } from "../stockInfo";

// ------------------------------------------------------------------ hero: a hand of stock cards on the basket
// Kickoff's deck: cards fanned 7° apart, each dropping a little further out. Hover a card and it lifts,
// straightens and comes to the front, and a read-out types itself out above it.
const HAND = ["NVDA", "MSFT", "TSLA", "GOOGL", "SPY"];

function useTypewriter(text: string, speed: number, run: boolean) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!run) return; // keep what's typed while the read-out fades out
    setN(0);
    const id = setInterval(() => setN((k) => (k >= text.length ? (clearInterval(id), k) : k + 1)), speed);
    return () => clearInterval(id);
  }, [text, speed, run]);
  return text.slice(0, n);
}

/** The read-out: a small square panel over the card, a leader line down to it, text typed in.
    It stays mounted so it can fade out as smoothly as it fades in. */
function Readout({ t, tilt, active }: { t: string; tilt: number; active: boolean }) {
  const s = STOCKS[t];
  const head = `${t} · ${usd(s.price)} · ${s.change24h >= 0 ? "▲" : "▼"} ${Math.abs(s.change24h).toFixed(2)}%`;
  const body = ABOUT[t] ?? s.name;
  const typedHead = useTypewriter(head, 14, active);
  const typedBody = useTypewriter(body, 18, active && typedHead.length === head.length);
  const done = typedBody.length === body.length;
  return (
    <div className={`readout${active ? " on" : ""}`} style={{ ["--r" as string]: `${-tilt}deg` }} aria-hidden={!active}>
      <div className="readout-box">
        <div className="readout-head">{typedHead}</div>
        <div className="readout-body">
          {typedBody}
          {active && !done && <span className="readout-cursor" />}
        </div>
      </div>
      <span className="readout-line" />
      <span className="readout-dot" />
    </div>
  );
}

function Fan() {
  const [hover, setHover] = useState<number | null>(null);
  const [dealt, setDealt] = useState(false);
  const [settled, setSettled] = useState(false); // the deal-in stagger is only for the first deal
  useEffect(() => {
    const a = setTimeout(() => setDealt(true), 150);
    const b = setTimeout(() => setSettled(true), 1200);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, []);
  const mid = (HAND.length - 1) / 2;
  return (
    <div className="hide-md" style={{ display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "120px 44px 170px", flex: "none" }}>
      {HAND.map((t, i) => {
        const off = i - mid;
        const h = hover === i;
        const rot = off * 7;
        const ty = Math.abs(off) * 18;
        return (
          <div
            key={t}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            onClick={() => go(`/stock/${t}`)}
            className={`hand-card${h ? " is-up" : ""}`}
            style={{
              margin: "0 -44px",
              zIndex: h ? 50 : 20 - Math.abs(Math.round(off * 2)),
              transitionDelay: dealt && !settled ? `${Math.abs(off) * 70}ms` : "0ms",
              transform: dealt ? `translateY(${ty - (h ? 26 : 0)}px) rotate(${h ? rot * 0.4 : rot}deg) scale(${h ? 1.05 : 1})` : "translateY(90px) rotate(0deg) scale(.9)",
              opacity: dealt ? 1 : 0,
            }}
          >
            <Readout t={t} tilt={rot * 0.4} active={h} />
            <StockCert t={t} size="lg" />
          </div>
        );
      })}
    </div>
  );
}

/** Tablets and phones: the same idea, small and still. */
function MiniFan() {
  return (
    <div className="show-md" style={{ position: "relative", height: 300, marginTop: 48, justifyContent: "center" }}>
      {["NVDA", "GOOGL", "MSFT"].map((t, i) => (
        <div key={t} style={{ position: "absolute", top: 0, left: "50%", transform: `translateX(calc(-50% + ${(i - 1) * 54}px)) rotate(${(i - 1) * 10}deg)`, transformOrigin: "50% 120%" }}>
          <StockCert t={t} size="md" />
        </div>
      ))}
    </div>
  );
}

/** The hero sits on a woven basket, fading into the page. */
function Desk({ children }: { children: React.ReactNode }) {
  return <div className="basket-bg">{children}</div>;
}

function Hero() {
  return (
    <Desk>
    <section className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: "calc(100vh - 108px)", padding: "72px 32px 48px", position: "relative", zIndex: 2 }}>
      <div style={{ maxWidth: 640, position: "relative", zIndex: 35 }}>
        <motion.h1 className="display h1" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}>
          The market,
          <br />
          <span className="serif" style={{ color: "var(--accent)", fontSize: "1.1em", letterSpacing: "-0.03em" }}>
            by the basket.
          </span>
        </motion.h1>
        <motion.p className="lead" style={{ fontSize: 24, color: "var(--text)", marginTop: 28 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.35 }}>
          Tokenized stock baskets.
        </motion.p>
        <motion.p className="muted" style={{ fontSize: 17, margin: "8px 0 0" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.45 }}>
          Build one, hold one, redeem it any time.
        </motion.p>
        <motion.div className="hero-form" style={{ display: "flex", gap: 14, marginTop: 40, flexWrap: "wrap" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.5 }}>
          <a href="#/create" className="btn btn-lime">
            Start a basket <ArrowRight size={18} />
          </a>
          <a href="#/markets" className="btn btn-line">
            Explore markets
          </a>
        </motion.div>
        <motion.div
          className="mono"
          style={{ display: "flex", gap: 28, marginTop: 64, fontSize: 12, letterSpacing: "0.12em", color: "var(--text-3)", flexWrap: "wrap" }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.8, delay: 0.7 }}
        >
          <span>
            <b style={{ color: "var(--text)", fontWeight: 600 }}>{Object.keys(STOCKS).length}</b> STOCKS
          </span>
          <span>
            <b style={{ color: "var(--text)", fontWeight: 600 }}>3</b> CHAINS
          </span>
          <span>
            <b style={{ color: "var(--text)", fontWeight: 600 }}>0%</b> TO REDEEM
          </span>
        </motion.div>
        <MiniFan />
      </div>
      <Fan />
      {/* the fade at the foot of the hero sits in front of the cards; a hovered card rises above it */}
      <div className="hero-veil" aria-hidden />
      <div className="hero-veil-side" aria-hidden />
    </section>
    </Desk>
  );
}

// ------------------------------------------------------------------ every stock is a certificate
function Deck() {
  const all = Object.keys(STOCKS);
  const a = all.filter((_, i) => i % 2 === 0);
  const b = all.filter((_, i) => i % 2 === 1);
  return (
    <section className="section">
      <div className="wrap">
        <SectionHead
          eyebrow={`${all.length} stock tokens · Robinhood Chain`}
          title={
            <>
              Every stock, <span className="serif">one token.</span>
            </>
          }
          link={{ href: "#/stocks", label: "All stocks" }}
        />
      </div>
      <div className="deck">
        <div className="deck-track">
          {[...a, ...a].map((t, i) => (
            <StockCert key={t + i} t={t} size="md" onClick={() => go(`/stock/${t}`)} />
          ))}
        </div>
      </div>
      <div className="deck" style={{ marginTop: -8 }}>
        <div className="deck-track rev">
          {[...b, ...b].map((t, i) => (
            <StockCert key={t + i} t={t} size="md" onClick={() => go(`/stock/${t}`)} />
          ))}
        </div>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ a statement that lights up as you scroll
const STATEMENT = "One token. Real stocks inside. Redeem it any time and the stocks are".split(" ");

function Statement() {
  const ref = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(0);
  useEffect(() => {
    const on = () => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      setK(Math.min(1, Math.max(0, (vh * 0.85 - r.top) / (r.height + vh * 0.3))));
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const lit = Math.round(k * (STATEMENT.length + 1));
  return (
    <section className="wrap section">
      <div ref={ref} className="display" style={{ fontSize: 76, lineHeight: 1.02, maxWidth: 1080, fontWeight: 500 }}>
        {STATEMENT.map((w, i) => (
          <span key={i} style={{ color: i < lit ? "var(--text)" : "var(--faint)", transition: "color 0.35s ease" }}>
            {w}{" "}
          </span>
        ))}
        <span className="serif" style={{ color: lit > STATEMENT.length ? "var(--accent)" : "var(--faint)", transition: "color 0.35s ease", fontSize: "1.08em" }}>
          yours.
        </span>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ builder
const PICKS = ["NVDA", "MSFT", "COIN", "AMZN", "GOOGL", "META", "TSM", "AMD", "TSLA", "SPY", "QQQ", "MU"];

/** The basket builder. `first`: a stock to start with (the + on a stock card), placed first. */
export function Builder({ first }: { first?: string }) {
  const start = first && STOCKS[first] ? [first] : ["NVDA", "MSFT", "TSM"];
  const [chosen, setChosen] = useState<string[]>(start);
  const picks = first && STOCKS[first] && !PICKS.includes(first) ? [first, ...PICKS] : PICKS;
  const toggle = (t: string) => setChosen((c) => (c.includes(t) ? c.filter((x) => x !== t) : c.length >= 10 ? c : [...c, t]));
  const w = chosen.length ? Math.floor(100 / chosen.length) : 0;
  const weightOf = (i: number) => w + (i === 0 ? 100 - w * chosen.length : 0);
  const ok = chosen.length >= 3;
  return (
    <div style={{ position: "relative", marginTop: 64 }}>
      <span className="glow glow-a" style={{ width: 520, height: 360, left: -60, top: -80 }} />
      <span className="glow glow-b" style={{ width: 420, height: 320, right: -40, bottom: -90 }} />
      <div className="glass stack-sm" style={{ position: "relative", display: "grid", gridTemplateColumns: "1.35fr 1fr" }}>
        <div style={{ padding: 32, borderRight: "1px solid var(--line)" }}>
          <div className="eyebrow" style={{ marginBottom: 20 }}>
            Pick 3 to 10
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 14 }}>
            {picks.filter((t) => STOCKS[t]).map((t) => {
              const on = chosen.includes(t);
              return (
                <button key={t} onClick={() => toggle(t)} aria-pressed={on} style={{ position: "relative", justifySelf: "center", transition: "transform 0.25s", transform: on ? "translateY(-4px)" : undefined }}>
                  <StockCert t={t} size="sm" style={{ outline: on ? "2px solid var(--accent)" : "none", outlineOffset: 3 }} />
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ padding: 32, display: "flex", flexDirection: "column" }}>
          <div className="eyebrow" style={{ marginBottom: 20 }}>
            Your basket
          </div>
          <div style={{ display: "grid", gap: 16, flex: 1, alignContent: "start" }}>
            {chosen.map((t, i) => (
              <div key={t} style={{ display: "grid", gridTemplateColumns: "64px 1fr 44px 20px", alignItems: "center", gap: 12, fontSize: 14 }}>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {t}
                </span>
                <span style={{ height: 4, background: "var(--line)", borderRadius: 2 }}>
                  <span style={{ display: "block", height: 4, width: `${weightOf(i)}%`, background: "var(--accent)", borderRadius: 2, transition: "width 0.4s" }} />
                </span>
                <span className="num muted" style={{ textAlign: "right" }}>
                  {weightOf(i)}%
                </span>
                <button onClick={() => toggle(t)} aria-label={`Remove ${t}`} className="dim">
                  <X size={15} />
                </button>
              </div>
            ))}
            {!chosen.length && <span className="dim">Pick at least 3.</span>}
          </div>
          <hr className="divider" style={{ margin: "24px 0" }} />
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14, marginBottom: 20 }}>
            <span className="muted">Seed</span>
            <span className="num">$10.00</span>
          </div>
          <button className="btn btn-lime" disabled={!ok} onClick={() => go("/create")}>
            {ok ? "Create basket" : `Add ${3 - chosen.length} more`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ league
function LeagueTeaser() {
  const r = round();
  const table = standings(r.pot).slice(0, 5);
  return (
    <section className="wrap section">
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 1.15fr", gap: 72, alignItems: "center" }}>
        <Reveal>
          <div className="eyebrow">The League · week {r.week}</div>
          <h2 className="display h2" style={{ textAlign: "left", marginTop: 16 }}>
            Play the <span className="serif">week.</span>
          </h2>
          <p className="lead" style={{ maxWidth: 400 }}>
            Stake your shares. The best baskets split the pot every Monday.
          </p>
          <div style={{ display: "flex", gap: 48, marginTop: 40 }}>
            <div>
              <div className="eyebrow" style={{ fontSize: 11 }}>
                Pot so far
              </div>
              <div className="num" style={{ fontSize: 30, fontWeight: 600, marginTop: 6 }}>
                {usd(r.pot)}
              </div>
            </div>
            <div>
              <div className="eyebrow" style={{ fontSize: 11 }}>
                Ends in
              </div>
              <div className="num" style={{ fontSize: 30, fontWeight: 600, marginTop: 6 }}>
                {r.endsIn}
              </div>
            </div>
          </div>
          <a href="#/league" className="btn btn-line" style={{ marginTop: 40 }}>
            Open the League
          </a>
        </Reveal>
        <Reveal delay={120} style={{ position: "relative" }}>
          <span className="glow glow-a" style={{ width: 420, height: 320, right: -60, bottom: -80 }} />
          <span className="glow glow-c" style={{ width: 260, height: 220, left: -40, top: -60 }} />
          <div className="glass" style={{ position: "relative", padding: 12 }}>
            {table.map((x) => (
              <div key={x.b.id} onClick={() => go(`/basket/${x.b.id}`)} style={{ display: "grid", gridTemplateColumns: "28px 40px 1fr auto auto", gap: 14, alignItems: "center", padding: "14px 12px", cursor: "pointer", borderRadius: 8 }}>
                <span className="num" style={{ color: x.rank === 1 ? "var(--accent)" : "var(--text-3)", fontWeight: 600 }}>
                  {String(x.rank).padStart(2, "0")}
                </span>
                <BasketMark basket={x.b} size={36} />
                <span style={{ fontWeight: 500 }}>{x.b.name}</span>
                <Change v={x.r} />
                <span className="num muted" style={{ width: 70, textAlign: "right" }}>
                  {x.wins ? usd(x.prize) : "—"}
                </span>
              </div>
            ))}
          </div>
        </Reveal>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ featured basket certificates
function Featured() {
  return (
    <section className="wrap section">
      <SectionHead eyebrow="Baskets" title={<>Hold the whole <span className="serif">idea.</span></>} link={{ href: "#/markets", label: "All markets" }} />
      <div style={{ display: "flex", gap: 20, overflowX: "auto", padding: "8px 4px 28px", scrollbarWidth: "none" }}>
        {BASKETS.map((b, i) => (
          <Reveal key={b.id} delay={i * 70}>
            <BasketCert b={b} size="md" onClick={() => go(`/basket/${b.id}`)} style={{ cursor: "pointer" }} />
          </Reveal>
        ))}
      </div>
      <div style={{ marginTop: 40 }}>
        <BasketTable rows={BASKETS.slice(0, 5)} compact />
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ numbers + FAQ
function Numbers() {
  const items: [string, string][] = [
    [String(Object.keys(STOCKS).length), "stock tokens"],
    ["3", "chains"],
    ["0%", "to mint or redeem in kind"],
  ];
  return (
    <section className="wrap section">
      <div className="stack-sm" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" }}>
        {items.map(([n, l], i) => (
          <Reveal key={l} delay={i * 100} style={{ padding: "52px 32px", borderLeft: i ? "1px solid var(--line)" : undefined }}>
            <div className="display" style={{ fontSize: 88, fontWeight: 600 }}>
              {n}
            </div>
            <div className="serif" style={{ marginTop: 10, fontSize: 22, color: "var(--text-2)" }}>
              {l}
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

const FAQ: [string, string][] = [
  ["What is a basket?", "A token that holds real tokenized stocks in fixed amounts. One share is a slice of everything inside."],
  ["Can I get the stocks out?", "Yes. Redeem a basket any time and receive the stock tokens it holds, with no fee."],
  ["Does the token track what's inside?", "Each basket page charts the token's price against the value of its stocks, with a tracking score."],
  ["Where do prices come from?", "Chainlink feeds for each stock token, dividends included."],
  ["How does the League work?", "Stake shares and pay 0.02% a day. Each week the top half of baskets split the pot, most to first place."],
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section className="wrap section">
      <h2 className="display h2">
        Questions, <span className="serif">answered.</span>
      </h2>
      <div style={{ marginTop: 64 }}>
        {FAQ.map(([q, a], i) => (
          <div key={q} style={{ borderBottom: "1px solid var(--line)" }}>
            <button onClick={() => setOpen(open === i ? null : i)} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "28px 0", fontSize: 22, fontWeight: 500, textAlign: "left" }} aria-expanded={open === i}>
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
      <Deck />
      <Featured />
      <Statement />
      <section className="wrap section">
        <Reveal>
          <div className="eyebrow center">Create</div>
          <h2 className="display h2" style={{ marginTop: 16 }}>
            Build your <span className="serif">own.</span>
          </h2>
          <p className="lead center">Pick stocks. Set weights. Seed it with $10.</p>
        </Reveal>
        <Builder />
      </section>
      <LeagueTeaser />
      <Numbers />
      <Faq />
    </>
  );
}
