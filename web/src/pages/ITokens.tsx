import { useCallback, useEffect, useState } from "react";
import { formatUnits, parseUnits } from "viem";
import { usd, shares as fmtShares } from "../data";
import { Steps } from "../components/Steps";
import type { Step } from "../onchain";
import { HYPER, HYPER_GAS, buyIToken, hyperUsdcBalance, readITokens, reclaimMint, sellIToken, waitingMints, type IToken, type ITokenStatus, type WaitingMint } from "../itokens";
import { friendly, openWallet, switchToChain, useWallet } from "../wallet";

const SLIPPAGE = 0.01;
const SETTLING_NOTE = "Settling, a few seconds. Money is moving between HyperEVM and Hyperliquid, so your buy waits and fills at the price once it lands.";

const STATUS: Record<ITokenStatus, { label: string; tone: string }> = {
  open: { label: "Open", tone: "var(--up)" },
  settling: { label: "Settling, a few seconds", tone: "var(--text-2)" },
  "buys-paused": { label: "Buys paused, sales open", tone: "var(--down)" },
  seeding: { label: "Still seeding", tone: "var(--text-3)" },
  closed: { label: "Closed", tone: "var(--text-3)" },
};

/** Buy and sell a single i token. Each one goes up when its stock goes down (−1×, reset daily). */
export function ITokens() {
  const w = useWallet();
  const me = w.address;
  const [list, setList] = useState<IToken[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const l = await readITokens(me);
      setList(l);
      setPick((p) => p ?? l.find((t) => t.status !== "seeding" && t.status !== "closed")?.symbol ?? null);
    } catch (e) {
      setErr(friendly(e));
    }
  }, [me]);

  useEffect(() => {
    load();
    const t = setInterval(load, 15_000); // status and price move as money settles
    return () => clearInterval(t);
  }, [load]);

  const chosen = list?.find((t) => t.symbol === pick) ?? null;

  return (
    <div className="wrap" style={{ paddingTop: 40 }}>
      <h1 className="display" style={{ fontSize: 56 }}>
        <span className="serif">i tokens</span>
      </h1>
      <p className="lead">Each i token goes up when its stock goes down, one for one, reset every day at the US close. Buy one on its own here, or hold it inside a basket.</p>
      {err && <p className="muted" style={{ color: "var(--down)" }}>{err}</p>}

      {!HYPER ? (
        <p className="muted" style={{ marginTop: 24 }}>
          i tokens aren't live on HyperEVM yet. Until they are, you can help seed them on the <a href="#/seeding">Seeding</a> page.
        </p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 380px", gap: 32, marginTop: 32, alignItems: "start" }}>
          <div className="plate" style={{ padding: 0 }}>
            {list === null ? (
              <p className="muted" style={{ padding: 24 }}>Loading…</p>
            ) : (
              list.map((t) => (
                <button
                  key={t.symbol}
                  onClick={() => setPick(t.symbol)}
                  aria-pressed={pick === t.symbol}
                  style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 16, alignItems: "center", width: "100%", padding: "16px 24px", borderBottom: "1px solid var(--line)", background: pick === t.symbol ? "var(--bg-2)" : undefined, textAlign: "left" }}
                >
                  <span>
                    <span className="mono" style={{ fontWeight: 600 }}>{t.symbol}</span>
                    <span className="dim" style={{ marginLeft: 8 }}>−1× {t.stock}</span>
                  </span>
                  <span className="mono">{t.navUsd !== null ? usd(t.navUsd) : "—"}</span>
                  <span style={{ fontSize: 12, color: STATUS[t.status].tone }}>{STATUS[t.status].label}</span>
                </button>
              ))
            )}
          </div>
          {chosen && <ITokenPanel key={chosen.symbol} t={chosen} me={me} onDone={load} />}
        </div>
      )}
    </div>
  );
}

