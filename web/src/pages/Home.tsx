import { useEffect, useRef, useState } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { Plus, Minus, X, ArrowRight } from "lucide-react";
import { BASKETS, STOCKS, basketById, tracking, usd } from "../data";
import { round, standings } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketCert, StockCert } from "../components/Cert";
import { BasketMark, Change, Reveal, SectionHead, go } from "../components/shared";

// ------------------------------------------------------------------ hero: a basket, and the stocks it holds fanned behind it
const FAN = ["TSLA", "NVDA", "SPY", "AAPL", "MSFT"];

function Fan() {
  const ref = useRef<HTMLDivElement>(null);
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const rx = useSpring(useTransform(my, [-0.5, 0.5], [8, -8]), { stiffness: 120, damping: 18 });
  const ry = useSpring(useTransform(mx, [-0.5, 0.5], [-10, 10]), { stiffness: 120, damping: 18 });
  const [open, setOpen] = useState(false);
  const b = basketById("ai-kings");
  const tracked = tracking(b);

  return (
    <div
      ref={ref}
      className="hide-md"
      onMouseMove={(e) => {
        const r = ref.current!.getBoundingClientRect();
        mx.set((e.clientX - r.left) / r.width - 0.5);
        my.set((e.clientY - r.top) / r.height - 0.5);
      }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        setOpen(false);
        mx.set(0);
        my.set(0);
      }}
      style={{ position: "relative", width: 560, height: 560, perspective: 1400, flex: "none", marginRight: -8 }}
    >
      <span className="glow glow-a" style={{ width: 460, height: 460, left: 80, top: 40 }} />
      <span className="glow glow-c" style={{ width: 300, height: 300, right: -40, top: -20 }} />
      <motion.div style={{ position: "absolute", inset: 0, rotateX: rx, rotateY: ry, transformStyle: "preserve-3d" }}>
        {FAN.map((t, i) => {
          const k = i - (FAN.length - 1) / 2;
          return (
            <motion.div
              key={t}
              initial={{ y: 220, opacity: 0, rotate: 0 }}
              animate={{ y: open ? -18 - Math.abs(k) * 2 : Math.abs(k) * 10, opacity: 1, rotate: k * (open ? 12.5 : 10), x: k * (open ? 58 : 46) }}
              transition={{ type: "spring", stiffness: 90, damping: 16, delay: open ? 0 : 0.15 + i * 0.08 }}
              style={{ position: "absolute", left: 196, top: 70, transformOrigin: "50% 120%" }}
            >
              <StockCert t={t} size="lg" />
            </motion.div>
          );
        })}
        <motion.div
          initial={{ y: 260, opacity: 0 }}
          animate={{ y: open ? 150 : 122, opacity: 1 }}
          transition={{ type: "spring", stiffness: 80, damping: 15, delay: open ? 0 : 0.7 }}
          style={{ position: "absolute", left: 196, top: 70, transform: "translateZ(40px)" }}
        >
          <BasketCert b={b} size="lg" onClick={() => go(`/basket/${b.id}`)} style={{ boxShadow: "0 40px 80px -24px rgba(0,0,0,0.95)" }} />
        </motion.div>
        {/* glass over the cards: the token tracking what's inside */}
        <motion.div
          className="glass"
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 1.2, ease: [0.2, 0.8, 0.2, 1] }}
          style={{ position: "absolute", left: 18, bottom: 34, width: 250, padding: "16px 18px", transform: "translateZ(90px)" }}
        >
          <div className="eyebrow" style={{ fontSize: 10.5 }}>
            ${b.symbol} · tracking
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 8 }}>
            <span className="display" style={{ fontSize: 34, color: "var(--accent)" }}>
              {tracked.score.toFixed(1)}
            </span>
            <span className="mono dim" style={{ fontSize: 12 }}>
              / 100
            </span>
          </div>
          <div className="mono" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 12, marginTop: 10 }}>
            <span className="dim">Token</span>
            <span style={{ textAlign: "right" }}>{usd(tracked.market[tracked.market.length - 1])}</span>
            <span className="dim">NAV</span>
            <span style={{ textAlign: "right" }}>{usd(tracked.nav[tracked.nav.length - 1])}</span>
          </div>
        </motion.div>
      </motion.div>
    </div>
  );
}

/** Tablets and phones: the same idea, small and still. */
function MiniFan() {
  const b = basketById("ai-kings");
  return (
    <div className="show-md" style={{ position: "relative", height: 300, marginTop: 48, justifyContent: "center" }}>
      {["NVDA", "AAPL", "MSFT"].map((t, i) => (
        <div key={t} style={{ position: "absolute", top: 0, left: "50%", transform: `translateX(calc(-50% + ${(i - 1) * 54}px)) rotate(${(i - 1) * 10}deg)`, transformOrigin: "50% 120%" }}>
          <StockCert t={t} size="md" />
        </div>
      ))}
      <div style={{ position: "absolute", top: 40, left: "50%", transform: "translateX(-50%)" }}>
        <BasketCert b={b} size="md" />
      </div>
    </div>
  );
}

/** The hero sits on a desk: a ledger mat with ruler edges. */
function Desk({ children }: { children: React.ReactNode }) {
  return (
    <div className="desk">
      <div className="ruler-x" aria-hidden>
        {Array.from({ length: 40 }, (_, i) => (
          <span key={i} className="ruler-num" style={{ left: i * 64 + 4, top: 3 }}>
            {i * 64}
          </span>
        ))}
      </div>
      <div className="ruler-y hide-sm" aria-hidden>
        {Array.from({ length: 16 }, (_, i) => (
          <span key={i} className="ruler-num" style={{ top: i * 64 + 4, left: 3 }}>
            {i}
          </span>
        ))}
      </div>
      <span className="mono hide-sm" aria-hidden style={{ position: "absolute", right: 28, bottom: 18, fontSize: 10, letterSpacing: "0.2em", color: "var(--desk-tick)", zIndex: 1 }}>
        CALATHUS · LEDGER № 001
      </span>
      {children}
    </div>
  );
}

function Hero() {
  return (
    <Desk>
    <section className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: "calc(100vh - 108px)", padding: "72px 32px 48px", position: "relative", zIndex: 2 }}>
      <div style={{ maxWidth: 640 }}>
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
const PICKS = ["NVDA", "MSFT", "AAPL", "AMZN", "GOOGL", "META", "TSM", "AMD", "TSLA", "SPY", "QQQ", "MU"];

export function Builder() {
  const [chosen, setChosen] = useState<string[]>(["NVDA", "MSFT", "TSM"]);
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
            {PICKS.filter((t) => STOCKS[t]).map((t) => {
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
