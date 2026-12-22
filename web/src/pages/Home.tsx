import { useEffect, useRef, useState, type CSSProperties } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { Plus, Minus, X, ArrowRight, Lock } from "lucide-react";
import { usd } from "../data";
import { SHOW_BASKETS, SHOW_STOCKS, Showcase } from "../showcase";
import { CURRENT } from "../chains";
import { ZAP, createBasket, unzappable, variantsOf, zapCreate, type Leg, type Step } from "../onchain";
import { CREATOR_MIN_SHARE, canSeedTogether, liveInverseTokens, openBasketSeed, sharedSeedTarget, type LiveInverse } from "../seeding";
import { parseUnits, type Address } from "viem";
import { reloadBaskets } from "../baskets";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { Steps } from "../components/Steps";
import { BasketCert, InverseCert, OutcomeFlip, StockCert, type OutcomeCardSide } from "../components/Cert";
import { BasketTable } from "../components/BasketTable";
import { Line, Reveal, SectionHead, StockLogo, go } from "../components/shared";
import { ABOUT } from "../stockInfo";

// ------------------------------------------------------------------ hero: a hand of stock cards on the basket
// Kickoff's deck: cards fanned 7° apart, each dropping a little further out. Hover a card and it lifts,
// straightens and comes to the front, and a read-out types itself out above it.
// the hero's hand: these five where the chain has them, topped up with its most liquid stocks
const HAND = ["NVDA", "MSFT", "TSLA", "GOOGL", "SPY"].filter((t) => SHOW_STOCKS[t]).concat(Object.keys(SHOW_STOCKS)).filter((t, i, a) => a.indexOf(t) === i).slice(0, 5);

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
  const s = SHOW_STOCKS[t];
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
    // Pinned to the right of the hero (not a flex item), so the headline never has to shrink or wrap to make
    // room for it: the copy can run over the first card, and the side veil keeps it readable.
    <div className="hero-fan hide-md" aria-hidden>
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
            <StockCert t={t} size="lg" plain />
          </div>
        );
      })}
    </div>
  );
}

/** Tablets and phones: the page turns into one column, and the basket becomes an object under the copy
    (a round of weave with three cards resting in it) instead of a backdrop the words have to fight. */
function BasketStage() {
  return (
    <div className="basket-stage show-md" aria-hidden>
      <div className="basket-stage-weave">
        <div />
      </div>
      {["NVDA", "GOOGL", "MSFT"].filter((t) => SHOW_STOCKS[t]).map((t, i) => (
        <div key={t} className="basket-stage-card" style={{ transform: `translate(calc(-50% + ${(i - 1) * 64}px * var(--s)), -50%) rotate(${(i - 1) * 9}deg)`, zIndex: i === 1 ? 3 : 2 }}>
          <StockCert t={t} size="md" plain />
        </div>
      ))}
    </div>
  );
}

