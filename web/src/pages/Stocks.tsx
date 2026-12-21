// Stocks have no tab of their own any more. They live as a tab on Markets (cards that turn over to
// their iToken, or a list with both side by side), and every stock has its own page, like a token
// page: #/stock/NVDA. The same page turns over to the stock's iToken: #/stock/iNVDA.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Copy, Plus, SlidersHorizontal } from "lucide-react";
import { CURRENT } from "../chains";
import { BASKETS, STOCKS, basketsWith, stockHistory, usd, PRICES_AT, type Stock } from "../data";
import { FlipCert } from "../components/Cert";
import { BasketTable } from "../components/BasketTable";
import { Change, Line, StockLogo, go } from "../components/shared";
import { I_STATUS, iTokenOf, refreshITokens, useITokens, type ITokenView } from "../itokenView";
import { HYPER } from "../itokens";
import { ITokenPanel } from "./ITokens";
import { SeedActions } from "./Seeding";
import { SeedBar } from "../components/SeedBar";
import { useWallet } from "../wallet";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const iPrice = (p: number) => usd(p, p < 10 ? 4 : 2);

/** The note under a list of stocks: where the prices come from, and that iTokens are examples in preview. */
export function PricesNote() {
  const live = Object.values(STOCKS).some((x) => x.live);
  const first = Object.keys(STOCKS)[0];
  return (
    <p className="dim" style={{ fontSize: 13, marginTop: 32, lineHeight: 1.6 }}>
      {live
        ? `Stock prices and 24h change: live from the ${CURRENT.priceSource} feeds on ${CURRENT.name}.`
        : `Stock prices: ${CURRENT.priceSource}, ${new Date(PRICES_AT).toUTCString().slice(5, 22)} UTC. 24h change and charts are examples on this chain.`}
      {first && iTokenOf(first)?.example ? " iTokens are examples until they launch: −1× each stock's day, reset daily." : ""}
    </p>
  );
}

// ------------------------------------------------------------------ the Stocks tab on Markets
type Kind = "All" | "Stocks" | "Funds";
type Sort = "Liquid" | "A–Z" | "Movers";
const SORT_LABEL: Record<Sort, string> = { Liquid: "Most liquid", "A–Z": "A to Z", Movers: "Biggest moves" };

