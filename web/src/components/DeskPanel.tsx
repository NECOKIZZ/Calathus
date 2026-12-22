import { useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { PREVIEW, shares as fmtShares, usd, type Basket } from "../data";
import { CURRENT } from "../chains";
import { LIVE, reloadBaskets } from "../baskets";
import { BASKET_FEE, DESK, PAYS, cancelOrder, deskBuy, hypeUsd, myOrders, payBalance, payUsd, type DeskOrder, type Pay } from "../desk";
import type { Step } from "../onchain";
import { friendly, onRightChain, openWallet, switchNetwork, useWallet } from "../wallet";
import { Steps } from "./Steps";
import type { Side } from "./TradePanel";
import { poll } from "../rpc";

const DISCOUNT = 0.005; // the most a fill may undercut the price adapter
const MIN_SHARES_SLACK = 0.02; // the order fills only at no fewer than 98% of the estimate

/** Buy a basket on Elysium with HYPE (default) or USDC: an order on the fill desk, filled in kind by a
 *  keeper within moments, at the price adapter's prices. Cancel any time before it fills. */
export function DeskPanel({ b, onInKind }: { b: Basket; onInKind: (s: Side) => void }) {
  const live = b.address ? LIVE.get(b.address.toLowerCase()) : undefined;
  const [pay, setPay] = useState<Pay>("HYPE");
  const [amt, setAmt] = useState("");
  const [hype, setHype] = useState<number | null>(null);
  const [bal, setBal] = useState<bigint | null>(null);
  const [orders, setOrders] = useState<DeskOrder[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const w = useWallet();
  const n = parseFloat(amt) || 0;
  const dec = pay === "HYPE" ? 18 : 6;

  useEffect(() => {
    hypeUsd().then(setHype, () => setHype(null));
  }, []);
  useEffect(() => {
    setBal(null);
    if (!w.address || !onRightChain(w)) return;
    payBalance(pay, w.address).then(setBal, () => setBal(null));
  }, [pay, w.address, w.chainId, steps.length]);
  useEffect(() => {
    setOrders([]);
    if (!w.address || !onRightChain(w) || !DESK || !live) return;
    let stop = false;
    const load = () => myOrders(w.address!).then((o) => !stop && setOrders(o.filter((x) => x.basket.toLowerCase() === live.address.toLowerCase())), () => {});
    load();
    const t = poll(load, 15_000);
    return () => ((stop = true), clearInterval(t));
  }, [w.address, w.chainId, live, steps.length]);

  const fee = BASKET_FEE + (live?.creatorFeeBps ?? 0) / 10_000;
  const worth = payUsd(pay, n, hype);
  const estimate = b.price ? (worth * (1 - fee) * (1 - DISCOUNT)) / b.price : 0;
  const balNum = bal === null ? null : Number(formatUnits(bal, dec));
  const open = orders.filter((o) => o.status === "open");

  async function go() {
    setErr(null);
    setNote(null);
    if (!w.address) return openWallet();
    if (!onRightChain(w)) return switchNetwork().catch((e) => setErr(friendly(e)));
    if (!live) return;
    setBusy(true);
    try {
      if (bal !== null && parseUnits(amt, dec) > bal) throw new Error(`You have ${balNum!.toFixed(pay === "HYPE" ? 4 : 2)} ${pay}.`);
      const minShares = parseUnits(String(Math.max(0, estimate * (1 - MIN_SHARES_SLACK)).toFixed(6)), 18);
      await deskBuy({ basket: live.address, pay, amount: amt, minShares, owner: w.address }, setSteps);
      setAmt("");
      setNote(`Your order is in. The stocks usually arrive within a minute and the ${b.symbol} lands in your wallet. Until then you can cancel it below and get your ${pay} back.`);
      await reloadBaskets();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: bigint) {
    if (!w.address) return;
    setErr(null);
    setBusy(true);
    try {
      await cancelOrder(id, w.address, setSteps);
      setNote("Cancelled. What you paid is back in your wallet.");
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const label = PREVIEW || !DESK
    ? `Opens when ${CURRENT.short} goes live`
    : !n
      ? `Enter ${pay}`
      : !w.address
        ? "Connect wallet"
        : !onRightChain(w)
          ? `Switch to ${CURRENT.short}`
          : busy
            ? "Check your wallet…"
            : `Mint with ${n} ${pay}`;
  const quick = pay === "HYPE" ? [1, 5, 20] : [25, 100, 500];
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
        <button className="on">Mint</button>
        <button onClick={() => onInKind("Redeem")}>Redeem</button>
      </div>
      <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "28px 0 10px" }}>
        <span>You pay</span>
        {balNum !== null && (
          <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Math.floor(balNum * (pay === "HYPE" ? 0.98 : 1) * 100) / 100))}>
            BALANCE {balNum.toFixed(pay === "HYPE" ? 3 : 2)} {pay}
          </button>
        )}
      </div>
      <div className="pay-pick" role="radiogroup" aria-label="Pay with">
        {PAYS.map((p) => (
          <button key={p} role="radio" aria-checked={pay === p} className={pay === p ? "on" : undefined} onClick={() => (setPay(p), setAmt(""))}>
            {p}
          </button>
        ))}
      </div>
      <div style={{ position: "relative", marginTop: 10 }}>
        <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", paddingRight: 84, fontSize: 22 }} aria-label={`Amount in ${pay}`} />
        <span className="mono dim" style={{ position: "absolute", right: 18, top: 19, fontSize: 13 }}>
          {pay}
        </span>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        {quick.map((q) => (
          <button key={q} className="mono" onClick={() => setAmt(String(q))} style={{ flex: 1, height: 32, border: "1px solid var(--line-2)", borderRadius: 2, background: "var(--bg-2)", fontSize: 12, color: "var(--text-2)" }}>
            {pay === "HYPE" ? `${q} HYPE` : `$${q}`}
          </button>
        ))}
      </div>

      <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
        {row("You get", !n ? "—" : `≈ ${fmtShares(estimate)} ${b.symbol}`, true)}
        {pay === "HYPE" && row("Worth", !n ? (hype ? `1 HYPE ≈ ${usd(hype)}` : "—") : hype ? `≈ ${usd(worth)}` : "—")}
        {row("Fees", `${(fee * 100).toFixed(2)}%${live?.creatorFeeBps ? " incl. creator" : ""}`)}
        {row("Filled at", "the price feed, within 0.5%")}
      </div>

      <button className="btn btn-white" style={{ width: "100%" }} disabled={PREVIEW || !DESK || !n || busy} onClick={go}>
        {label}
      </button>
      {steps.length > 0 && <Steps steps={steps} />}
      {err && <div className="modal-err">{err}</div>}
      {note && (
        <p className="dim" role="status" style={{ fontSize: 13, marginTop: 12 }}>
          {note}
        </p>
      )}
      {open.length > 0 && (
        <div style={{ display: "grid", gap: 8, fontSize: 13, marginTop: 14 }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            Your orders waiting to fill
          </div>
          {open.map((o) => (
            <div key={String(o.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span className="num">
                {Number(formatUnits(o.amount, o.pay === "HYPE" ? 18 : 6)).toFixed(o.pay === "HYPE" ? 3 : 2)} {o.pay}
              </span>
              <button className="btn-text" style={{ fontSize: 12, height: "auto" }} disabled={busy} onClick={() => cancel(o.id)}>
                Cancel
              </button>
            </div>
          ))}
        </div>
      )}

      <p className="dim" style={{ fontSize: 12, margin: "16px 0 0", lineHeight: 1.5 }}>
        Stocks on {CURRENT.name} trade on Hyperliquid, so a mint is an order: your {pay} waits here, the stocks are delivered at the price feed, and the basket is minted to you.{" "}
        <button className="btn-text" style={{ fontSize: 12, height: "auto" }} onClick={() => onInKind("Mint")}>
          Pay with the stocks instead
        </button>
      </p>
    </div>
  );
}