function ITokenPanel({ t, me, onDone }: { t: IToken; me: `0x${string}` | null; onDone: () => void }) {
  const w = useWallet();
  const [side, setSide] = useState<"Buy" | "Sell">("Buy");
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
  }, [me, steps.length]);

  // the wallet's buys of this token still waiting in its buy queue, read from the chain
  useEffect(() => {
    setWaiting([]);
    if (!me) return;
    let stop = false;
    const load = () => waitingMints(t, me).then((x) => !stop && setWaiting(x), () => {});
    load();
    const timer = setInterval(() => (load(), setNow(Math.floor(Date.now() / 1000))), 15_000);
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
  const estimate = t.navUsd ? (side === "Buy" ? (n * (1 - 0.0005)) / t.navUsd : n * t.navUsd * (1 - 0.0015)) : null;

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
      if (side === "Buy") {
        const a = parseUnits(amt, 6);
        if (cash !== null && a > cash) throw new Error(`You have ${usd(cashNum!)} USDC on HyperEVM.`);
        const r = await buyIToken(t, a, me, SLIPPAGE, setSteps);
        setNote(
          r.settling
            ? `${SETTLING_NOTE} If it hasn't filled after an hour, you can take your USDC back below.`
            : r.shares > 0n
              ? `Bought ${fmtShares(Number(formatUnits(r.shares, 18)))} ${t.symbol}.`
              : `Your buy of ${t.symbol} went through.`,
        );
      } else {
        const sh = parseUnits(amt, 18);
        if (t.held !== null && sh > t.held) throw new Error(`You hold ${fmtShares(heldNum!)} ${t.symbol}.`);
        const r = await sellIToken(t, sh, me, SLIPPAGE, setSteps);
        const paid = Number(formatUnits(r.paidUsd, 6));
        const waiting = Number(formatUnits(r.queuedShares, 18));
        setNote(
          waiting > 0
            ? `${paid > 0 ? `${usd(paid)} paid now. ` : ""}${fmtShares(waiting)} ${t.symbol} wait in the sale queue and are paid at the price then, usually within minutes, as cash comes back from Hyperliquid.`
            : `Sold for ${usd(paid)}.`,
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
              ? `Buy ${t.symbol}`
              : "Buys are paused"
            : `Sell ${t.symbol}`;
  const disabled = busy || (!!me && onHyper && (!n || (side === "Buy" ? !canBuy : !canSell)));

  return (
    <div className="plate plate-lit" style={{ padding: 24, position: "sticky", top: 80 }}>
      <div className="tabs" style={{ gap: 32 }}>
        {(["Buy", "Sell"] as const).map((s) => (
          <button key={s} className={side === s ? "on" : undefined} onClick={() => (setSide(s), setAmt(""), setNote(null), setErr(null))}>
            {s}
          </button>
        ))}
      </div>
      <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", margin: "28px 0 10px" }}>
        <span>{side === "Buy" ? "You pay, in USDC" : "Shares"}</span>
        {side === "Buy" && cashNum !== null && (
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
      <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", fontSize: 22 }} aria-label={side === "Buy" ? "Amount in USDC" : "Shares"} />

      <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
        <Row k={side === "Buy" ? "You get about" : "You receive about"} v={!n || estimate === null ? "—" : side === "Buy" ? `${fmtShares(estimate)} ${t.symbol}` : usd(estimate)} />
        <Row k="Price" v={t.navUsd !== null ? `${usd(t.navUsd)} a share` : "Settling"} />
        <Row k="Fees" v={side === "Buy" ? "0.05%, kept in the token" : "0.15%, plus up to 1% when cash is short"} />
        {side === "Sell" && freshNum !== null && (
          <div className="dim" style={{ fontSize: 12 }}>
            {fmtShares(freshNum)} of your {t.symbol} are recent (bought in the last 15 minutes, or until 15 minutes after the last recent shares you received). Selling them now costs 0.25% more, and they can't wait in the sale queue.
          </div>
        )}
        <Row k="Max slippage" v={`${SLIPPAGE * 100}%`} />
        {t.status === "settling" && side === "Buy" && <div className="dim" style={{ fontSize: 12 }}>{SETTLING_NOTE}</div>}
        {t.status === "buys-paused" && <div className="dim" style={{ fontSize: 12 }}>Buying {t.symbol} is paused right now. You can still sell.</div>}
        {side === "Sell" && <div className="dim" style={{ fontSize: 12 }}>A sale bigger than the cash on hand pays what it can now and queues the rest, paid within minutes.</div>}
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
            Your {t.symbol} buys waiting to fill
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
