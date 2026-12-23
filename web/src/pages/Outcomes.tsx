// Outcome markets (HIP-4): each side of a Hyperliquid outcome as a token. The Outcomes tab on Markets
// shows each market as a card (Yes on the front, No on the back) or as a list; each side has a page
// laid out like an iToken's, with its risk card and Mint/Redeem.
import { useEffect, useState, type ReactNode } from "react";
import { formatUnits, parseUnits } from "viem";
import { usd, shares as fmtShares } from "../data";
import { OutcomeLogo, Shimmer, go } from "../components/shared";
import { OutcomeFlip } from "../components/Cert";
import { Steps } from "../components/Steps";
import type { Step } from "../onchain";
import { HYPER, HYPER_GAS, hyperUsdcBalance } from "../itokens";
import { HAS_OUTCOMES, HIP4, LIMITS, cancelRequest, chanceOf, readDayMove, marketsOf, myRequests, readBook, readOutcomes, redeemSettled, requestMint, requestRedeem, riskOf, type Book, type MyRequest, type OutcomeSide } from "../outcomes";
import { friendly, openWallet, switchToChain, useWallet } from "../wallet";
import { poll } from "../rpc";
import { CopyAddress } from "./Stocks";
const when = (t: number) =>
  new Date(t * 1000).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const cents = (x: number) => `${(x * 100).toFixed(1)}¢`;
const STATUS_WORDS: Record<OutcomeSide["status"], string> = {
  open: "Open",
  "buys-closed": "Redeem only",
  "sales-closed": "Waiting for settlement",
  settling: "Settling",
  settled: "Settled",
};

function useOutcomes(me: `0x${string}` | null, tick = 0) {
  const [list, setList] = useState<OutcomeSide[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () =>
      readOutcomes(me).then(
        (x) => !stop && (setList(x), setErr(null)),
        (e) => !stop && setErr(friendly(e)),
      );
    load();
    const t = poll(load, 20_000);
    return () => ((stop = true), clearInterval(t));
  }, [me, tick]);
  return { list, err };
}

/** Each side's book, read again every `ms`. undefined while the first read is out, null when it failed. */
export function useBooks(list: OutcomeSide[] | null, ms = 20_000) {
  const [books, setBooks] = useState<Record<string, Book | null>>({});
  const key = list?.map((o) => o.address).join() ?? "";
  useEffect(() => {
    if (!list?.length) return;
    let stop = false;
    const load = () =>
      Promise.all(list.map((o) => readBook(o).then((b) => [o.address, b] as const))).then((x) => !stop && setBooks(Object.fromEntries(x)));
    load();
    const t = poll(load, ms);
    return () => ((stop = true), clearInterval(t));
  }, [key]);
  return books;
}

/** Each side's 24h move in dollars a share, read once a minute. */
function useMoves(list: OutcomeSide[] | null) {
  const [moves, setMoves] = useState<Record<string, number | null>>({});
  const key = list?.map((o) => o.address).join() ?? "";
  useEffect(() => {
    if (!list?.length) return;
    let stop = false;
    const load = () => Promise.all(list.map((o) => readDayMove(o).then((m) => [o.symbol, m] as const))).then((x) => !stop && setMoves(Object.fromEntries(x)));
    load();
    const t = poll(load, 60_000);
    return () => ((stop = true), clearInterval(t));
  }, [key]);
  return moves;
}

/** Shown while no stock outcome market is open, so people still know the tab is there. */
function NoneOpen() {
  return (
    <div className="empty">
      <div>
        <p className="muted" style={{ margin: 0 }}>No stock outcome markets open right now.</p>
        <p className="dim" style={{ margin: "6px 0 0", fontSize: 13 }}>Yes or No on a stock's price. Pays $1 or $0.</p>
      </div>
    </div>
  );
}

