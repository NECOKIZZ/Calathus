import { useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { usd, shares as fmtShares } from "../data";
import { Steps } from "../components/Steps";
import type { Step } from "../onchain";
import { HYPER, HYPER_GAS, HYPE_BUYS, buyIToken, buyITokenWithHype, hyperHypeBalance, hyperUsdcBalance, reclaimMint, sellIToken, waitingMints, type IToken, type WaitingMint } from "../itokens";
import { PAYS, hypeUsd, type Pay } from "../desk";
import { friendly, openWallet, switchToChain, useWallet } from "../wallet";
import { poll } from "../rpc";

const SLIPPAGE = 0.01;
const SETTLING_NOTE = "Settling, a few seconds. Money is moving between HyperEVM and Hyperliquid, so your mint waits and fills at the price once it lands.";

/** Buy and sell one iToken: shown on the iToken side of its stock's page (#/stock/iNVDA). */
export function ITokenPanel({ t, me, onDone }: { t: IToken; me: `0x${string}` | null; onDone: () => void }) {
  const w = useWallet();
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
  // HYPE first where the HypeMinter is deployed; USDC is the other way to pay
  const [pay, setPay] = useState<Pay>(HYPE_BUYS ? "HYPE" : "USDC");
  const [hype, setHype] = useState<number | null>(null);
  const [hypeBal, setHypeBal] = useState<bigint | null>(null);
  const [amt, setAmt] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cash, setCash] = useState<bigint | null>(null);
  const [waiting, setWaiting] = useState<WaitingMint[]>([]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const n = parseFloat(amt) || 0;
  const onHyper = !!HYPER && w.chainId === HYPER.id;
  const heldNum = t.held !== null ? Number(formatUnits(t.held, 18)) : null;
  const freshNum = t.fresh !== null && t.fresh > 0n ? Number(formatUnits(t.fresh, 18)) : null;
  const cashNum = cash !== null ? Number(formatUnits(cash, 6)) : null;

  useEffect(() => {
    if (me) hyperUsdcBalance(me).then(setCash, () => setCash(null));
    if (me && HYPE_BUYS) hyperHypeBalance(me).then(setHypeBal, () => setHypeBal(null));
  }, [me, steps.length]);
  useEffect(() => {
    if (HYPE_BUYS) hypeUsd().then(setHype, () => undefined);
  }, []);
  const inHype = side === "Buy" && pay === "HYPE";
  const hypeNum = hypeBal !== null ? Number(formatUnits(hypeBal, 18)) : null;

  // the wallet's buys of this token still waiting in its buy queue, read from the chain
  useEffect(() => {
    setWaiting([]);
    if (!me) return;
    let stop = false;
    const load = () => waitingMints(t, me).then((x) => !stop && setWaiting(x), () => {});
    load();
    const timer = poll(() => (load(), setNow(Math.floor(Date.now() / 1000))), 30_000);
    return () => ((stop = true), clearInterval(timer));
  }, [t.token, me, steps.length]);

  async function reclaim(id: bigint) {
    if (!me) return;
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      await reclaimMint(t, id, me, setSteps);
      setNote("Your USDC is back in your wallet.");
      onDone();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const canBuy = t.status === "open" || t.status === "settling";
  const canSell = t.status !== "seeding";
  const paidUsd = inHype ? (hype ? n * hype * (1 - 0.003) : 0) : n; // a HYPE buy goes through a ~0.3% pool first
  const estimate = t.navUsd ? (side === "Buy" ? (paidUsd * (1 - 0.0005)) / t.navUsd : n * t.navUsd * (1 - 0.0015)) : null;

  async function go() {
    setErr(null);
    setNote(null);
    if (!me) return openWallet();
    if (!HYPER) return;
    if (!onHyper) {
      return switchToChain({ id: HYPER.id, name: HYPER.name, rpc: HYPER.rpc, gas: HYPER_GAS, explorer: HYPER.explorer }).catch((e) => setErr(friendly(e)));
    }
    setBusy(true);
    try {
      if (inHype) {
        const a = parseUnits(amt, 18);
        if (hypeBal !== null && a > hypeBal) throw new Error(`You have ${hypeNum!.toFixed(3)} HYPE on HyperEVM.`);
        if (t.status === "settling") throw new Error(`${t.symbol} is settling a transfer for a few seconds. Try again in a moment, or pay in USDC to wait in its queue.`);
        const r = await buyITokenWithHype(t, a, me, SLIPPAGE, setSteps);
        setNote(r.shares > 0n ? `Minted ${fmtShares(Number(formatUnits(r.shares, 18)))} ${t.symbol} with HYPE.` : `Your mint of ${t.symbol} went through.`);
      } else if (side === "Buy") {
        const a = parseUnits(amt, 6);
        if (cash !== null && a > cash) throw new Error(`You have ${usd(cashNum!)} USDC on HyperEVM.`);
        const r = await buyIToken(t, a, me, SLIPPAGE, setSteps);
        setNote(
          r.settling
            ? `${SETTLING_NOTE} If it hasn't filled after an hour, you can take your USDC back below.`
            : r.shares > 0n
              ? `Minted ${fmtShares(Number(formatUnits(r.shares, 18)))} ${t.symbol}.`
              : `Your mint of ${t.symbol} went through.`,
        );
      } else {
        const sh = parseUnits(amt, 18);
        if (t.held !== null && sh > t.held) throw new Error(`You hold ${fmtShares(heldNum!)} ${t.symbol}.`);
        const r = await sellIToken(t, sh, me, SLIPPAGE, setSteps);
        const paid = Number(formatUnits(r.paidUsd, 6));
        const waiting = Number(formatUnits(r.queuedShares, 18));
        setNote(
          waiting > 0
            ? `${paid > 0 ? `${usd(paid)} paid now. ` : ""}${fmtShares(waiting)} ${t.symbol} wait in the redeem queue and are paid at the price then, usually within minutes, as cash comes back from Hyperliquid.`
            : `Redeemed for ${usd(paid)}.`,
        );
      }
      setAmt("");
      onDone();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const label = !me
    ? "Connect wallet"
    : !onHyper
      ? `Switch to ${HYPER?.name ?? "HyperEVM"}`
      : busy
        ? "Confirm in your wallet…"
        : !n
          ? "Enter an amount"
          : side === "Buy"
            ? canBuy
              ? `Mint ${t.symbol}`
              : "Minting is paused"
            : `Redeem ${t.symbol}`;
  const disabled = busy || (!!me && onHyper && (!n || (side === "Buy" ? !canBuy : !canSell)));

  return (
    <div className="plate plate-lit" style={{ padding: 24 }}>
      <div className="tabs" style={{ gap: 32 }}>
        {(["Buy", "Sell"] as const).map((s) => (
          <button key={s} className={side === s ? "on" : undefined} onClick={() => (setSide(s), setAmt(""), setNote(null), setErr(null))}>
            {s === "Buy" ? "Mint" : "Redeem"}
          </button>
        ))}
      </div>
      <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", margin: "28px 0 10px" }}>
        <span>{side === "Buy" ? (HYPE_BUYS ? "You pay" : "You pay, in USDC") : "Shares"}</span>
        {inHype && hypeNum !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Math.floor(hypeNum * 0.98 * 1000) / 1000))}>
            BALANCE {hypeNum.toFixed(3)} HYPE
          </button>
        )}
        {side === "Buy" && !inHype && cashNum !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Math.floor(cashNum * 100) / 100))}>
            BALANCE {usd(cashNum)}
          </button>
        )}
        {side === "Sell" && heldNum !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(formatUnits(t.held!, 18))}>
            YOU HOLD {fmtShares(heldNum)}
          </button>
        )}
      </div>
      {side === "Buy" && HYPE_BUYS && (
        <div className="pay-pick" role="radiogroup" aria-label="Pay with" style={{ marginBottom: 10 }}>
          {PAYS.map((p) => (
            <button key={p} role="radio" aria-checked={pay === p} className={pay === p ? "on" : undefined} onClick={() => (setPay(p), setAmt(""))}>
              {p}
            </button>
          ))}
        </div>
      )}
      <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", fontSize: 22 }} aria-label={side === "Buy" ? `Amount in ${inHype ? "HYPE" : "USDC"}` : "Shares"} />

      <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
        <Row k={side === "Buy" ? "You get about" : "You receive about"} v={!n || estimate === null ? "—" : side === "Buy" ? `${fmtShares(estimate)} ${t.symbol}` : usd(estimate)} />
        <Row k="Price" v={t.navUsd !== null ? `${usd(t.navUsd)} a share` : "Settling"} />
        {inHype && <Row k="Worth" v={!n ? (hype ? `1 HYPE ≈ ${usd(hype)}` : "—") : hype ? `≈ ${usd(n * hype)}` : "—"} />}
        <Row k="Fees" v={side === "Buy" ? (inHype ? "0.05% in the token, plus the HYPE to USDC pool" : "0.05%, kept in the token") : "0.15%, plus up to 1% when cash is short"} />
        {side === "Sell" && freshNum !== null && (
          <div className="dim" style={{ fontSize: 12 }}>
            {fmtShares(freshNum)} of your {t.symbol} are recent (minted in the last 15 minutes, or until 15 minutes after the last recent shares you received). Redeeming them now costs 0.25% more, and they can't wait in the redeem queue.
          </div>
        )}
        <Row k="Max slippage" v={`${SLIPPAGE * 100}%`} />
        {t.status === "settling" && side === "Buy" && <div className="dim" style={{ fontSize: 12 }}>{SETTLING_NOTE}</div>}
        {t.status === "buys-paused" && <div className="dim" style={{ fontSize: 12 }}>Minting {t.symbol} is paused right now. You can still redeem.</div>}
        {side === "Sell" && <div className="dim" style={{ fontSize: 12 }}>Redeeming more than the cash on hand pays what it can now and queues the rest, paid within minutes.</div>}
      </div>

      <button className="btn btn-white" style={{ width: "100%" }} disabled={disabled} onClick={go}>
        {label}
      </button>
      {steps.length > 0 && <Steps steps={steps} explorer={HYPER?.explorer ?? ""} />}
      {err && <div className="modal-err">{err}</div>}
      {note && (
        <p className="dim" role="status" style={{ fontSize: 13, marginTop: 12 }}>
          {note}
        </p>
      )}
      {waiting.length > 0 && (
        <div style={{ display: "grid", gap: 8, fontSize: 13, marginTop: 14 }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            Your <span className="nocase">{t.symbol}</span> mints waiting to fill
          </div>
          {waiting.map((q) => (
            <div key={String(q.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span className="mono">{usd(Number(formatUnits(q.usd, 6)))} USDC</span>
              {now >= q.reclaimAt ? (
                <button className="btn-text" style={{ fontSize: 12, height: "auto" }} disabled={busy || !onHyper} onClick={() => reclaim(q.id)}>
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
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between" }}>
      <span className="dim">{k}</span>
      <span className="mono">{v}</span>
    </div>
  );
}
