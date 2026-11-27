import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { parseUnits, type Address } from "viem";
import { PREVIEW, STOCKS, shares as fmtShares, stockByToken, usd, type Basket } from "../data";
import { CURRENT } from "../chains";
import { LIVE, reloadBaskets } from "../baskets";
import { client, mintShares, redeemShares, vaultAbi, type Step } from "../onchain";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { Steps } from "./Steps";

/** Mint or redeem a basket, in kind: minting pays in the stocks at the basket's current proportions,
 *  redeeming hands the stocks back. No fee either way. Buying with dollars needs the zap (not built). */
export function TradePanel({ b }: { b: Basket }) {
  const [side, setSide] = useState<"Mint" | "Redeem">("Mint");
  const [amt, setAmt] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState<bigint | null>(null);
  const [copied, setCopied] = useState(false);
  const w = useWallet();
  const live = b.address ? LIVE.get(b.address.toLowerCase()) : undefined;
  const n = parseFloat(amt) || 0;

  // the visitor's shares of this basket
  useEffect(() => {
    setHeld(null);
    if (!live || !w.address || !onRightChain(w)) return;
    client.readContract({ address: live.address, abi: vaultAbi, functionName: "balanceOf", args: [w.address] }).then(setHeld, () => setHeld(null));
  }, [live, w.address, w.chainId, steps.length]);

  // what n shares are made of: the basket's holdings per share, by stock
  const legs = b.parts.map((p, i) => {
    const s = STOCKS[p.t];
    const per = live && b.supply ? Number(live.holdings[i]) / 10 ** (s?.decimals ?? 18) / b.supply : (b.price * p.w) / 100 / (s?.price ?? 1);
    return { t: p.t, symbol: s?.symbol ?? p.t, qty: per * n, usd: per * n * (s?.price ?? 0) };
  });
  const value = legs.reduce((s, l) => s + l.usd, 0);
  const heldShares = held === null ? null : Number(held) / 1e18;

  async function go() {
    setErr(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    if (!live) return;
    setBusy(true);
    try {
      const sh = parseUnits(amt, 18);
      if (side === "Mint") await mintShares(live, live.tokens.map((t) => stockByToken(t)?.symbol ?? t.slice(0, 6)), sh, w.address, setSteps);
      else {
        if (held !== null && sh > held) throw new Error(`You hold ${fmtShares(heldShares!)} ${b.symbol}.`);
        await redeemShares(live, sh, w.address, setSteps);
      }
      setAmt("");
      await reloadBaskets();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const label = PREVIEW
    ? `Opens when ${CURRENT.short} goes live`
    : !n
      ? "Enter shares"
      : !w.address
        ? "Connect wallet"
        : !onRightChain(w)
          ? `Switch to ${CURRENT.short}`
          : busy
            ? "Check your wallet…"
            : `${side} ${fmtShares(n)} ${b.symbol}`;

  return (
    <div className="plate plate-lit" style={{ padding: 24, alignSelf: "start", position: "sticky", top: 80 }}>
      <div className="tabs" style={{ gap: 32 }}>
        {(["Mint", "Redeem"] as const).map((s) => (
          <button
            key={s}
            className={side === s ? "on" : undefined}
            onClick={() => {
              setSide(s);
              setSteps([]);
              setErr(null);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", margin: "28px 0 10px" }}>
        <span>Shares</span>
        {heldShares !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => side === "Redeem" && setAmt(String(heldShares))}>
            YOU HOLD {fmtShares(heldShares)}
          </button>
        )}
      </div>
      <div style={{ position: "relative" }}>
        <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", paddingRight: 84, fontSize: 22 }} aria-label="Shares" />
        <span className="mono dim" style={{ position: "absolute", right: 18, top: 19, fontSize: 13 }}>
          {b.symbol}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {[1, 5, 10].map((q) => (
          <button key={q} className="mono" onClick={() => setAmt(String(q))} style={{ flex: 1, height: 32, border: "1px solid var(--line-2)", borderRadius: 2, background: "var(--bg-2)", fontSize: 12, color: "var(--text-2)" }}>
            {q}
          </button>
        ))}
      </div>
      <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
        <div className="eyebrow" style={{ fontSize: 10 }}>
          {side === "Mint" ? "You pay, from your wallet" : "You receive"}
        </div>
        {legs.map((l) => (
          <div key={l.t} style={{ display: "flex", justifyContent: "space-between" }}>
            <span className="muted">{l.symbol}</span>
            <span className="num">{n ? l.qty.toFixed(6) : "—"}</span>
          </div>
        ))}
        <hr className="divider" style={{ margin: "4px 0" }} />
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <span className="muted">Worth about</span>
          <span className="num">{usd(value)}</span>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between" }}>
          <span className="muted">Fee</span>
          <span className="num">None</span>
        </div>
      </div>
      <button className="btn btn-white" style={{ width: "100%" }} disabled={PREVIEW || !n || busy} onClick={go}>
        {label}
      </button>
      {steps.length > 0 && <Steps steps={steps} />}
      {err && <div className="modal-err">{err}</div>}
      <p className="dim" style={{ fontSize: 12, margin: "16px 0 0", lineHeight: 1.5 }}>
        In kind: you pay and receive the stocks themselves. Buying with {CURRENT.dollar} comes with the zap.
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
