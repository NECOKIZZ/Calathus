// Create a basket: pick stocks, iTokens and outcome tokens, set each weight with a slider, choose Wild or Balanced, and
// seed it in the chain's dollar (USDG on Robinhood Chain, USDC elsewhere), alone or with others.
// Laid out after kickoffstocks' create flow: picks on the left, the basket taking shape on the right.
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { parseUnits, type Address } from "viem";
import { MODE_LABEL, MODE_NOTE, PREVIEW, STOCKS, usd, type Basket } from "../data";
import { CURRENT } from "../chains";
import { ZAP, dollarBalance, factoryTakes, rebalancerLive, unzappable, variantsOf, zapCreate, type Leg, type Step } from "../onchain";
import { CREATOR_MIN_SHARE, canSeedTogether, liveInverseTokens, openBasketSeed, sharedSeedTarget, type LiveInverse } from "../seeding";
import { reloadBaskets } from "../baskets";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { shortReasonOf } from "../errors";
import { retryRateLimit } from "../rpc";
import { Steps } from "../components/Steps";
import { InverseCert, OutcomeCert, StockCert } from "../components/Cert";
import { BasketToken } from "../components/BasketToken";
import { hasIToken, isIToken } from "../itokenView";
import { OutcomeLogo, StockLogo, go, Shimmer } from "../components/shared";
import { OUTCOME_ZAP, deskCreate } from "../outcomeDesk";
import { HAS_OUTCOMES, HIP4, chanceOf, readBook, readOutcomes, type OutcomeSide } from "../outcomes";
import { HYPER } from "../itokens";
import { DESK, PAYS, USES_DESK, cancelOrder, deskSeed, elysiumSeedTarget, hypeUsd, payUsd, SEED_FEE, type Pay } from "../desk";

const PICKS = ["NVDA", "MSFT", "COIN", "AMZN", "GOOGL", "META", "TSM", "AMD", "TSLA", "SPY", "QQQ", "MU", "AAPL", "SKHY", "SPCX", "PLTR"];
const MIN_W = 5; //  each holding, in % (the factory's limits)
const MAX_W = 50;
const MAX_PICKS = 10;
// Outcome tokens (HIP-4): a small slice, 5% each and 10% together (the factory's limits), so at most two
const OUT_W = 5;
const MAX_OUTCOMES = 2;
// Outcome tokens live on HyperEVM, so only a basket on the same chain can hold them
const OUTCOMES_HERE = HAS_OUTCOMES && !!HIP4 && !!HYPER && (PREVIEW || HIP4.chainId === CURRENT.id);

/** Even weights in whole percent, the remainder on the first: 3 picks = 34/33/33. Outcome tokens
 *  (`fixed`) stay at 5% and the rest share what's left. */
function even(list: string[], fixed: (t: string) => boolean = () => false): Record<string, number> {
  const out = list.filter(fixed);
  const rest = list.filter((t) => !fixed(t));
  const room = 100 - OUT_W * out.length;
  const n = rest.length;
  const base = n ? Math.floor(room / n) : 0;
  return Object.fromEntries([...out.map((t) => [t, OUT_W] as const), ...rest.map((t, i) => [t, base + (i === 0 ? room - base * n : 0)] as const)]);
}

const isI = (t: string) => /^i[A-Z0-9]+$/.test(t) && !!STOCKS[t.slice(1)];

