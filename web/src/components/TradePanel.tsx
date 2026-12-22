import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { formatUnits, parseUnits, type Address } from "viem";
import { PREVIEW, STOCKS, shares as fmtShares, usd, type Basket } from "../data";
import { CURRENT } from "../chains";
import { LIVE, legOf, reloadBaskets } from "../baskets";
import { ROUTER_FEE, ZAP, client, dollarBalance, hasInverseLeg, mintShares, quoteZap, reclaimWaitingBuy, redeemShares, unzappable, vaultAbi, waitingBuys, zapIn, zapOut, type Step, type WaitingBuy } from "../onchain";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { Steps } from "./Steps";
import { DeskPanel } from "./DeskPanel";
import { USES_DESK } from "../desk";
import { poll } from "../rpc";
import { OUTCOME_ZAP, cancelDeskOrder, deskBuy, deskSell, hasOutcomeLeg, isOutcomeLeg, myDeskOrders, type DeskOrder } from "../outcomeDesk";

const SLIPPAGE = 0.01; // the zap reverts if it would give more than 1% less than the simulated amount
const POOL_COST = 0.006; // a rough allowance for pool fees and impact, for the estimate before a live quote

export type Side = "Buy" | "Sell" | "Mint" | "Redeem";

/** Trade a basket. With a zap on the chain (Robinhood: USDG), Buy and Sell swap through the stocks'
 *  own dollar pools and mint or redeem in kind underneath. Mint and Redeem pay and return the stocks
 *  themselves, with no fee. */
export function TradePanel({ b }: { b: Basket }) {
  // Elysium: buy with HYPE or USDC on the fill desk; the stocks themselves for mint and redeem
  const [desk, setDesk] = useState(USES_DESK);
  const [first, setFirst] = useState<Side | undefined>(undefined);
  if (desk) return <DeskPanel b={b} onInKind={(s) => (setFirst(s), setDesk(false))} />;
  return <InKindOrZap b={b} first={first} onDesk={USES_DESK ? () => setDesk(true) : undefined} />;
}