/** Sort and kind in one dropdown, so the row above the cards stays short. */
function FilterMenu({ kind, setKind, sort, setSort }: { kind: Kind; setKind: (k: Kind) => void; sort: Sort; setSort: (s: Sort) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const row = (on: boolean, label: string, pick: () => void) => (
    <button key={label} role="menuitemradio" aria-checked={on} className={on ? "fm-row on" : "fm-row"} onClick={() => (pick(), setOpen(false))}>
      {label}
      {on && <Check size={14} />}
    </button>
  );
  return (
    <div className="fm" ref={ref}>
      <button className="btn-chip fm-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <SlidersHorizontal size={14} />
        {SORT_LABEL[sort]}
        {kind !== "All" && <span className="dim">· {kind}</span>}
        <ChevronDown size={14} style={{ transition: "transform .2s", transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      {open && (
        <div className="fm-panel" role="menu">
          <div className="eyebrow fm-h">Sort</div>
          {(["Liquid", "A–Z", "Movers"] as const).map((x) => row(sort === x, SORT_LABEL[x], () => setSort(x)))}
          <div className="eyebrow fm-h">Show</div>
          {(["All", "Stocks", "Funds"] as const).map((x) => row(kind === x, x, () => setKind(x)))}
        </div>
      )}
    </div>
  );
}

/** Every stock, as cards (each turns over to its iToken) or as a list with the iToken beside it. */
export function StocksTab() {
  useITokens();
  const [f, setF] = useState<Kind>("All");
  const [sort, setSort] = useState<Sort>("Liquid");
  const [view, setView] = useState<"Cards" | "List">("Cards");
  const [allFlipped, setAllFlipped] = useState(false);
  let list = Object.values(STOCKS).filter((s) => f === "All" || (f === "Funds" ? s.kind === "etf" : s.kind !== "etf"));
  list =
    sort === "A–Z"
      ? list.sort((a, b) => a.ticker.localeCompare(b.ticker))
      : sort === "Movers"
        ? list.sort((a, b) => Math.abs(b.change24h) - Math.abs(a.change24h))
        : list.sort((a, b) => a.liquidityRank - b.liquidityRank);
  return (
    <div>
      <div className="mk-tools">
        <FilterMenu kind={f} setKind={setF} sort={sort} setSort={setSort} />
        <div className="mk-tools-end">
          {view === "Cards" && (
            <button className="btn-chip" onClick={() => setAllFlipped((b) => !b)} aria-pressed={allFlipped}>
              {allFlipped ? "Show stocks" : "Turn all to iTokens"}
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
      {view === "Cards" ? <StockGrid list={list} allFlipped={allFlipped} /> : <StockList list={list} />}
      <PricesNote />
    </div>
  );
}

function StockGrid({ list, allFlipped }: { list: Stock[]; allFlipped: boolean }) {
  const [flips, setFlips] = useState<Record<string, boolean>>({});
  useEffect(() => setFlips({}), [allFlipped]);
  return (
    <div className="stock-grid">
      {list.map((s) => (
        <FlipCert key={s.ticker} t={s.ticker} size="md" plus flipped={flips[s.ticker] ?? allFlipped} onFlip={(b) => setFlips((m) => ({ ...m, [s.ticker]: b }))} />
      ))}
    </div>
  );
}

/** A stock and its iToken on one row: the stock's price and day, then the iToken's. */
function StockList({ list }: { list: Stock[] }) {
  return (
    <div className="table-scroll">
      <table className="table stock-table">
        <thead>
          <tr>
            <th style={{ width: 32 }}>#</th>
            <th>Stock</th>
            <th className="r">Price</th>
            <th className="r hide-sm">24h</th>
            <th className="r">iToken</th>
            <th className="r hide-sm">iToken price</th>
            <th className="r hide-md">In baskets</th>
            <th className="r hide-md" />
          </tr>
        </thead>
        <tbody>
          {list.map((s, i) => {
            const v = iTokenOf(s.ticker)!;
            const n = basketsWith(s.ticker).length;
            return (
              <tr key={s.ticker} onClick={() => go(`/stock/${s.ticker}`)}>
                <td className="rank">{i + 1}</td>
                <td>
                  <span className="cell-name">
                    <StockLogo t={s.ticker} size={32} />
                    <span style={{ lineHeight: 1.3 }}>
                      <span style={{ display: "block", fontWeight: 500 }}>{s.ticker}</span>
                      <span className="dim cell-sub">{s.name}</span>
                    </span>
                  </span>
                </td>
                <td className="r" style={{ lineHeight: 1.3 }}>
                  <span className="num" style={{ display: "block" }}>{usd(s.price)}</span>
                  <span className="show-sm-inline">
                    <Change v={s.change24h} />
                  </span>
                </td>
                <td className="r hide-sm">
                  <Change v={s.change24h} />
                </td>
                <td className="r">
                  <a href={`#/stock/${v.symbol}`} className="i-chip" onClick={(e) => e.stopPropagation()} title={`${v.symbol}: ${I_STATUS[v.status]}`}>
                    <span className="i-sym">{v.symbol}</span>
                    {v.price > 0 ? <Change v={v.change24h} /> : <span className="dim">{I_STATUS[v.status]}</span>}
                  </a>
                </td>
                <td className="r num hide-sm">{v.price > 0 ? iPrice(v.price) : "—"}</td>
                <td className="r num hide-md">{n || "—"}</td>
                <td className="r hide-md">
                  <a href={`#/create/${s.ticker}`} className="btn-text" style={{ height: "auto", fontSize: 14 }} onClick={(e) => e.stopPropagation()}>
                    Add to basket
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ one stock's page, and its iToken's
export function CopyAddress({ a }: { a: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="addr"
      onClick={() => {
        navigator.clipboard?.writeText(a).then(
          () => {
            setDone(true);
            setTimeout(() => setDone(false), 1400);
          },
          () => undefined,
        );
      }}
      title={`Copy ${a}`}
      aria-label={`Copy contract address ${a}`}
    >
      <span className="mono">{short(a)}</span>
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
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

/** What a holder gets from dividends. On Robinhood Chain and Base the issuer folds each dividend into
 *  the token: raw balances stay fixed while its multiplier rises, and Chainlink's price includes it
 *  (docs/CHAINS.md). So holders, baskets included, receive it in the token's value. On Elysium it
 *  depends on each issuer and nothing is checked yet, so the page says nothing about dividends. */
const DIVIDENDS: Record<string, string | null> = {
  robinhood: "Robinhood adds each dividend to the token's value. Nothing to claim.",
  base: "Coinbase adds each dividend to the token's value. Nothing to claim.",
  elysium: null,
};

export function StockPage({ t }: { t: string }) {
  useITokens();
  const w = useWallet();
  useEffect(() => {
    refreshITokens(w.address ?? null);
  }, [w.address]);
  const inverse = /^i[A-Z0-9]+$/.test(t) && !!STOCKS[t.slice(1)];
  const ticker = inverse ? t.slice(1) : STOCKS[t] ? t : Object.keys(STOCKS)[0];
  const s = STOCKS[ticker];
  const v = iTokenOf(ticker)!;
  const flip = (b: boolean) => go(`/stock/${b ? v.symbol : ticker}`);
  const n = basketsWith(inverse ? v.symbol : ticker).length;

  return (
    <div className="wrap tok">
      <div className="tok-crumb mono dim">
        <a href="#/markets/stocks">MARKETS</a> <span>/</span> <a href="#/markets/stocks">STOCKS</a> <span>/</span> <span className="muted">{inverse ? v.symbol : ticker}</span>
      </div>

      <div className="tok-grid">
        <div className="tok-main">
          <header className="tok-head">
            <span className={`tok-logo${inverse ? " inv" : ""}`}>
              <StockLogo t={ticker} size={48} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h1 className="display tok-title">{inverse ? v.symbol : s.name}</h1>
              <div className="tok-sub">
                {inverse ? (
                  <>
                    Inverse {s.name} <span className="x-tag">−1×</span> · iToken on {HYPER?.name ?? "HyperEVM"}
                  </>
                ) : (
                  <>
                    {ticker} · {s.kind === "etf" ? "Fund" : "Stock"} token · {CURRENT.name}
                  </>
                )}
              </div>
            </div>
          </header>

          <div className="tok-meta">
            {inverse ? (
              v.token ? (
                <CopyAddress a={v.token} />
              ) : (
                <span className="dim">{v.example ? "No contract until it launches" : "Contract not deployed yet"}</span>
              )
            ) : (
              <CopyAddress a={s.token} />
            )}
            {inverse ? <span className={`status s-${v.status}`}>{I_STATUS[v.status]}</span> : <span className="dim">Issued by {s.issuer}</span>}
            <span className="dim">
              In {n} basket{n === 1 ? "" : "s"}
            </span>
            <div className="tok-switch" role="group" aria-label="The stock or its iToken">
              <button className={inverse ? undefined : "on"} onClick={() => flip(false)} aria-pressed={!inverse}>
                {ticker}
              </button>
              <button className={inverse ? "on" : undefined} onClick={() => flip(true)} aria-pressed={inverse}>
                {v.symbol}
              </button>
            </div>
          </div>

          <div className="tok-card-sm">
            <FlipCert t={ticker} size="md" flipped={inverse} onFlip={flip} open={false} />
          </div>

          {inverse ? <ITokenBody v={v} /> : <StockBody s={s} />}
        </div>

        <aside className="tok-side">
          <div className="tok-card">
            <FlipCert t={ticker} size="lg" flipped={inverse} onFlip={flip} open={false} />
          </div>
          {inverse ? (
            <ITokenTrade v={v} />
          ) : (
            <div className="tok-cta">
              <a className="btn btn-lime" href={`#/create/${ticker}`} style={{ width: "100%" }}>
                <Plus size={16} /> Start a basket with {ticker}
              </a>
              <p className="dim" style={{ fontSize: 13, margin: "12px 0 0", lineHeight: 1.5 }}>
                Turn the card over for {v.symbol}, which goes up when {ticker} goes down.
              </p>
            </div>
          )}
        </aside>
      </div>

      <InBaskets t={inverse ? v.symbol : ticker} />
    </div>
  );
}

function StockBody({ s }: { s: Stock }) {
  const hist = stockHistory(s.ticker);
  const month = (hist[hist.length - 1] / hist[0] - 1) * 100;
  const div = DIVIDENDS[CURRENT.key];
  const n = basketsWith(s.ticker).length;
  return (
    <>
      <div className="tok-price">
        <span className="figure">{usd(s.price)}</span>
        <Change v={s.change24h} />
      </div>
      <div className="facts">
        <Fact k="30 days" v={<Change v={month} digits={1} />} sub={s.history ? `${CURRENT.priceSource} daily closes` : "Example"} />
        <Fact k={CURRENT.key === "elysium" ? "Book depth, 2%" : "Pool liquidity"} v={s.liquidityUsd ? usd(s.liquidityUsd, 0) : "—"} sub={`#${s.liquidityRank} on ${CURRENT.short}`} />
        <Fact k="In baskets" v={n} sub={n ? "See them below" : "Be the first"} />
        {div && <Fact k="Dividends" v="Reinvested" sub={div} />}
      </div>
      <div className="tok-chart">
        <div className="tok-chart-head">
          <span className="mono dim">PRICE · 30 DAYS</span>
          <Change v={month} digits={1} />
        </div>
        <div className="chart-fit">
          <Line data={hist} w={760} h={220} stroke={2} />
        </div>
      </div>
    </>
  );
}

function ITokenBody({ v }: { v: ITokenView }) {
  const t = v.stock.ticker;
  const month = v.history.length > 1 ? (v.history[v.history.length - 1] / v.history[0] - 1) * 100 : null;
  const h = stockHistory(t);
  const stockMonth = (h[h.length - 1] / h[0] - 1) * 100;
  const sign = (x: number, d: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}%`;
  return (
    <>
      <div className="tok-price">
        <span className="figure">{v.price > 0 ? iPrice(v.price) : "—"}</span>
        {v.price > 0 && <Change v={v.change24h} />}
        {v.example && <span className="ex-tag">Example</span>}
      </div>
      <p className="muted tok-explain">
        {v.symbol} goes up when {t} goes down, one for one, reset every day at the US close. If {t} falls 2% today, {v.symbol} rises about 2%. Over many days the daily resets
        compound, so a long move won't come out at exactly −1×.
      </p>
      <div className="facts">
        <Fact k="30 days" v={month !== null ? <Change v={month} digits={1} /> : "—"} sub={`${t} ${sign(stockMonth, 1)} over the same days`} />
        <Fact
          k="Tracking, average day"
          v={v.gapAvg !== null ? `${v.gapAvg.toFixed(3)}%` : "—"}
          sub={v.gapAvg !== null ? `off exact −1×. Worst day ${v.gapMax!.toFixed(3)}%` : "Shows once it has a few days of prices"}
        />
        <Fact k="Status" v={I_STATUS[v.status]} sub={v.seed && v.status === "seeding" ? `${usd(v.seed.committedUsd, 0)} of ${usd(v.seed.targetUsd, 0)} seeded` : v.status === "not-launched" ? "Not deployed yet" : "Buy at its NAV, sell any time"} />
        <Fact k="Today" v={<Change v={v.change24h} />} sub={`while ${t} is ${sign(v.stock.change24h, 2)}`} />
      </div>
      {v.history.length > 1 && (
        <div className="tok-chart">
          <div className="tok-chart-head">
            <span className="mono dim">{v.example ? "EXAMPLE · " : ""}TRACKING · 30 DAYS</span>
            <span className="legend">
              <i className="lg-solid" /> {v.symbol}
              <i className="lg-dash" /> Exact −1× {t}
            </span>
          </div>
          <TwoLines a={v.history} b={v.ideal} />
          {!v.example && <p className="dim" style={{ fontSize: 12, marginTop: 10 }}>No price history is stored on chain yet, so this line is −1× {t}'s daily closes, ending at today's price.</p>}
        </div>
      )}
    </>
  );
}

/** Two series on one scale: the token (solid) and exact −1× (dashed). */
function TwoLines({ a, b }: { a: number[]; b: number[] }) {
  const all = [...a, ...b];
  const min = Math.min(...all);
  const max = Math.max(...all);
  const W = 760;
  const H = 220;
  const pts = (d: number[]) => d.map((x, i) => `${((i / (d.length - 1)) * W).toFixed(1)},${(H - ((x - min) / (max - min || 1)) * (H - 4) - 2).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block", width: "100%", height: H }} aria-hidden>
      <polyline points={pts(b)} fill="none" stroke="var(--text-3)" strokeWidth={1.4} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <polyline points={pts(a)} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function ITokenTrade({ v }: { v: ITokenView }) {
  const w = useWallet();
  if (v.live && HYPER) return <ITokenPanel t={v.live} me={w.address} onDone={() => refreshITokens()} />;
  return (
    <div className="tok-cta">
      {v.status === "seeding" && v.seed ? (
        <div className="plate plate-lit" style={{ padding: 22 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>
            Seeding <span className="nocase">{v.symbol}</span>
          </div>
          <SeedBar seed={v.seed} />
          <SeedActions seed={v.seed} me={w.address ?? undefined} onDone={() => refreshITokens()} />
          <p className="dim" style={{ fontSize: 12.5, margin: "14px 0 0", lineHeight: 1.5 }}>
            {v.symbol} opens once its $200 seed is full. Everyone who seeds gets in at the same price, and if it isn't full in 7 days, everyone is refunded.
          </p>
        </div>
      ) : (
        <p className="dim" style={{ fontSize: 13, margin: 0, lineHeight: 1.5 }}>
          {v.example
            ? `${v.symbol} isn't live on the ${CURRENT.name} preview. The numbers here are an example built from ${v.stock.ticker}'s last 30 days.`
            : `${v.symbol} hasn't launched yet. You'll be able to buy it here once it has.`}
        </p>
      )}
    </div>
  );
}

function InBaskets({ t }: { t: string }) {
  const rows = BASKETS.filter((b) => b.parts.some((p) => p.t === t));
  if (rows.length === 0) return null;
  return (
    <section style={{ marginTop: 88 }}>
      <h2 className="display h3">
        In {rows.length} basket{rows.length > 1 ? "s" : ""}
      </h2>
      <div style={{ marginTop: 28 }}>
        <BasketTable rows={rows} compact />
      </div>
    </section>
  );
}