/** The basket builder. `first`: a stock or iToken to start with (the + on its card), placed first. */
export function Builder({ first }: { first?: string }) {
  const here = PICKS.filter((t) => STOCKS[t]).concat(Object.keys(STOCKS).filter((t) => !PICKS.includes(t)));
  const [tab, setTab] = useState<"Stocks" | "iTokens" | "Outcomes">(first && isI(first) ? "iTokens" : "Stocks");
  // outcome tokens on this chain, and which of them the factory takes
  const [outs, setOuts] = useState<OutcomeSide[]>([]);
  const [outChance, setOutChance] = useState<Record<string, number | null>>({});
  const [outTaken, setOutTaken] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!OUTCOMES_HERE) return;
    let on = true;
    readOutcomes().then((l) => {
      if (!on) return;
      const open = l.filter((o) => o.status === "open");
      setOuts(open);
      Promise.all(open.map((o) => readBook(o).then((b) => [o.address, chanceOf(b)] as const))).then((x) => on && setOutChance(Object.fromEntries(x)));
      if (!PREVIEW) factoryTakes(open.map((o) => o.address)).then((m) => on && setOutTaken(m), () => undefined);
    }, () => undefined);
    return () => {
      on = false;
    };
  }, []);
  const outOf = (t: string) => outs.find((o) => o.symbol === t);
  const isOut = (t: string) => !!outOf(t);
  const start = first && (STOCKS[first] || (PREVIEW && isI(first))) ? [first] : here.slice(0, 3);
  const [chosen, setChosen] = useState<string[]>(start);
  const [weights, setWeights] = useState<Record<string, number>>(() => even(start));
  const setPicks = (next: string[]) => {
    setChosen(next);
    setWeights(even(next, isOut));
  };
  const nOut = chosen.filter(isOut).length;
  const toggle = (t: string) =>
    setPicks(
      chosen.includes(t)
        ? chosen.filter((x) => x !== t)
        : chosen.length >= MAX_PICKS || (isOut(t) && nOut >= MAX_OUTCOMES)
          ? chosen
          : [...chosen, t],
    );

  // iTokens a basket may hold: on a live chain only those whose own $200 seed has filled (the factory
  // refuses the rest); on a preview chain every stock's, as examples.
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
  const iAvailable = (t: string) => PREVIEW || !!inv(t);
  useEffect(() => {
    if (first && isI(first) && inv(first) && !chosen.includes(first)) setPicks([first, ...chosen].slice(0, MAX_PICKS));
  }, [first, inverse.length]);

  // Wild or Balanced: the factory takes Balanced only once its owner turns it on
  const [mode, setMode] = useState<0 | 1>(0);
  const [balancedOpen, setBalancedOpen] = useState(false);
  useEffect(() => {
    if (PREVIEW) return;
    rebalancerLive().then(setBalancedOpen, () => undefined);
  }, []);

  const total = chosen.reduce((s, t) => s + (weights[t] ?? 0), 0);
  const weightsOk = total === 100 && chosen.every((t) => (isOut(t) ? (weights[t] ?? 0) === OUT_W : (weights[t] ?? 0) >= MIN_W && (weights[t] ?? 0) <= MAX_W));
  const ok = chosen.length >= 2;
  const tokenOf = (t: string): Address => STOCKS[t]?.token ?? outOf(t)?.address ?? inv(t)!.token;
  const legs = (): Leg[] => chosen.map((t) => ({ token: tokenOf(t), symbol: STOCKS[t]?.symbol ?? t, weightBps: (weights[t] ?? 0) * 100 }));
  const usable = chosen.every((t) => STOCKS[t] || inv(t) || isOut(t));
  // why a basket with outcome tokens can't be made yet, if it can't. An outcome token fills in
  // Hyperliquid's next batch, so the outcome desk orders it first and creates the basket a minute on.
  const outBlock =
    nOut === 0 || PREVIEW
      ? null
      : !OUTCOME_ZAP
        ? { short: "Outcomes open soon here", text: "Baskets with outcomes open once the outcome desk is deployed on this chain." }
        : chosen.some((t) => isOut(t) && !outTaken[outOf(t)!.address.toLowerCase()])
          ? { short: "An outcome isn't listed for baskets", text: "This outcome isn't listed for baskets yet." }
          : null;

  const w = useWallet();
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [seed, setSeed] = useState("25");
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ordered, setOrdered] = useState(false);
  const seedUsd = parseFloat(seed) || 0;
  // one way to pay: the chain's dollar, alone (the router buys the holdings) or with others (BasketSeeder)
  const dollar = ZAP?.dollar.symbol ?? CURRENT.dollar;
  const together0 = canSeedTogether();
  // Elysium: seed alone through the fill desk, in HYPE (default) or USDC
  const alone0 = !!ZAP || USES_DESK;
  // A chain that can't seed alone always seeds together
  const sharedOnly = !alone0 && together0;
  // Where both exist, the amount decides: the full minimum makes the basket live now, and less starts a
  // shared seed (BasketSeeder) that others fill within 7 days, refunded if it doesn't fill
  const sharedAvail = together0 && !USES_DESK && nOut === 0; // outcome legs can't go in a shared seed yet
  // The connected wallet's dollars, so a seed it can't cover is stopped here, before the wallet is asked
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    setHeld(null);
    if (!ZAP || USES_DESK || !w.address) return;
    let on = true;
    dollarBalance(w.address).then((b) => on && setHeld(Number(b) / 10 ** ZAP!.dollar.decimals), () => undefined);
    return () => {
      on = false;
    };
  }, [w.address, busy]);
  const short = held !== null && seedUsd > held + 1e-9;
  const [pay, setPay] = useState<Pay>("HYPE");
  const [hype, setHype] = useState<number | null>(null);
  const [placed, setPlaced] = useState<{ id: bigint | null; symbol: string; cancelled?: boolean } | null>(null);
  useEffect(() => {
    if (!USES_DESK) return;
    hypeUsd().then((h) => {
      setHype(h);
      // start the HYPE seed near the minimum rather than at 25 HYPE
      if (h) setSeed((cur) => (cur === "25" ? String(Math.ceil((100 / h) * 100) / 100) : cur));
    }, () => undefined);
  }, []);
  const [shared, setShared] = useState<{ targetUsd: number; minFirstUsd: number } | null>(null);
  // why a shared seed can't start: the full sentence, and a few words for the button
  const [sharedErr, setSharedErr] = useState<{ text: string; short: string } | null>(null);
  const [recheck, setRecheck] = useState(0);
  // variations of the same holdings: at most 5 live, the seed doubling for each ($10, $20, $40, $80, $160)
  const [variants, setVariants] = useState<{ live: number; max: number; nextSeedUsd: number | null; hypeUsd: number | null } | null>(null);
  useEffect(() => {
    setVariants(null);
    if (PREVIEW || chosen.length < 2 || !usable) return;
    let on = true;
    variantsOf(chosen.map(tokenOf)).then((v) => on && setVariants(v), () => undefined);
    return () => {
      on = false;
    };
  }, [chosen.join(), inverse.length]);
  const baseSeed = variants?.nextSeedUsd ?? 10;
  const minW = Math.min(...chosen.map((t) => weights[t] ?? 0).filter((x) => x > 0), 100);
  // Elysium's factory wants the larger of 1 HYPE and $12 over the smallest weight; the desk takes 1% first
  const deskMinUsd = Math.max(baseSeed, elysiumSeedTarget(minW, hype)) / (1 - SEED_FEE) * 1.02;
  // A dollar seed must reach the same target after the 1% seed fee and the pools' costs (about 0.3%),
  // with the HYPE price the factory itself holds (on testnet that is testnet HYPE's price).
  const zapMinUsd = (Math.max(baseSeed, elysiumSeedTarget(minW, variants?.hypeUsd ?? null)) / (1 - SEED_FEE)) * 1.03;
  const minSeed = USES_DESK ? Math.ceil(deskMinUsd) : Math.ceil(zapMinUsd);
  const seedWorth = USES_DESK ? payUsd(pay, seedUsd, hype) : seedUsd;
  const full = variants !== null && variants.nextSeedUsd === null;
  // the minimum depends on the factory's own HYPE price: until it's read, don't show a guess
  const minKnown = USES_DESK || PREVIEW || !usable || variants !== null;
  const [thesis, setThesis] = useState("");
  const thesisLen = new TextEncoder().encode(thesis.trim()).length;
  const thesisOk = thesisLen >= 40 && thesisLen <= 1000;
  // iTokens are bought at their NAV through the router, so they never need a pool
  const noRoute = ZAP ? unzappable(chosen.filter((t) => STOCKS[t]).map(tokenOf)).map((a) => Object.values(STOCKS).find((x) => x.token === a)?.ticker ?? a) : [];
  const named = name.trim().length >= 2 && /^[A-Z0-9]{2,8}$/.test(symbol);
  const readyToCheck = ok && weightsOk && named && thesisOk && !full && usable;
  // under the live-now minimum (and under the shared target, so a round can't start already full)
  const together = nOut === 0 && (sharedOnly || (sharedAvail && !!ZAP && !PREVIEW && minKnown && seedUsd < Math.min(minSeed, shared?.targetUsd ?? minSeed)));
  useEffect(() => {
    setShared(null);
    setSharedErr(null);
    if (!sharedAvail || !readyToCheck) return;
    let on = true;
    const t = setTimeout(() => {
      // a busy network is tried again a few times before it counts as a failure
      retryRateLimit(() => sharedSeedTarget({ name: name.trim(), symbol, thesis: thesis.trim(), legs: legs(), mode })).then(
        (r) => {
          if (!on) return;
          setShared(r);
          if (sharedOnly) setSeed((cur) => ((parseFloat(cur) || 0) < r.minFirstUsd ? String(Math.ceil(r.minFirstUsd)) : cur));
        },
        (e) => on && setSharedErr({ text: friendly(e), short: shortReasonOf(e) }),
      );
    }, 400);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [sharedAvail, readyToCheck, chosen.join(), JSON.stringify(weights), name, symbol, thesis, mode, recheck]);

  async function create() {
    setErr(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    setBusy(true);
    try {
      const ls = legs();
      if (nOut > 0) {
        if (!ZAP) throw new Error(`Seeding alone in ${dollar} isn't open on ${CURRENT.name} yet.`);
        await deskCreate({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, usdIn: parseUnits(seed, ZAP.dollar.decimals), owner: w.address, mode }, setSteps);
        setOrdered(true);
        return;
      }
      if (together) {
        await openBasketSeed({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, mode }, seedUsd, w.address, setSteps);
        go("/markets/seeding");
        return;
      }
      if (USES_DESK) {
        if (!DESK) throw new Error(`Seeding with ${pay} isn't open on ${CURRENT.name} yet.`);
        const id = await deskSeed({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, mode, pay, amount: seed, owner: w.address }, setSteps);
        setPlaced({ id, symbol });
        return;
      }
      if (!ZAP) throw new Error(`Seeding alone in ${dollar} isn't open on ${CURRENT.name} yet.`);
      const addr = await zapCreate({ name: name.trim(), symbol, thesis: thesis.trim(), legs: ls, usdIn: parseUnits(seed, ZAP.dollar.decimals), owner: w.address, mode }, 0.01, setSteps);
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
      ? `Add ${2 - chosen.length} more`
      : !weightsOk
        ? total !== 100
          ? `Weights add up to ${total}%`
          : `Each between ${MIN_W}% and ${MAX_W}%`
        : outBlock
          ? outBlock.short
        : !named
          ? "Name it first"
          : !thesisOk
            ? "Write your thesis"
            : full
              ? "5 variations already exist"
              : !together && !alone0
                ? `Seeding alone isn't open yet`
                : sharedErr
                  ? sharedErr.short
                  : together && !shared
                    ? "Checking the seed target…"
                    : together && shared && seedUsd < shared.minFirstUsd
                      ? `Put in at least ${usd(shared.minFirstUsd, 2)}`
                      : together && shared && seedUsd > shared.targetUsd
                        ? `At most ${usd(shared.targetUsd, 2)}`
                        : !together && !minKnown
                          ? "Checking the minimum…"
                        : !together && seedWorth < minSeed
                          ? `Seed at least ${usd(minSeed, 0)}`
                          : !w.address
                            ? "Connect wallet"
                            : !onRightChain(w)
                              ? `Switch to ${CURRENT.short}`
                              : busy
                                ? "Check your wallet…"
                                : short
                                  ? `This wallet has ${usd(held!, 2)} ${dollar}`
                                  : together
                                  ? "Start the seed"
                                  : "Create basket";
  const sharedBad = together && (!shared || !!sharedErr || seedUsd < shared.minFirstUsd || seedUsd > shared.targetUsd);
  // a factory rule that fails blocks either path; a busy network only asks for another check
  const ruleErr = !!sharedErr && !/busy/i.test(sharedErr.short);
  const disabled =
    PREVIEW || !!outBlock || !ok || !weightsOk || !named || !thesisOk || full || busy || !usable || short || ruleErr || (together ? sharedBad : !alone0 || !minKnown || seedUsd < minSeed || noRoute.length > 0);

  // the basket as it will look: its token and its holdings
  const preview: Pick<Basket, "symbol" | "parts"> = { symbol: symbol || "NEW", parts: chosen.map((t) => ({ t, w: weights[t] ?? 0 })) };
  // only stocks Hyperliquid can short have an iToken
  const iList = here.filter(hasIToken).map((t) => `i${t}`);
  const nStocks = chosen.filter((t) => !isIToken(t) && !isOut(t)).length;
  const nI = chosen.length - nStocks - nOut;
  // the Outcomes tab always shows, so people know outcomes exist, even with none open
  const TABS = ["Stocks", "iTokens", "Outcomes"] as const;

  return (
    <div className="builder">
      <div className="builder-picks">
        <div className="tabs" role="tablist" aria-label="Pick from">
          {TABS.map((x) => {
            const c = x === "Stocks" ? nStocks : x === "iTokens" ? nI : nOut;
            return (
              <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? "on" : undefined} onClick={() => setTab(x)}>
                {x}
                {c > 0 && <span className="tab-count">{c}</span>}
              </button>
            );
          })}
        </div>
        {/* everything picked, from both tabs, in one row: stocks and iTokens mix in one basket */}
        {chosen.length > 0 && (
          <div className="pick-tray" aria-label="Your picks">
            {chosen.map((t) => (
              <button key={t} className="pick-chip" onClick={() => toggle(t)} title={`Remove ${t}`}>
                {isOut(t) ? <OutcomeLogo asset={outOf(t)!.asset} side={outOf(t)!.side} sideName={outOf(t)!.sideName} size={18} /> : <StockLogo t={t} size={18} inverse={isIToken(t)} />}
                <span className="nocase">{t}</span>
                <span className="dim">{weights[t] ?? 0}%</span>
                <X size={12} />
              </button>
            ))}
          </div>
        )}
        <p className="dim" style={{ fontSize: 13, margin: "14px 0 18px", lineHeight: 1.5 }}>
          {tab === "Stocks"
            ? `Pick 2 to ${MAX_PICKS} holdings on ${CURRENT.name}. Tap a card to add or remove it.`
            : tab === "Outcomes"
              ? `Pays $1 if its side wins, $0 if not. Up to ${MAX_OUTCOMES}, ${OUT_W}% each. Balanced baskets only.`
            : PREVIEW
              ? "Each iToken goes up when its stock goes down. Add one to hedge a holding, or to bet against a stock. Examples on this preview."
              : "Each iToken goes up when its stock goes down. Only iTokens whose own $200 seed is full can go in a basket."}
        </p>
        {tab === "Outcomes" ? (
          <div className="builder-grid">
            {outs.length === 0 && <span className="dim" style={{ fontSize: 13, gridColumn: "1 / -1" }}>No stock outcome markets open right now.</span>}
            {outs.map((o) => {
              const on = chosen.includes(o.symbol);
              const full = !on && nOut >= MAX_OUTCOMES;
              return (
                <button
                  key={o.address}
                  onClick={() => !full && toggle(o.symbol)}
                  aria-pressed={on}
                  disabled={full}
                  title={full ? `At most ${MAX_OUTCOMES} outcome tokens in a basket` : `${o.question} ${o.sideName}`}
                  className={`pick${on ? " on" : ""}${full ? " off" : ""}`}
                >
                  <OutcomeCert o={o} chance={outChance[o.address]} size="sm" />
                  {on && <span className="pick-w">{OUT_W}%</span>}
                </button>
              );
            })}
          </div>
        ) : (
        <div className="builder-grid">
          {(tab === "Stocks" ? here : iList).map((t) => {
            const on = chosen.includes(t);
            const can = tab === "Stocks" || iAvailable(t);
            return (
              <button
                key={t}
                onClick={() => can && toggle(t)}
                aria-pressed={on}
                disabled={!can}
                title={can ? undefined : `${t} isn't seeded yet`}
                className={`pick${on ? " on" : ""}${can ? "" : " off"}`}
              >
                {tab === "Stocks" ? <StockCert t={t} size="sm" /> : <InverseCert t={t.slice(1)} size="sm" />}
                {on && <span className="pick-w">{weights[t] ?? 0}%</span>}
              </button>
            );
          })}
        </div>
        )}
      </div>

      <div className="builder-side">
        <div className="builder-head">
          <BasketToken symbol={preview.symbol} parts={preview.parts.length ? preview.parts : [{ t: "?", w: 1 }]} size={56} />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 10, flex: 1 }}>
            <input className="field" value={name} onChange={(e) => setName(e.target.value.slice(0, 32))} placeholder="Name" aria-label="Basket name" style={{ fontSize: 15 }} />
            <input className="field mono" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))} placeholder="TICKER" aria-label="Basket ticker" style={{ fontSize: 14 }} />
          </div>
        </div>

        <div className="builder-label">
          <span className="eyebrow">Weights</span>
          <span className="mono" style={{ fontSize: 12, color: total === 100 ? "var(--text-3)" : "var(--down)" }}>
            {total}% of 100% · {MIN_W} to {MAX_W}% each
          </span>
        </div>
        <div className="weights">
          {chosen.map((t) => (
            <div key={t} className="wrow">
              <span className="wrow-name">
                {isOut(t) ? <OutcomeLogo asset={outOf(t)!.asset} side={outOf(t)!.side} sideName={outOf(t)!.sideName} size={22} /> : <StockLogo t={t} size={22} />}
                <b className="nocase">{t}</b>
              </span>
              {isOut(t) ? (
                <span className="dim mono" style={{ fontSize: 12, gridColumn: "span 2", textAlign: "right" }}>
                  {OUT_W}% fixed
                </span>
              ) : (
              <>
              <input
                type="range"
                min={MIN_W}
                max={MAX_W}
                step={1}
                value={weights[t] ?? 0}
                onChange={(e) => setWeights((m) => ({ ...m, [t]: Number(e.target.value) }))}
                aria-label={`${t} weight`}
              />
              <input
                className="field num wrow-num"
                inputMode="numeric"
                value={weights[t] ?? 0}
                onChange={(e) => setWeights((m) => ({ ...m, [t]: Math.min(MAX_W, Number(e.target.value.replace(/\D/g, "")) || 0) }))}
                aria-label={`${t} weight in percent`}
              />
              </>
              )}
              <button onClick={() => toggle(t)} aria-label={`Remove ${t}`} className="dim">
                <X size={15} />
              </button>
            </div>
          ))}
          {!chosen.length && <span className="dim">Pick at least 3.</span>}
        </div>
        {chosen.length > 1 && total !== 100 && (
          <button className="btn-text link-u" style={{ height: "auto", fontSize: 13, marginTop: 10 }} onClick={() => setWeights(even(chosen, isOut))}>
            Split evenly
          </button>
        )}

        <div className="builder-label">
          <span className="eyebrow">Kind</span>
        </div>
        <div className="mode-pick" role="radiogroup" aria-label="Kind of basket">
          {([0, 1] as const).map((m) => {
            const key = m === 0 ? "Rider" : "Rebalancer";
            const can = m === 0 || balancedOpen;
            return (
              <button key={m} role="radio" aria-checked={mode === m} className={mode === m ? "on" : undefined} disabled={!can} onClick={() => setMode(m)}>
                <b>{MODE_LABEL[key]}</b>
                <span>{can ? MODE_NOTE[key] : "Not open yet. The contracts take Balanced baskets once Calathus turns it on."}</span>
              </button>
            );
          })}
        </div>

        <label className="eyebrow builder-label" htmlFor="thesis">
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
          placeholder="Why these holdings, at these weights? Make the case: it's stored in the basket for good."
          rows={4}
          style={{ width: "100%", resize: "vertical", fontSize: 14, lineHeight: 1.5, padding: "12px 14px", height: "auto", fontFamily: "var(--f-text)" }}
        />
        {variants && variants.live > 0 && (
          <div className="dim" style={{ fontSize: 12, marginTop: 10, lineHeight: 1.5 }}>
            {full
              ? `These holdings already have ${variants.max} live baskets, the most allowed. Mint into one, or change a holding.`
              : `${variants.live} of ${variants.max} variations of these holdings exist. The next needs a ${usd(baseSeed, 0)} seed and weights at least 10% apart from each.`}
          </div>
        )}

        <hr className="divider" style={{ margin: "24px 0" }} />
        <div className="builder-seed">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
            {USES_DESK ? (
              <>
                <span className="muted">Seed with</span>
                <span className="pay-pick" role="radiogroup" aria-label="Seed with">
                  {PAYS.map((p) => (
                    <button key={p} role="radio" aria-checked={pay === p} className={pay === p ? "on" : undefined} onClick={() => (setPay(p), setSeed(p === "HYPE" ? (hype ? String(Math.ceil((minSeed / hype) * 100) / 100) : "2") : String(Math.max(25, minSeed))))}>
                      {p}
                    </button>
                  ))}
                </span>
              </>
            ) : (
              <span className="muted">How much to seed, in {dollar}</span>
            )}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            {!(USES_DESK && pay === "HYPE") && <span className="num muted">$</span>}
            <input className="field num" inputMode="decimal" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^0-9.]/g, ""))} aria-label={together ? `Your part of the seed in ${dollar}` : `How much to seed, in ${USES_DESK ? pay : dollar}`} style={{ width: 90, height: 34, textAlign: "right", fontSize: 14 }} />
            {USES_DESK && pay === "HYPE" && <span className="num muted">HYPE</span>}
          </span>
        </div>
        <div className="dim" style={{ fontSize: 12, margin: "8px 0 20px", lineHeight: 1.5 }}>
          {together
            ? sharedErr
              ? null
              : !readyToCheck
                ? "Pick your holdings, set the weights, name the basket and write the thesis, then we check the seed target."
                : !shared
                  ? "Checking the seed target…"
                  : !sharedOnly
                    ? `${usd(minSeed, 0)} makes the basket live now. With less, it starts as a shared seed: it waits on the Seeding tab in Markets until others bring it to ${usd(shared.targetUsd, 2)}, and if it doesn't fill in 7 days, everyone gets their ${dollar} back. You need at least ${usd(shared.minFirstUsd, 2)} to start, and that part stays locked until it fills or refunds.`
                    : `The seed target is ${usd(shared.targetUsd, 2)}. You put in at least ${Math.round(CREATOR_MIN_SHARE * 100)}% (${usd(shared.minFirstUsd, 2)}) now, locked until it fills; anyone can add the rest in the Seeding tab on Markets. Everyone gets in at one price, and if it isn't full in 7 days, everyone gets their ${dollar} back.`
            : USES_DESK
              ? `${pay === "HYPE" ? `${seedUsd || 0} HYPE is about ${usd(seedWorth, 2)}. ` : ""}Your ${pay} goes into an order; the stocks are delivered at your weights at the price feed, and the basket is created with you as its creator. Cancel any time before it fills. 1% seed fee, half of it back to you. At least ${usd(minSeed, 0)}${pay === "HYPE" && hype ? ` (${(minSeed / hype).toFixed(2)} HYPE)` : ""}.`
              : noRoute.length
              ? `${noRoute.join(", ")} can't be swapped from ${dollar} yet. Pick another.`
              : !minKnown
                ? <Shimmer w={280} />
              : `You need at least ${usd(minSeed, 0)} to make the basket live now. Your ${dollar} is swapped into the stocks at your weights. 1% seed fee, half of it back to you as the creator, plus pool costs.${sharedAvail && shared ? ` Or start with as little as ${usd(shared.minFirstUsd, 2)} and others can add the rest within 7 days; if it doesn't fill, everyone gets their money back.` : ""}`}
        </div>
        {sharedErr && (
          // the reason the seed can't start, in full and right above the button
          <div className="modal-err" role="alert" style={{ margin: "0 0 12px" }}>
            {sharedErr.text}{" "}
            {/busy/i.test(sharedErr.short) && (
              <button className="btn-text" style={{ fontSize: 12, height: "auto" }} onClick={() => setRecheck((x) => x + 1)}>
                Check again
              </button>
            )}
          </div>
        )}
        {ordered && (
          <p className="dim" role="status" style={{ fontSize: 13, margin: "0 0 12px", lineHeight: 1.5 }}>
            Order in. Your basket is created in about a minute, once the outcome tokens fill. It shows in Markets then.
          </p>
        )}
        {outBlock && (
          <p className="dim" role="status" style={{ fontSize: 13, margin: "0 0 12px", lineHeight: 1.5 }}>
            {outBlock.text}
          </p>
        )}
        <button className="btn btn-lime" disabled={disabled} onClick={create}>
          {label}
        </button>
        {steps.length > 0 && <Steps steps={steps} />}
        {err && <div className="modal-err">{err}</div>}
        {placed && (
          <p className="dim" role="status" style={{ fontSize: 13, marginTop: 12, lineHeight: 1.5 }}>
            {placed.cancelled
              ? `Cancelled. Your ${pay} is back in your wallet.`
              : `Your seed order for ${placed.symbol} is in. The stocks usually arrive within a minute, and ${placed.symbol} is created with you as its creator. Until then you can take it back.`}{" "}
            {!placed.cancelled && placed.id !== null && (
              <button
                className="btn-text"
                style={{ fontSize: 13, height: "auto" }}
                disabled={busy}
                onClick={async () => {
                  if (!w.address || placed.id === null) return;
                  setBusy(true);
                  setErr(null);
                  try {
                    await cancelOrder(placed.id, w.address, setSteps);
                    setPlaced({ ...placed, cancelled: true });
                  } catch (e) {
                    setErr(friendly(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Cancel the order
              </button>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