function InKindOrZap({ b, first, onDesk }: { b: Basket; first?: Side; onDesk?: () => void }) {
  const live = b.address ? LIVE.get(b.address.toLowerCase()) : undefined;
  // a basket with an outcome token buys and sells through the outcome desk, filled a batch later
  const withOutcome = !!live && hasOutcomeLeg(live.tokens);
  const missing = live ? unzappable(live.tokens.filter((t) => !(OUTCOME_ZAP && isOutcomeLeg(t)))).map((t) => legOf(t)?.ticker ?? t.slice(0, 6)) : [];
  // the chain's dollar route: live where a router is deployed; shown (disabled) on Robinhood's preview
  const dollars = !!ZAP || (PREVIEW && CURRENT.key !== "elysium");
  const zappable = dollars && missing.length === 0;
  const [kind, setKind] = useState(!zappable);
  const [side, setSide] = useState<Side>(first ?? (zappable ? "Buy" : "Mint"));
  const [amt, setAmt] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState<bigint | null>(null);
  const [cash, setCash] = useState<bigint | null>(null);
  const [quote, setQuote] = useState<bigint | null>(null);
  const [copied, setCopied] = useState(false);
  const [waiting, setWaiting] = useState<WaitingBuy[]>([]);
  const [orders, setOrders] = useState<DeskOrder[]>([]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const w = useWallet();
  const n = parseFloat(amt) || 0;
  const dollar = ZAP?.dollar.symbol ?? CURRENT.dollar;
  const dollarDec = ZAP?.dollar.decimals ?? 6;
  const usdSide = side === "Buy" || side === "Sell";

  // the visitor's shares and dollars
  useEffect(() => {
    setHeld(null);
    setCash(null);
    if (!live || !w.address || !onRightChain(w)) return;
    client.readContract({ address: live.address, abi: vaultAbi, functionName: "balanceOf", args: [w.address] }).then(setHeld, () => setHeld(null));
    dollarBalance(w.address).then(setCash, () => setCash(null));
  }, [live, w.address, w.chainId, steps.length]);

  // the visitor's buys of this basket still waiting for an i token to reopen, read from the router
  useEffect(() => {
    setWaiting([]);
    if (!live || !w.address || !onRightChain(w) || !ZAP || !hasInverseLeg(live.tokens)) return;
    let stop = false;
    const load = () => waitingBuys(w.address!, live.address).then((x) => !stop && setWaiting(x), () => {});
    load();
    const t = poll(() => (load(), setNow(Math.floor(Date.now() / 1000))), 30_000);
    return () => ((stop = true), clearInterval(t));
  }, [live, w.address, w.chainId, steps.length]);

  // the visitor's outcome-desk orders on this basket that haven't filled yet
  useEffect(() => {
    setOrders([]);
    if (!live || !w.address || !onRightChain(w) || !withOutcome) return;
    let stop = false;
    const load = () => myDeskOrders(w.address!).then((x) => !stop && setOrders(x.filter((o) => o.state === "waiting" && o.basket.toLowerCase() === live.address.toLowerCase())), () => {});
    load();
    const t = poll(load, 15_000);
    return () => ((stop = true), clearInterval(t));
  }, [live, w.address, w.chainId, steps.length]);

  async function takeBack(id: bigint) {
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      await cancelDeskOrder(id, setSteps);
      setNote("Taken back. Everything the order held is in your wallet.");
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  async function reclaim(id: bigint) {
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      await reclaimWaitingBuy(id, setSteps);
      setNote(`Your ${dollar} is back in your wallet.`);
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  // a live quote for Buy and Sell, once the wallet allows the router (a simulation of the real zap)
  useEffect(() => {
    setQuote(null);
    if (!usdSide || !live || !w.address || !onRightChain(w) || !n || !ZAP || withOutcome) return;
    const amount = side === "Buy" ? parseUnits(amt, dollarDec) : parseUnits(amt, 18);
    const t = setTimeout(() => quoteZap(live, side === "Buy" ? "buy" : "sell", amount, w.address!, b.price).then(setQuote), 350);
    return () => clearTimeout(t);
  }, [amt, side, live, w.address, w.chainId, steps.length]);

  const fee = side === "Buy" ? ROUTER_FEE.basket + (live?.creatorFeeBps ?? 0) / 10_000 : ROUTER_FEE.basket;
  const estimate = side === "Buy" ? (n * (1 - fee - POOL_COST)) / (b.price || 1) : side === "Sell" ? n * b.price * (1 - fee - POOL_COST) : 0;
  const exact = quote === null ? null : side === "Buy" ? Number(formatUnits(quote, 18)) : Number(formatUnits(quote, dollarDec));

  // what n shares are made of, for Mint and Redeem
  const legs = b.parts.map((p, i) => {
    const s = (live && legOf(live.tokens[i])) || STOCKS[p.t];
    const per = live && b.supply ? Number(live.holdings[i]) / 10 ** (s?.decimals ?? 18) / b.supply : (b.price * p.w) / 100 / (s?.price ?? 1);
    return { t: p.t, symbol: s?.symbol ?? p.t, qty: per * n, usd: per * n * (s?.price ?? 0) };
  });
  const value = legs.reduce((s, l) => s + l.usd, 0);
  const heldShares = held === null ? null : Number(held) / 1e18;
  const cashNum = cash === null ? null : Number(formatUnits(cash, dollarDec));

  function pick(s: Side) {
    setSide(s);
    setSteps([]);
    setErr(null);
    setAmt("");
  }

  async function go() {
    setErr(null);
    setNote(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    if (!live) return;
    setBusy(true);
    try {
      if (side === "Buy") {
        const a = parseUnits(amt, dollarDec);
        if (cash !== null && a > cash) throw new Error(`You have ${usd(cashNum!)} ${dollar}.`);
        if (withOutcome) {
          await deskBuy(live, a, w.address, SLIPPAGE, Math.round(ROUTER_FEE.basket * 10_000), setSteps);
          setNote(`Order in. Your ${b.symbol} arrives in about a minute, once the outcome tokens fill.`);
          setAmt("");
          return;
        }
        const r = await zapIn(live, a, w.address, SLIPPAGE, setSteps);
        if (r.waiting)
          setNote(
            `One of ${b.symbol}'s iTokens is settling a transfer or paused, so your ${dollar} is waiting. The mint goes through by itself once it reopens, usually within minutes, at the price then. If it hasn't after an hour, you can take your ${dollar} back below.`,
          );
      } else {
        const sh = parseUnits(amt, 18);
        if ((side === "Sell" || side === "Redeem") && held !== null && sh > held) throw new Error(`You hold ${fmtShares(heldShares!)} ${b.symbol}.`);
        if (side === "Sell" && withOutcome) {
          await deskSell(live, sh, w.address, SLIPPAGE, setSteps);
          setNote(`Sold. The stocks paid now; the outcome tokens pay in about a minute.`);
        } else if (side === "Sell") await zapOut(live, sh, w.address, b.price, SLIPPAGE, setSteps);
        else if (side === "Mint") await mintShares(live, live.tokens.map((t) => legOf(t)?.symbol ?? t.slice(0, 6)), sh, w.address, setSteps);
        else await redeemShares(live, sh, w.address, setSteps);
      }
      setAmt("");
      await reloadBaskets();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const unit = side === "Buy" ? dollar : b.symbol;
  const label = PREVIEW
    ? `Opens when ${CURRENT.short} goes live`
    : !n
      ? side === "Buy"
        ? `Enter ${dollar}`
        : "Enter shares"
      : !w.address
        ? "Connect wallet"
        : !onRightChain(w)
          ? `Switch to ${CURRENT.short}`
          : busy
            ? "Check your wallet…"
            : side === "Buy"
              ? `Mint with ${usd(n)}`
              : side === "Sell"
                ? `Redeem ${fmtShares(n)} ${b.symbol} for ${dollar}`
                : side === "Redeem"
                  ? `Redeem ${fmtShares(n)} ${b.symbol} for the stocks`
                  : `Mint ${fmtShares(n)} ${b.symbol}${onDesk ? "" : " with the stocks"}`;
  const quick = side === "Buy" ? [25, 100, 500] : [1, 5, 10];
  const row = (k: string, v: string, strong = false) => (
    <div key={k} style={{ display: "flex", justifyContent: "space-between" }}>
      <span className="muted">{k}</span>
      <span className="num" style={strong ? { fontWeight: 600 } : undefined}>
        {v}
      </span>
    </div>
  );

  return (
    <div className="plate plate-lit" style={{ padding: 24, alignSelf: "start", position: "sticky", top: 80 }}>
      <div className="tabs" style={{ gap: 32 }}>
        {(kind ? (["Mint", "Redeem"] as const) : (["Buy", "Sell"] as const)).map((s) => (
          // Mint and Redeem whether paid in dollars or in the stocks: buy and sell are kept for a
          // secondary market. On the fill desk's chain, Mint opens the HYPE or USDC order.
          <button key={s} className={side === s ? "on" : undefined} onClick={() => (onDesk && s === "Mint" && side !== "Mint" ? onDesk() : pick(s))}>
            {s === "Buy" ? "Mint" : s === "Sell" ? "Redeem" : s}
          </button>
        ))}
      </div>
      <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", margin: "28px 0 10px" }}>
        <span>{side === "Buy" ? `You pay, in ${dollar}` : "Shares"}</span>
        {side === "Buy" && cashNum !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Math.floor(cashNum * 100) / 100))}>
            BALANCE {usd(cashNum)}
          </button>
        )}
        {side !== "Buy" && heldShares !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => side !== "Mint" && setAmt(String(heldShares))}>
            YOU HOLD {fmtShares(heldShares)}
          </button>
        )}
      </div>
      <div style={{ position: "relative" }}>
        <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", paddingRight: 84, fontSize: 22 }} aria-label={side === "Buy" ? "Amount" : "Shares"} />
        <span className="mono dim" style={{ position: "absolute", right: 18, top: 19, fontSize: 13 }}>
          {unit}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {quick.map((q) => (
          <button key={q} className="mono" onClick={() => setAmt(String(q))} style={{ flex: 1, height: 32, border: "1px solid var(--line-2)", borderRadius: 2, background: "var(--bg-2)", fontSize: 12, color: "var(--text-2)" }}>
            {side === "Buy" ? `$${q}` : q}
          </button>
        ))}
      </div>

      {usdSide ? (
        <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
          {row(side === "Buy" ? "You get" : "You receive", !n ? "—" : side === "Buy" ? `${exact !== null ? "" : "≈ "}${fmtShares(exact ?? estimate)} ${b.symbol}` : `${exact !== null ? "" : "≈ "}${usd(exact ?? estimate)}`, true)}
          {row("Fees", side === "Buy" ? `${((ROUTER_FEE.basket + (live?.creatorFeeBps ?? 0) / 10_000) * 100).toFixed(2)}%${live?.creatorFeeBps ? " incl. creator" : ""}` : `${(ROUTER_FEE.basket * 100).toFixed(2)}%`)}
          {row("Route", withOutcome ? `${dollar} pools, outcomes on Hyperliquid` : `${b.parts.length} ${dollar} pools`)}
          {withOutcome && row("Fills in", "About a minute")}
          {row("Max slippage", `${SLIPPAGE * 100}%`)}
          {n > 0 && exact === null && !PREVIEW && !withOutcome && (
            <div className="dim" style={{ fontSize: 12 }}>
              ≈ is an estimate. The exact amount shows once your wallet allows the router.
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            {side === "Mint" ? "You pay, from your wallet" : "You receive"}
          </div>
          {legs.map((l) => row(l.symbol, n ? l.qty.toFixed(6) : "—"))}
          <hr className="divider" style={{ margin: "4px 0" }} />
          {row("Worth about", usd(value))}
          {row("Fee", "None")}
        </div>
      )}

      <button className="btn btn-white" style={{ width: "100%" }} disabled={PREVIEW || !n || busy} onClick={go}>
        {label}
      </button>
      {steps.length > 0 && <Steps steps={steps} />}
      {err && <div className="modal-err">{err}</div>}
      {note && (
        <p className="dim" role="status" style={{ fontSize: 13, marginTop: 12 }}>
          {note}
        </p>
      )}
      {orders.length > 0 && (
        <div style={{ display: "grid", gap: 8, fontSize: 13, marginTop: 14 }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            Filling
          </div>
          {orders.map((o) => (
            <div key={String(o.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span>{o.kind === "sell" ? "Sale" : "Mint"}, waiting for the outcome batch</span>
              <button className="btn-text" style={{ fontSize: 12, height: "auto" }} disabled={busy} onClick={() => takeBack(o.id)}>
                Take it back
              </button>
            </div>
          ))}
        </div>
      )}
      {waiting.length > 0 && (
        <div style={{ display: "grid", gap: 8, fontSize: 13, marginTop: 14 }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            Your mints waiting for an <span className="nocase">iToken</span>
          </div>
          {waiting.map((q) => (
            <div key={String(q.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span className="num">
                {usd(Number(formatUnits(q.usdIn, dollarDec)))} {dollar}
              </span>
              {now >= q.reclaimAt ? (
                <button className="btn-text" style={{ fontSize: 12, height: "auto" }} disabled={busy} onClick={() => reclaim(q.id)}>
                  Take it back
                </button>
              ) : (
                <span className="dim" style={{ fontSize: 12 }}>
                  Can be taken back at {new Date(q.reclaimAt * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="dim" style={{ fontSize: 12, margin: "16px 0 0", lineHeight: 1.5 }}>
        {kind ? (
          <>
            {onDesk && side === "Mint" ? "Minting with the stocks themselves, from your wallet." : "In kind: you pay and receive the stocks themselves."}{" "}
            {zappable && (
              <button className="btn-text" style={{ fontSize: 12, height: "auto" }} onClick={() => (setKind(false), pick("Buy"))}>
                Use {dollar} instead
              </button>
            )}
            {dollars && missing.length > 0 && <> {missing.join(", ")} has no {dollar} pool yet, so this basket is in kind only.</>}
            {onDesk ? (
              <button className="btn-text" style={{ fontSize: 12, height: "auto" }} onClick={onDesk}>
                Mint with HYPE or USDC instead
              </button>
            ) : (
              !dollars && <> Minting with {dollar} isn't on {CURRENT.name} yet.</>
            )}
          </>
        ) : (
          <>
            {withOutcome
              ? `Your ${dollar} buys the outcome tokens on Hyperliquid first, then each stock in its own pool, and the basket is minted with them. `
              : `Your ${dollar} is swapped into each stock in its own pool, then the basket is minted with exactly those stocks. `}
            <button className="btn-text" style={{ fontSize: 12, height: "auto" }} onClick={() => (setKind(true), pick("Mint"))}>
              Pay with the stocks instead
            </button>
          </>
        )}
      </p>
      {b.address && (
        <>
          <hr className="divider" style={{ margin: "20px 0 16px" }} />
          <button
            className="mono"
            style={{ display: "flex", justifyContent: "space-between", width: "100%", fontSize: 13 }}
            onClick={() => {
              navigator.clipboard?.writeText(b.address as Address);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            <span className="dim">TOKEN</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {b.address.slice(0, 8)}…{b.address.slice(-6)} {copied ? <Check size={13} /> : <Copy size={13} />}
            </span>
          </button>
        </>
      )}
    </div>
  );
}
