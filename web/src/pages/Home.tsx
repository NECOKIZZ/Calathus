import { useEffect, useRef, useState } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { Plus, Minus, X, ArrowRight } from "lucide-react";
import { BASKETS, PREVIEW, STOCKS, tracking, usd } from "../data";
import { CURRENT } from "../chains";
import { ZAP, createBasket, unzappable, variantsOf, zapCreate, type Leg, type Step } from "../onchain";
import { CREATOR_MIN_SHARE, canSeedTogether, liveInverseTokens, openBasketSeed, sharedSeedTarget, type LiveInverse } from "../seeding";
import { parseUnits, type Address } from "viem";
import { reloadBaskets } from "../baskets";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { Steps } from "../components/Steps";
import { round, standings } from "../league";
import { BasketTable } from "../components/BasketTable";
import { BasketCert, StockCert } from "../components/Cert";
import { BasketMark, Change, Reveal, SectionHead, go } from "../components/shared";
import { ABOUT } from "../stockInfo";

// ------------------------------------------------------------------ hero: a hand of stock cards on the basket
// Kickoff's deck: cards fanned 7° apart, each dropping a little further out. Hover a card and it lifts,
// straightens and comes to the front, and a read-out types itself out above it.
// the hero's hand: these five where the chain has them, topped up with its most liquid stocks
const HAND = ["NVDA", "MSFT", "TSLA", "GOOGL", "SPY"].filter((t) => STOCKS[t]).concat(Object.keys(STOCKS)).filter((t, i, a) => a.indexOf(t) === i).slice(0, 5);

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
    <section className="wrap hero" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, minHeight: "calc(100vh - 108px)", padding: "72px 32px 48px", position: "relative", zIndex: 2 }}>
      <div className="hero-copy" style={{ maxWidth: 640, position: "relative", zIndex: 35 }}>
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
          eyebrow={`${all.length} stock tokens · ${CURRENT.name}`}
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
const PICKS = ["NVDA", "MSFT", "COIN", "AMZN", "GOOGL", "META", "TSM", "AMD", "TSLA", "SPY", "QQQ", "MU", "AAPL", "SKHY", "SPCX", "PLTR"];

/** Equal weights in basis points, the remainder on the first stock: 3 stocks = 34/33/33. */
const equalBps = (n: number) => Array.from({ length: n }, (_, i) => Math.floor(10_000 / n) + (i === 0 ? 10_000 - Math.floor(10_000 / n) * n : 0));