function Hero() {
  return (
    <div className="basket-bg">
      <section className="wrap hero">
        <div className="hero-copy">
          <motion.h1 className="display h1" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, delay: 0.1, ease: [0.2, 0.8, 0.2, 1] }}>
            <span className="h1-line">The market,</span>
            <span className="h1-line serif" style={{ color: "var(--accent)", fontSize: "1.1em", letterSpacing: "-0.03em" }}>
              by the basket.
            </span>
          </motion.h1>
          <motion.p className="lead" style={{ fontSize: 24, color: "var(--text)", marginTop: 28 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.35 }}>
            Tokenized stock baskets.
          </motion.p>
          <motion.p className="muted" style={{ fontSize: 17, margin: "8px 0 0" }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.45 }}>
            Build one, hold one, redeem it any time.
          </motion.p>
          <motion.div className="hero-form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.5 }}>
            <a href="#/create" className="btn btn-lime">
              Start a basket <ArrowRight size={18} />
            </a>
            <a href="#/markets" className="btn btn-line">
              Explore markets
            </a>
          </motion.div>
        </div>
        <BasketStage />
        <Fan />
        {/* the fade at the foot of the hero sits in front of the cards; a hovered card rises above it */}
        <div className="hero-veil hide-md" aria-hidden />
        <div className="hero-veil-side hide-md" aria-hidden />
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ every stock is a certificate
// One marquee row: enough copies of the set to cover a wide screen, stepping by exactly one set (measured,
// gap included) so the loop never jumps, at a steady speed, and picking up from the clock so a refresh
// doesn't restart it from the first card.
const PER_CARD = 3.4; // seconds for one card to pass
function DeckRow({ items, rev }: { items: string[]; rev?: boolean }) {
  const track = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(items.length * 170);
  useEffect(() => {
    const measure = () => {
      const k = track.current?.children;
      if (k && k.length > items.length) setShift((k[items.length] as HTMLElement).offsetLeft - (k[0] as HTMLElement).offsetLeft);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [items.length]);
  const reps = Math.max(2, Math.ceil(3400 / (items.length * 170)) + 1);
  const dur = items.length * PER_CARD;
  const [delay] = useState(() => -((Date.now() / 1000) % dur));
  return (
    <div className={`deck${rev ? " deck-2" : ""}`}>
      <div
        ref={track}
        className={`deck-track${rev ? " rev" : ""}`}
        style={{ ["--shift" as string]: `${shift}px`, animationDuration: `${dur}s`, animationDelay: `${delay}s` } as CSSProperties}
      >
        {Array.from({ length: reps }, () => items)
          .flat()
          .map((t, i) => (
            <StockCert key={t + i} t={t} size="md" />
          ))}
      </div>
    </div>
  );
}

function Deck() {
  const all = Object.keys(SHOW_STOCKS);
  const a = all.filter((_, i) => i % 2 === 0);
  const b = all.filter((_, i) => i % 2 === 1);
  return (
    <section className="section">
      <div className="wrap">
        <SectionHead
          eyebrow="Stock tokens"
          title={
            <>
              Every stock, <span className="serif">one token.</span>
            </>
          }
        />
      </div>
      {/* each row is clipped on its own, with room below for the card shadows, so no hard edge cuts between them */}
      <DeckRow items={a} />
      <DeckRow items={b} rev />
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

// ------------------------------------------------------------------ how it works: four steps, no numbers to watch
const STEPS: [string, string, string][] = [
  ["Pick", "2 to 10 stocks", "Choose the stocks and set each weight, from 5% to 50%. Write down why: the thesis is stored in the basket."],
  ["Seed", "From $10", "Put in dollars or the stocks themselves. Or open the seed to others, and everyone gets in at one price."],
  ["Hold", "One token", "The basket is a single token that holds real stock tokens in fixed amounts. Anyone can mint it or trade it."],
  ["Redeem", "Any time", "Hand the token back and the stocks inside come out to your wallet, with no fee."],
];

function HowItWorks() {
  return (
    <section id="how" className="wrap section">
      <Reveal>
        <div className="eyebrow">How it works</div>
        <h2 className="display h3" style={{ marginTop: 16 }}>
          From an idea to <span className="serif">a token.</span>
        </h2>
      </Reveal>
      <div className="steps-grid" role="list">
        {STEPS.map(([title, tag, body], i) => (
          <Reveal key={title} delay={i * 90} className="step">
            <div role="listitem">
              <div className="step-n mono">{String(i + 1).padStart(2, "0")}</div>
              <h3 className="step-t">
                {title} <span className="serif">· {tag}</span>
              </h3>
              <p className="muted">{body}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ inside the app: two screens, as pictures
// A made-up market in the app's own components, framed as windows. They are pictures of the app, not ways into it:
// nothing in them can be pressed.
function Shot({ title, className = "", children }: { title: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`shot ${className}`}>
      <div className="shot-bar">
        <span className="shot-dots" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className="shot-title mono">
          <Lock size={10} />
          Calathus · {title}
        </span>
        <span />
      </div>
      <div className="shot-body">{children}</div>
    </div>
  );
}

function AppPreview() {
  const b = SHOW_BASKETS[0];
  if (!b) return null;
  return (
    <section className="wrap section">
      <Reveal>
        <div className="eyebrow">Inside the app</div>
        <h2 className="display h3" style={{ marginTop: 16 }}>
          Every basket, <span className="serif">in the open.</span>
        </h2>
        <p className="lead" style={{ maxWidth: 560 }}>
          Each basket shows what it holds, at what weight, and how the token has done against the stocks inside.
        </p>
      </Reveal>
      <div className="shots" aria-hidden>
        <Reveal className="shot-wrap-a">
          <Shot title="Markets" className="shot-a">
            <BasketTable rows={SHOW_BASKETS.slice(0, 7)} compact />
          </Shot>
        </Reveal>
        <Reveal delay={140} className="shot-wrap-b">
          <Shot title={`${b.name} · ${b.symbol}`} className="shot-b">
            <div className="shot-basket">
              <BasketCert b={b} size="md" />
              <div className="shot-inside">
                <div className="eyebrow">Inside</div>
                {b.parts.map((p) => (
                  <div key={p.t} className="shot-part">
                    <StockLogo t={p.t} size={22} />
                    <span className="mono">{p.t}</span>
                    <span className="shot-w">
                      <span style={{ width: `${p.w * 2}%` }} />
                    </span>
                    <span className="num muted">{p.w}%</span>
                  </div>
                ))}
                <div className="eyebrow" style={{ marginTop: 18 }}>
                  Last 30 days
                </div>
                <div className="shot-line">
                  <Line data={b.history} w={240} h={56} />
                </div>
              </div>
            </div>
          </Shot>
        </Reveal>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ primitives: the two tokens, on one card
const FACES = [
  { name: "Baskets", eg: "NVDA · TSM · MU · AMD", body: "A token that holds 2 to 10 stocks. Let the weights drift with the market, or have them traded back to target. Redeem it any time for what's inside." },
  { name: "iTokens", eg: "iNVDA = −1× NVDA", body: "The other side of a stock: it goes up when the stock goes down. Each one holds its short in its own Hyperliquid account, and it can sit inside a basket like any stock." },
];

type Prim = { name: string; eg: string; body: string };

const NEXT: Prim[] = [
  { name: "Yield baskets", eg: "NVDA + iNVDA", body: "Stocks held with their own iTokens, so the prices cancel and what's left is funding and dividends." },
  { name: "Pairs", eg: "NVDA vs AMD", body: "Long one stock and short another in a single token, as a one-tap template." },
  { name: "The League", eg: "weekly pot", body: "Stake basket tokens, and each week the best baskets split the pot." },
  { name: "Managed baskets", eg: "creator or agent", body: "A creator or an AI agent moves the weights inside hard limits, and earns on performance." },
  { name: "Pools", eg: "token / USDC", body: "Someone mints a large amount and seeds a pool against USDC, so people can buy from the pool instead of minting themselves." },
  { name: "Price feed", eg: "one read call", body: "Any app can read a basket's value on-chain, so lenders and dashboards can use the tokens." },
];

/** The basket on the front, an iToken on the back: tap the card or either description to turn it. */
function TokenFlip({ flipped, set }: { flipped: boolean; set: (b: boolean) => void }) {
  const b = SHOW_BASKETS.find((x) => x.parts.some((p) => p.t === "NVDA")) ?? SHOW_BASKETS[0];
  return (
    <div className={`flip prim-flip${flipped ? " is-flipped" : ""}`}>
      <div
        className="flip-in prim-flip-in"
        role="button"
        tabIndex={0}
        onClick={() => set(!flipped)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), set(!flipped))}
        aria-label={flipped ? "Turn over to the basket" : "Turn over to the iToken"}
      >
        <div className="flip-face prim-face" aria-hidden={flipped}>
          {b && <BasketCert b={b} size="lg" />}
        </div>
        <div className="flip-face flip-back prim-face" aria-hidden={!flipped}>
          <InverseCert t="NVDA" size="lg" />
        </div>
      </div>
    </div>
  );
}

function Primitives() {
  const [flipped, setFlipped] = useState(false);
  return (
    <section id="primitives" className="wrap section">
      <div className="prim-grid">
        <Reveal>
          <div className="eyebrow">Core</div>
          <h2 className="display h3" style={{ marginTop: 16, maxWidth: 560 }}>
            Two tokens underneath. <span className="serif">Everything else on top.</span>
          </h2>
          <div className="prim-faces">
            {FACES.map((f, i) => (
              <button key={f.name} className={`prim-face-text${(i === 1) === flipped ? " on" : ""}`} onClick={() => setFlipped(i === 1)} aria-pressed={(i === 1) === flipped}>
                <span className="prim-name display">{f.name}</span>
                <span className="prim-eg mono">{f.eg}</span>
                <span className="muted prim-body">{f.body}</span>
              </button>
            ))}
          </div>
        </Reveal>
        <Reveal delay={120} className="prim-card-col">
          <TokenFlip flipped={flipped} set={setFlipped} />
        </Reveal>
      </div>
      <div className="eyebrow" style={{ margin: "88px 0 8px" }}>
        Primitives
      </div>
      <div className="prim-next">
        {NEXT.map((p) => (
          <div key={p.name} className="prim-row">
            <span className="prim-row-name">{p.name}</span>
            <span className="prim-eg mono">{p.eg}</span>
            <span className="muted">{p.body}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ outcomes: a made-up market, Yes on the front
const SHOW_SETTLE = Date.UTC(2026, 11, 31, 21) / 1000;
const SHOW_OUT: OutcomeCardSide[] = [0, 1].map((side) => ({
  symbol: `${side ? "n" : "y"}NVDA150-31DEC`,
  question: "NVDA above 150 at 21:00 UTC on 31 Dec?",
  sideName: side ? "No" : "Yes",
  side,
  asset: "NVDA",
  settleTime: SHOW_SETTLE,
  payout: null,
}));
const OUT_FACTS: [string, string][] = [
  ["Pays", "$1 if its side wins. $0 if not."],
  ["Price", "The market's odds, in cents."],
  ["Pairs", "yNVDA150 and nNVDA150, like NVDA and iNVDA."],
  ["In baskets", "Up to 10%, 5% each."],
];

function Outcomes() {
  const [flipped, setFlipped] = useState(false);
  return (
    <section id="outcomes" className="wrap section">
      <div className="prim-grid">
        <Reveal>
          <div className="eyebrow">Outcomes</div>
          <h2 className="display h3" style={{ marginTop: 16, maxWidth: 560 }}>
            Yes or No. <span className="serif">$1 or $0.</span>
          </h2>
          <p className="muted" style={{ marginTop: 16, maxWidth: 480 }}>Each side of a stock prediction market on Hyperliquid, as a token.</p>
          <div className="prim-next" style={{ marginTop: 28 }}>
            {OUT_FACTS.map(([k, v]) => (
              <div key={k} className="prim-row" style={{ gridTemplateColumns: "120px 1fr", padding: "14px 0" }}>
                <span className="prim-row-name">{k}</span>
                <span className="muted">{v}</span>
              </div>
            ))}
          </div>
        </Reveal>
        <Reveal delay={120} className="prim-card-col">
          <OutcomeFlip yes={SHOW_OUT[0]} no={SHOW_OUT[1]} chance={(o) => (o.side ? 0.38 : 0.62)} move={(o) => (o.side ? -0.04 : 0.04)} size="lg" flipped={flipped} onFlip={setFlipped} open={false} />
        </Reveal>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ FAQ
const FAQ: [string, string][] = [
  ["What is a basket?", "A token that holds real tokenized stocks in fixed amounts. One share is a slice of everything inside."],
  ["Can I get the stocks out?", "Yes. Redeem a basket any time and receive the stock tokens it holds, with no fee."],
  ["What is an iToken?", "A token that moves the opposite way to its stock: −1× the stock, held as a short in its own Hyperliquid account. The wallets that keep it in its band can trade but never withdraw."],
  ["What is an outcome token?", "One side of a stock prediction market on Hyperliquid, like NVDA above 150 on 31 Dec. It pays $1 if that side wins and $0 if not, so its price is the odds."],
  ["What does seeding together mean?", "A basket's creator puts in part of the seed and anyone can add the rest. Everyone gets in at one price, and if the seed isn't full in 7 days, everyone gets their money back."],
  ["Does the token track what's inside?", "Each basket page charts the token's price against the value of its stocks, with a tracking score."],
  ["Where do prices come from?", "Chainlink feeds for each stock token on Robinhood Chain and Base, dividends included. On Elysium, Hyperliquid's own spot markets."],
];

export function Faq() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <section className="wrap section">
      <h2 className="display h2">
        Questions, <span className="serif">answered.</span>
      </h2>
      <div className="faq">
        {FAQ.map(([q, a], i) => (
          <div key={q} style={{ borderBottom: "1px solid var(--line)" }}>
            <button className="faq-q" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
              {q}
              {open === i ? <Minus size={20} /> : <Plus size={20} />}
            </button>
            {open === i && <p className="muted faq-a">{a}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The landing page sells the idea: no live numbers, no markets and no ways into the app beyond the hero's two buttons. */
export function Home() {
  // the landing page shows a made-up market (showcase.ts), never the chain's
  return (
    <Showcase.Provider value={true}>
      <Hero />
      <Deck />
      <HowItWorks />
      <AppPreview />
      <Statement />
      <Primitives />
      <Outcomes />
      <Faq />
    </Showcase.Provider>
  );
}