/** The Outcomes tab on Markets: a card per market, or a row per side. */
export function OutcomesTab() {
  const w = useWallet();
  const { list, err } = useOutcomes(w.address ?? null);
  const books = useBooks(list);
  const moves = useMoves(list);
  const move = (o: { symbol: string }) => moves[o.symbol] ?? null;
  const [view, setView] = useState<"Cards" | "List">("Cards");
  const [allNo, setAllNo] = useState(false);

  if (!HIP4 || !HAS_OUTCOMES) return <NoneOpen />;
  if (err && !list)
    return (
      <div className="empty">
        <p className="muted" style={{ margin: 0 }}>Couldn't read the outcome markets: {err}</p>
      </div>
    );
  if (!list)
    return (
      <div aria-label="Loading outcome markets" style={{ display: "grid", gap: 14, padding: "8px 0" }}>
        {[0, 1, 2].map((i) => (
          <Shimmer key={i} w="100%" h={52} style={{ borderRadius: 10 }} />
        ))}
      </div>
    );
  // open markets only: a closed or settled side still has its own page, by link
  const open = list.filter((o) => o.status === "open");
  if (!open.length) return <NoneOpen />;
  const markets = marketsOf(open);
  const chance = (o: { symbol: string }) => {
    const x = list.find((y) => y.symbol === o.symbol);
    return x ? (books[x.address] === undefined ? undefined : chanceOf(books[x.address])) : null;
  };
  return (
    <div>
      <div className="mk-tools">
        <p className="dim" style={{ fontSize: 13, margin: 0, lineHeight: 1.5, maxWidth: 560 }}>
          Stock prediction markets from Hyperliquid. Pays $1 if it wins, $0 if not. Price = odds.
        </p>
        <div className="mk-tools-end">
          {view === "Cards" && (
            <button className="btn-chip" onClick={() => setAllNo((b) => !b)} aria-pressed={allNo}>
              {allNo ? "Show Yes" : "Turn all to No"}
            </button>
          )}
          <div className="filters" role="group" aria-label="View">
            {(["Cards", "List"] as const).map((x) => (
              <button key={x} className={view === x ? "on" : undefined} onClick={() => setView(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
      </div>
      {view === "Cards" ? (
        <div className="stock-grid">
          {markets.map((g) => (
            <OutcomeFlipped key={g[0].outcome} g={g} chance={chance} move={move} allNo={allNo} />
          ))}
        </div>
      ) : (
        <div style={{ marginTop: 8, display: "grid", gap: 2 }}>
          {open.map((o) => {
            const b = books[o.address];
            const r = riskOf(o, b ?? null);
            return (
              <div key={o.address} className="mover" onClick={() => go(`/outcome/${o.symbol}`)} style={{ gridTemplateColumns: "auto 1fr auto auto" }}>
                <OutcomeLogo asset={o.asset} side={o.side} sideName={o.sideName} size={30} />
                <span style={{ lineHeight: 1.3, minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 500, fontSize: 15 }}>
                    <span className="nocase">{o.symbol}</span> <span className="dim" style={{ fontWeight: 400 }}>· {o.sideName}</span>
                  </span>
                  <span className="dim" style={{ fontSize: 13 }}>
                    {o.question} · {STATUS_WORDS[o.status]}
                    {b !== undefined && r.thin && <span style={{ color: "var(--down)" }}> · Thin market</span>}
                  </span>
                </span>
                <span className="num" style={{ fontSize: 15, textAlign: "right" }}>
                  {b === undefined ? <Shimmer w={48} /> : chanceOf(b) != null ? cents(chanceOf(b)!) : "No book"}
                </span>
                <span className="dim mono" style={{ fontSize: 12, textAlign: "right", minWidth: 86 }}>
                  {o.payout !== null ? `Paid ${usd(o.payout)}` : b?.bid != null && b?.ask != null ? `${cents(b.bid)} / ${cents(b.ask)}` : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function OutcomeFlipped({ g, chance, move, allNo }: { g: OutcomeSide[]; chance: (o: { symbol: string }) => number | null | undefined; move: (o: { symbol: string }) => number | null; allNo: boolean }) {
  const [f, setF] = useState<boolean | null>(null);
  useEffect(() => setF(null), [allNo]);
  return <OutcomeFlip yes={g[0]} no={g[1] ?? null} chance={chance} move={move} size="md" flipped={f ?? allNo} onFlip={setF} />;
}

const RANGE = /^(long|short)$/i;

const countdown = (t: number) => {
  const s = t - Date.now() / 1000;
  if (s <= 0) return "Now";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `in ${d}d ${h}h` : h ? `in ${h}h ${m}m` : `in ${m}m`;
};

/** One side's page: #/outcome/SYMBOL. Laid out like an iToken's page; the switch turns to the other side. */
export function OutcomePage({ id }: { id: string }) {
  const w = useWallet();
  const me = w.address ?? null;
  const [tick, setTick] = useState(0);
  const { list, err } = useOutcomes(me, tick);
  const o = list?.find((x) => x.symbol.toLowerCase() === id.toLowerCase() || x.address.toLowerCase() === id.toLowerCase()) ?? null;
  const pair = o && list ? marketsOf(list).find((g) => g[0].outcome === o.outcome) ?? [o] : [];
  const books = useBooks(pair.length ? pair : null, 10_000);
  const moves = useMoves(pair.length ? pair : null);
  const move = (x: { symbol: string }) => moves[x.symbol] ?? null;
  const book = o ? books[o.address] : undefined;

  if (!list)
    return (
      <div className="wrap tok">
        <Shimmer w={320} h={40} />
        <div style={{ height: 24 }} />
        <Shimmer w="100%" h={220} style={{ borderRadius: 12 }} />
      </div>
    );
  if (!o)
    return (
      <div className="wrap tok">
        <p className="muted">{err ? `Couldn't read this market: ${err}` : "No outcome market by that name."}</p>
      </div>
    );
  const r = riskOf(o, book ?? null);
  const c = chanceOf(book);
  const yes = pair[0];
  const no = pair[1] ?? null;
  const flip = (toNo: boolean) => {
    const t = toNo ? no : yes;
    if (t && t.address !== o.address) go(`/outcome/${t.symbol}`);
  };
  const chance = (x: { symbol: string }) => {
    const s = pair.find((y) => y.symbol === x.symbol);
    return s ? (books[s.address] === undefined ? undefined : chanceOf(books[s.address])) : null;
  };
  const held = o.held !== null ? Number(formatUnits(o.held, 6)) : null;
  return (
    <div className="wrap tok">
      <div className="tok-crumb mono dim">
        <a href="#/markets/outcomes">MARKETS</a> <span>/</span> <a href="#/markets/outcomes">OUTCOMES</a> <span>/</span> <span className="muted nocase">{o.symbol}</span>
      </div>

      <div className="tok-grid">
        <div className="tok-main">
          <header className="tok-head">
            <span className={`tok-logo${o.side !== 0 ? " inv" : ""}`}>
              <OutcomeLogo asset={o.asset} side={o.side} sideName={o.sideName} size={48} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h1 className="display tok-title nocase">{o.symbol}</h1>
              <div className="tok-sub">
                {o.question} <span className="x-tag">{o.sideName.toUpperCase()}</span> · outcome token on {HYPER?.name ?? "HyperEVM"}
              </div>
            </div>
          </header>

          <div className="tok-meta">
            <CopyAddress a={o.address} />
            <span className={`status s-${o.status === "open" ? "open" : o.status === "settled" ? "closed" : "settling"}`}>{STATUS_WORDS[o.status]}</span>
            <span className="dim">Settles {when(o.settleTime)}</span>
            {no && (
              <div className="tok-switch" role="group" aria-label="Yes or No">
                {[yes, no].map((x) => (
                  <button key={x.address} className={x.address === o.address ? "on" : undefined} aria-pressed={x.address === o.address} onClick={() => flip(x.side !== 0)}>
                    <span className="nocase">{x.sideName}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="tok-card-sm">
            <OutcomeFlip yes={yes} no={no} chance={chance} move={move} size="md" flipped={o.side !== 0} onFlip={flip} open={false} />
          </div>

          <div className="tok-price out-chance">
            <span className="figure">{o.payout !== null ? usd(o.payout) : c != null ? cents(c) : book === undefined ? <Shimmer w={90} /> : "—"}</span>
            <span className="dim">{o.payout !== null ? "paid a share" : `${c != null ? Math.round(c * 100) : "—"}% odds of ${o.sideName}`}</span>
          </div>
          {c != null && o.payout === null && (
            <div className="out-bar" aria-hidden>
              <span style={{ width: `${Math.round(c * 100)}%` }} />
            </div>
          )}
          <div className="facts">
            <Fact k="Pays" v={o.payout !== null ? usd(o.payout) : RANGE.test(o.sideName) ? "$0 to $1" : "$1 or $0"} sub={o.payout !== null ? "a share, settled" : RANGE.test(o.sideName) ? "a share, by where it lands" : `a share, if ${o.sideName} wins`} />
            <Fact k="24h" v={move(o) == null ? "—" : `${move(o)! >= 0 ? "+" : "−"}${Math.abs(move(o)! * 100).toFixed(1)}¢`} />
            <Fact k="Settles" v={countdown(o.settleTime)} sub={when(o.settleTime)} />
            <Fact k="In circulation" v={fmtShares(o.supply)} sub={c != null ? usd(o.supply * c, 0) : undefined} />
            {held !== null && held > 0 && <Fact k="You hold" v={fmtShares(held)} sub={c != null ? usd(held * (o.payout ?? c)) : undefined} />}
          </div>
          <div style={{ marginTop: 28 }}>
            <RiskCard o={o} book={book} r={r} />
          </div>
        </div>

        <aside className="tok-side">
          <div className="tok-card">
            <OutcomeFlip yes={yes} no={no} chance={chance} move={move} size="lg" flipped={o.side !== 0} onFlip={flip} open={false} />
          </div>
          <OutcomePanel o={o} book={book ?? null} me={me} onDone={() => setTick((x) => x + 1)} wChain={w.chainId ?? undefined} />
        </aside>
      </div>
    </div>
  );
}

function Fact({ k, v, sub }: { k: string; v: ReactNode; sub?: ReactNode }) {
  return (
    <div className="fact">
      <div className="fact-k">{k}</div>
      <div className="fact-v">{v}</div>
      {sub && <div className="fact-s">{sub}</div>}
    </div>
  );
}

function RiskCard({ o, book, r }: { o: OutcomeSide; book: Book | null | undefined; r: ReturnType<typeof riskOf> }) {
  const loading = book === undefined;
  const v = (x: string | null) => (loading ? <Shimmer w={70} /> : x ?? "—");
  return (
    <div className="plate" style={{ padding: 24, display: "grid", gap: 10, fontSize: 13.5 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <span className="eyebrow">Risk</span>
        {!loading && r.thin && (
          <span className="mono" style={{ fontSize: 11, color: "var(--down)" }} title={r.thinReasons.join(", ")}>
            THIN MARKET
          </span>
        )}
      </div>
      <Row k="$100 sells now for" v={v(r.sellNow !== null ? usd(r.sellNow) : null)} />
      <Row k="Spread" v={v(r.spread !== null && r.mid ? `${cents(r.spread)} · ${((r.spread / r.mid) * 100).toFixed(1)}%` : null)} />
      <Row k="Depth, 2¢ from best" v={v(book ? `${usd(book.bidDepth, 0)} bid · ${usd(book.askDepth, 0)} ask` : null)} />
      <Row k="Bids cover" v={v(r.cover !== null ? `${r.cover.toFixed(0)}% of the vault` : o.supply === 0 ? "Nothing held yet" : null)} />
      <Row k="Settles" v={when(o.settleTime)} />
      <Row k="Worst case" v={o.payout !== null ? `Paid ${usd(o.payout)} a share` : `Settles at $0: ${usd(r.holdings, 0)} in this vault`} />
      <Row k="Fees" v={`${LIMITS.feePct}% each way, Hyperliquid ${LIMITS.coreFeePct}% on sales`} />
      <Row k="Cap" v={`${usd(r.capUsed, 0)} of ${usd(o.capUsd, 0)}`} />
      {o.about && <p className="dim" style={{ fontSize: 12, margin: "6px 0 0" }}>{o.about}</p>}
    </div>
  );
}

function OutcomePanel({ o, book, me, onDone, wChain }: { o: OutcomeSide; book: Book | null; me: `0x${string}` | null; onDone: () => void; wChain?: number }) {
  const [side, setSide] = useState<"Mint" | "Redeem">(o.status === "open" ? "Mint" : "Redeem");
  const [amt, setAmt] = useState("");
  const [limit, setLimit] = useState("");
  const [ok, setOk] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [cash, setCash] = useState<bigint | null>(null);
  const [mine, setMine] = useState<MyRequest[]>([]);
  const onHyper = !!HYPER && wChain === HYPER.id;
  const n = parseFloat(amt) || 0;
  const heldNum = o.held !== null ? Number(formatUnits(o.held, 6)) : null;
  // default limits: 1% past the best price, the vault's own band
  const defLimit = side === "Mint" ? (book?.ask ? Math.min(0.99, book.ask * 1.01) : null) : book?.bid ? book.bid * 0.99 : null;
  const lim = parseFloat(limit) > 0 ? parseFloat(limit) / 100 : defLimit;

  useEffect(() => {
    if (me) hyperUsdcBalance(me).then(setCash, () => setCash(null));
  }, [me, steps.length]);
  useEffect(() => {
    setMine([]);
    if (!me) return;
    let stop = false;
    const load = () => myRequests(o.address, me).then((x) => !stop && setMine(x), () => {});
    load();
    const t = poll(load, 15_000);
    return () => ((stop = true), clearInterval(t));
  }, [o.address, me, steps.length]);

  const settled = o.status === "settled";
  const canMint = o.status === "open";
  const canRedeem = o.status === "open" || o.status === "buys-closed";
  const estimate = !n || !lim ? null : side === "Mint" ? (n / (1 + LIMITS.feePct / 100)) / lim : n * lim * (1 - (LIMITS.feePct + LIMITS.coreFeePct) / 100);

  async function act() {
    setErr(null);
    setNote(null);
    if (!me) return openWallet();
    if (!HYPER) return;
    if (!onHyper) return switchToChain({ id: HYPER.id, name: HYPER.name, rpc: HYPER.rpc, gas: HYPER_GAS, explorer: HYPER.explorer }).catch((e) => setErr(friendly(e)));
    setBusy(true);
    try {
      if (settled) {
        if (!o.held) throw new Error(`You hold no ${o.symbol}.`);
        await redeemSettled(o, o.held, setSteps);
        setNote(`Claimed ${usd(Number(formatUnits(o.held, 6)) * (o.payout ?? 0))}.`);
      } else if (side === "Mint") {
        if (!lim) throw new Error("There's no ask on Hyperliquid right now, so nothing can be minted.");
        const a = parseUnits(amt, 6);
        if (cash !== null && a > cash) throw new Error(`You have ${usd(Number(formatUnits(cash, 6)))} USDC on HyperEVM.`);
        await requestMint(o, a, lim, me, setSteps);
        setNote("Your mint is in the next batch. Tokens, and any USDC that doesn't fill, arrive in about a minute.");
      } else {
        if (!lim) throw new Error("There's no bid on Hyperliquid right now, so nothing can be redeemed.");
        const u = parseUnits(amt, 6);
        if (o.held !== null && u > o.held) throw new Error(`You hold ${fmtShares(heldNum!)} ${o.symbol}.`);
        await requestRedeem(o, u, lim, me, setSteps);
        setNote("Your redeem is in the next batch. USDC, and any tokens that don't sell, arrive in about a minute.");
      }
      setAmt("");
      onDone();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  async function take(id: bigint) {
    setErr(null);
    setBusy(true);
    try {
      await cancelRequest(o, id, setSteps);
      setNote("Taken back.");
      onDone();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const needsTick = side === "Mint" && !settled;
  const label = !me
    ? "Connect wallet"
    : !onHyper
      ? `Switch to ${HYPER?.name ?? "HyperEVM"}`
      : busy
        ? "Confirm in your wallet…"
        : settled
          ? o.held && o.payout
            ? `Claim ${usd(Number(formatUnits(o.held, 6)) * o.payout)}`
            : o.held
              ? "Lost: nothing to claim"
              : `Settled at ${usd(o.payout ?? 0)} a share`
          : !n
            ? "Enter an amount"
            : side === "Mint"
              ? canMint
                ? needsTick && !ok
                  ? "Tick the box to mint"
                  : n < LIMITS.minBuy || n > LIMITS.maxBuy
                    ? `$${LIMITS.minBuy} to $${LIMITS.maxBuy} a mint`
                    : `Mint ${o.symbol}`
                : "Minting is closed"
              : canRedeem
                ? `Redeem ${o.symbol}`
                : "Wait for settlement";
  const disabled =
    busy ||
    (!!me &&
      onHyper &&
      (settled ? !o.held || !o.payout : !n || (side === "Mint" ? !canMint || !ok || n < LIMITS.minBuy || n > LIMITS.maxBuy : !canRedeem)));

  return (
    <div className="plate plate-lit" style={{ padding: 24 }}>
      {!settled && (
        <div className="tabs" style={{ gap: 32 }}>
          {(["Mint", "Redeem"] as const).map((s) => (
            <button key={s} className={side === s ? "on" : undefined} onClick={() => (setSide(s), setAmt(""), setLimit(""), setNote(null), setErr(null))}>
              {s}
            </button>
          ))}
        </div>
      )}
      {!settled && (
        <>
          <div className="eyebrow" style={{ display: "flex", justifyContent: "space-between", margin: "28px 0 10px" }}>
            <span>{side === "Mint" ? "You pay, in USDC" : "Tokens"}</span>
            {side === "Mint" && cash !== null && (
              <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(String(Math.min(LIMITS.maxBuy, Math.floor(Number(formatUnits(cash, 6)) * 100) / 100)))}>
                BALANCE {usd(Number(formatUnits(cash, 6)))}
              </button>
            )}
            {side === "Redeem" && heldNum !== null && (
              <button className="mono" style={{ fontSize: 11, color: "var(--text-2)" }} onClick={() => setAmt(formatUnits(o.held!, 6))}>
                YOU HOLD {fmtShares(heldNum)}
              </button>
            )}
          </div>
          <input className="field num" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.00" style={{ width: "100%", fontSize: 22 }} aria-label={side === "Mint" ? "Amount in USDC" : "Tokens"} />
          <div style={{ display: "grid", gap: 10, fontSize: 13.5, margin: "22px 0" }}>
            <Row k={side === "Mint" ? "You get about" : "You receive about"} v={estimate === null ? "—" : side === "Mint" ? `${fmtShares(estimate)} ${o.symbol}` : usd(estimate)} />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span className="dim">{side === "Mint" ? "Pay at most" : "Accept at least"}</span>
              <span className="mono" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                <input className="field num" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^0-9.]/g, ""))} placeholder={defLimit ? (defLimit * 100).toFixed(1) : "—"} style={{ width: 70, height: 30, fontSize: 13, textAlign: "right" }} aria-label="Limit in cents" />
                ¢
              </span>
            </div>
            <Row k="Fills in" v="About a minute" />
          </div>
          {needsTick && (
            <label style={{ display: "flex", gap: 10, fontSize: 13, alignItems: "flex-start", margin: "0 0 16px", cursor: "pointer" }}>
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} style={{ marginTop: 3 }} />
              <span>I may have to hold this until {when(o.settleTime)}, and it can settle at $0.</span>
            </label>
          )}
        </>
      )}
      <button className="btn btn-white" style={{ width: "100%" }} disabled={disabled} onClick={act}>
        {label}
      </button>
      {steps.length > 0 && <Steps steps={steps} explorer={HYPER?.explorer ?? ""} />}
      {err && <div className="modal-err">{err}</div>}
      {note && (
        <p className="dim" role="status" style={{ fontSize: 13, marginTop: 12 }}>
          {note}
        </p>
      )}
      {mine.some((m) => m.state !== "done") && (
        <div style={{ display: "grid", gap: 8, fontSize: 13, marginTop: 14 }}>
          <div className="eyebrow" style={{ fontSize: 10 }}>
            Waiting
          </div>
          {mine
            .filter((m) => m.state !== "done")
            .map((m) => (
              <div key={String(m.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <span className="mono">
                  {m.isBuy ? `Mint ${usd(Number(formatUnits(m.amount, 6)))}` : `Redeem ${fmtShares(Number(formatUnits(m.amount, 6)))}`} at {cents(m.limitPx)}
                </span>
                {m.state === "waiting" ? (
                  <button className="btn-text" style={{ fontSize: 12, height: "auto" }} disabled={busy || !onHyper} onClick={() => take(m.id)}>
                    Take it back
                  </button>
                ) : (
                  <span className="dim" style={{ fontSize: 12 }}>
                    Filling
                  </span>
                )}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
      <span className="dim">{k}</span>
      <span className="mono" style={{ textAlign: "right" }}>{v}</span>
    </div>
  );
}