/** The basket builder. `first`: a stock to start with (the + on a stock card), placed first. */
export function Builder({ first }: { first?: string }) {
  const here = PICKS.filter((t) => STOCKS[t]).concat(Object.keys(STOCKS).filter((t) => !PICKS.includes(t)));
  const start = first && STOCKS[first] ? [first] : here.slice(0, 3);
  const [chosen, setChosen] = useState<string[]>(start);
  const picks = first && STOCKS[first] ? [first, ...here.filter((t) => t !== first)] : here;
  const toggle = (t: string) => setChosen((c) => (c.includes(t) ? c.filter((x) => x !== t) : c.length >= 10 ? c : [...c, t]));
  const bps = equalBps(chosen.length);
  const ok = chosen.length >= 3;
  // Live i tokens only: the factory refuses one whose own $200 seed hasn't filled (owner's decision,
  // 19 Dec 2026), so the picker never offers it.
  const [inverse, setInverse] = useState<LiveInverse[]>([]);
  useEffect(() => {
    if (PREVIEW) return;
    let on = true;
    liveInverseTokens().then((l) => on && setInverse(l), () => undefined);
    return () => {
      on = false;
    };
  }, []);
  const inv = (t: string) => inverse.find((x) => x.symbol === t);
  const tokenOf = (t: string): Address => STOCKS[t]?.token ?? inv(t)!.token;
  const legs = (): Leg[] => chosen.map((t, i) => ({ token: tokenOf(t), symbol: STOCKS[t]?.symbol ?? t, weightBps: bps[i] }));
  const hasInverse = chosen.some((t) => !STOCKS[t]);

  const w = useWallet();
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [seed, setSeed] = useState("25");
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seedUsd = parseFloat(seed) || 0;
  // pay the seed in the chain's dollar (bought through the zap pools) or in the stocks themselves
  const dollars = !!ZAP || (PREVIEW && CURRENT.key !== "elysium");
  const dollar = ZAP?.dollar.symbol ?? CURRENT.dollar;
  const [withUsd, setWithUsd] = useState(dollars);
  // Seed together: open a shared seed (BasketSeeder) with your part, and others join on the Seeding page.
  const together0 = canSeedTogether();
  const [together, setTogether] = useState(false);
  const [shared, setShared] = useState<{ targetUsd: number; minFirstUsd: number } | null>(null);
  const [sharedErr, setSharedErr] = useState<string | null>(null);
  // variations of the same stocks: at most 5 live, the seed doubling for each ($10, $20, $40, $80, $160)
  const [variants, setVariants] = useState<{ live: number; max: number; nextSeedUsd: number | null } | null>(null);
  useEffect(() => {
    setVariants(null);
    if (PREVIEW || chosen.length < 3) return;
    let on = true;
    if (chosen.some((t) => !STOCKS[t] && !inv(t))) return;
    variantsOf(chosen.map(tokenOf)).then((v) => on && setVariants(v), () => undefined);
    return () => {
      on = false;
    };
  }, [chosen.join()]);
  const baseSeed = variants?.nextSeedUsd ?? 10;
  const minSeed = withUsd ? Math.ceil(baseSeed * 1.1) : baseSeed; // a dollar seed loses ~1% to fees and pools
  const full = variants !== null && variants.nextSeedUsd === null;
  const [thesis, setThesis] = useState("");
  const thesisLen = new TextEncoder().encode(thesis.trim()).length;
  const thesisOk = thesisLen >= 40 && thesisLen <= 1000;
  // i tokens are bought at their NAV through the router, so they never need a pool
  const noRoute = ZAP ? unzappable(chosen.filter((t) => STOCKS[t]).map(tokenOf)).map((a) => Object.values(STOCKS).find((x) => x.token === a)?.ticker ?? a) : [];
  const named = name.trim().length >= 2 && /^[A-Z0-9]{2,8}$/.test(symbol);
  // An i token can't be put in from your wallet here (the app has no NAV price for it), so a basket
  // holding one is seeded in dollars, alone or together.
  const inKind = !withUsd && !together;
  useEffect(() => {
    if (!hasInverse || !inKind) return;
    if (ZAP) setWithUsd(true);
    else if (together0) setTogether(true);
  }, [hasInverse, inKind]);
  // The shared seed's target comes from the factory's own check, so it's exactly what the seed will need.
  const readyToCheck = ok && named && thesisOk && !full;
  useEffect(() => {
    setShared(null);
    setSharedErr(null);
    if (!together || !readyToCheck) return;
    let on = true;
    const t = setTimeout(() => {
      sharedSeedTarget({ name: name.trim(), symbol, thesis: thesis.trim(), legs: legs() }).then(
        (r) => {
          if (!on) return;
          setShared(r);
          setSeed((cur) => ((parseFloat(cur) || 0) < r.minFirstUsd ? String(Math.ceil(r.minFirstUsd)) : cur));
        },
        (e) => on && setSharedErr(friendly(e)),
      );
    }, 400);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [together, readyToCheck, chosen.join(), name, symbol, thesis]);

  async function create() {
    setErr(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    setBusy(true);
    try {
      const ls = legs();
      if (together) {
        await openBasketSeed({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls }, seedUsd, w.address, setSteps);
        go("/seeding");
        return;
      }
      const addr = withUsd && ZAP
        ? await zapCreate({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, usdIn: parseUnits(seed, ZAP.dollar.decimals), owner: w.address }, 0.01, setSteps)
        : await createBasket({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, seedUsd, owner: w.address }, setSteps);
      await reloadBaskets();
      go(`/basket/${addr.toLowerCase()}`);
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const label = PREVIEW
    ? `Opens when ${CURRENT.short} goes live`
    : !ok
      ? `Add ${3 - chosen.length} more`
      : !named
        ? "Name it first"
        : !thesisOk
          ? "Write your thesis"
          : full
            ? "5 variations already exist"
            : together && sharedErr
              ? "Can't start this seed"
              : together && !shared
                ? "Checking the seed target…"
                : together && shared && seedUsd < shared.minFirstUsd
                  ? `Put in at least ${usd(shared.minFirstUsd, 2)}`
                  : together && shared && seedUsd > shared.targetUsd
                    ? `At most ${usd(shared.targetUsd, 2)}`
                    : !together && seedUsd < minSeed
          ? `Seed at least ${usd(minSeed, 0)}`
          : !w.address
            ? "Connect wallet"
            : !onRightChain(w)
              ? `Switch to ${CURRENT.short}`
              : busy
                ? "Check your wallet…"
                : together
                  ? "Start the seed"
                  : "Create basket";
  const sharedBad = together && (!shared || !!sharedErr || seedUsd < shared.minFirstUsd || seedUsd > shared.targetUsd);
  const disabled =
    PREVIEW || !ok || !named || !thesisOk || full || busy || (together ? sharedBad : seedUsd < minSeed || (withUsd && noRoute.length > 0)) || (hasInverse && !together && !ZAP);

  return (
    <div style={{ position: "relative", marginTop: 64 }}>
      <span className="glow glow-a" style={{ width: 520, height: 360, left: -60, top: -80 }} />
      <span className="glow glow-b" style={{ width: 420, height: 320, right: -40, bottom: -90 }} />
      <div className="glass stack-sm" style={{ position: "relative", display: "grid", gridTemplateColumns: "1.35fr 1fr" }}>
        <div style={{ padding: 32, borderRight: "1px solid var(--line)" }}>
          <div className="eyebrow" style={{ marginBottom: 20 }}>
            Pick 3 to 10 · {CURRENT.name}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 14 }}>
            {picks.map((t) => {
              const on = chosen.includes(t);
              return (
                <button key={t} onClick={() => toggle(t)} aria-pressed={on} style={{ position: "relative", justifySelf: "center", transition: "transform 0.25s", transform: on ? "translateY(-4px)" : undefined }}>
                  <StockCert t={t} size="sm" style={{ outline: on ? "2px solid var(--accent)" : "none", outlineOffset: 3 }} />
                </button>
              );
            })}
          </div>
          {inverse.length > 0 && (
            <>
              <div className="eyebrow" style={{ margin: "28px 0 12px" }}>
                i tokens · seeded and trading
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                {inverse.map((x) => {
                  const on = chosen.includes(x.symbol);
                  return (
                    <button
                      key={x.symbol}
                      className={`chip${on ? " on" : ""}`}
                      onClick={() => toggle(x.symbol)}
                      aria-pressed={on}
                      title={`Goes up when ${x.stock} goes down`}
                      style={{ padding: "8px 14px", borderRadius: 999, border: `1px solid ${on ? "var(--accent)" : "var(--line)"}`, fontSize: 13 }}
                    >
                      <span className="mono" style={{ fontWeight: 600 }}>{x.symbol}</span>
                      <span className="dim" style={{ marginLeft: 6 }}>−1× {x.stock}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <div style={{ padding: 32, display: "flex", flexDirection: "column" }}>
          <div className="eyebrow" style={{ marginBottom: 20 }}>
            Your basket
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 10, marginBottom: 22 }}>
            <input className="field" value={name} onChange={(e) => setName(e.target.value.slice(0, 32))} placeholder="Name" aria-label="Basket name" style={{ fontSize: 15 }} />
            <input className="field mono" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))} placeholder="TICKER" aria-label="Basket ticker" style={{ fontSize: 14 }} />
          </div>
          <div style={{ display: "grid", gap: 16, flex: 1, alignContent: "start" }}>
            {chosen.map((t, i) => (
              <div key={t} style={{ display: "grid", gridTemplateColumns: "64px 1fr 44px 20px", alignItems: "center", gap: 12, fontSize: 14 }}>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {t}
                </span>
                <span style={{ height: 4, background: "var(--line)", borderRadius: 2 }}>
                  <span style={{ display: "block", height: 4, width: `${bps[i] / 100}%`, background: "var(--accent)", borderRadius: 2, transition: "width 0.4s" }} />
                </span>
                <span className="num muted" style={{ textAlign: "right" }}>
                  {Math.round(bps[i] / 100)}%
                </span>
                <button onClick={() => toggle(t)} aria-label={`Remove ${t}`} className="dim">
                  <X size={15} />
                </button>
              </div>
            ))}
            {!chosen.length && <span className="dim">Pick at least 3.</span>}
          </div>
          <label className="eyebrow" htmlFor="thesis" style={{ display: "flex", justifyContent: "space-between", margin: "24px 0 10px" }}>
            <span>Your thesis</span>
            <span className="mono" style={{ color: thesisLen > 1000 ? "var(--down)" : undefined }}>
              {thesisLen}/1000
            </span>
          </label>
          <textarea
            id="thesis"
            className="field"
            value={thesis}
            onChange={(e) => setThesis(e.target.value)}
            placeholder="Why these stocks, at these weights? Make the case: it's stored in the basket for good."
            rows={4}
            style={{ width: "100%", resize: "vertical", fontSize: 14, lineHeight: 1.5, padding: "12px 14px", height: "auto", fontFamily: "var(--f-text)" }}
          />
          {variants && variants.live > 0 && (
            <div className="dim" style={{ fontSize: 12, marginTop: 10, lineHeight: 1.5 }}>
              {full
                ? `These stocks already have ${variants.max} live baskets, the most allowed. Buy into one, or change a stock.`
                : `${variants.live} of ${variants.max} variations of these stocks exist. The next needs a ${usd(baseSeed, 0)} seed and weights at least 10% apart from each.`}
            </div>
          )}
          <hr className="divider" style={{ margin: "24px 0" }} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14, marginBottom: 8 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
              <span className="muted">Seed</span>
              {(dollars || together0) && (
                <span className="filters" style={{ height: 30 }}>
                  {dollars && (
                    <button className={withUsd && !together ? "on" : undefined} onClick={() => (setWithUsd(true), setTogether(false))} style={{ height: 26, fontSize: 12 }}>
                      {dollar}
                    </button>
                  )}
                  <button
                    className={inKind ? "on" : undefined}
                    onClick={() => (setWithUsd(false), setTogether(false))}
                    disabled={hasInverse}
                    title={hasInverse ? "A basket with an i token is seeded in dollars" : undefined}
                    style={{ height: 26, fontSize: 12 }}
                  >
                    Stocks
                  </button>
                  {together0 && (
                    <button className={together ? "on" : undefined} onClick={() => setTogether(true)} style={{ height: 26, fontSize: 12 }}>
                      Together
                    </button>
                  )}
                </span>
              )}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <span className="num muted">$</span>
              <input className="field num" inputMode="decimal" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={together ? "Your part of the seed in dollars" : "Seed in dollars"} style={{ width: 90, height: 34, textAlign: "right", fontSize: 14 }} />
            </span>
          </div>
          <div className="dim" style={{ fontSize: 12, marginBottom: 20, lineHeight: 1.5 }}>
            {together
              ? sharedErr
                ? sharedErr
                : !readyToCheck
                  ? "Pick your stocks, name the basket and write the thesis, then we check the seed target."
                  : !shared
                    ? "Checking the seed target…"
                    : `The seed target is ${usd(shared.targetUsd, 2)}. You put in at least ${Math.round(CREATOR_MIN_SHARE * 100)}% (${usd(shared.minFirstUsd, 2)}) now, locked until it fills; anyone can add the rest on the Seeding page. Everyone gets in at one price, and if it isn't full in 7 days, everyone gets their money back. 1% seed fee at fill, half of it to you.`
              : withUsd
              ? noRoute.length
                ? `${noRoute.join(", ")} can't be bought with ${dollar} yet: use Stocks.`
                : `Paid in ${dollar}: we buy the stocks at your weights. 1% seed fee, half of it back to you as the creator, plus pool costs. At least ${usd(minSeed, 0)}, so the seed clears the ${usd(baseSeed, 0)} minimum.`
              : ok && seedUsd >= 10 && !hasInverse
                ? chosen.map((t, i) => `${((seedUsd * bps[i]) / 10_000 / STOCKS[t].price).toFixed(4)} ${STOCKS[t].symbol}`).join(" · ")
                : "At least $10, paid from your wallet at the weights above."}
          </div>
          <button className="btn btn-lime" disabled={disabled} onClick={create}>
            {label}
          </button>
          {steps.length > 0 && <Steps steps={steps} />}
          {err && <div className="modal-err">{err}</div>}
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
  ["Where do prices come from?", "Chainlink feeds for each stock token on Robinhood Chain and Base, dividends included. On Elysium, Hyperliquid's own spot markets."],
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
