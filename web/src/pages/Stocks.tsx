import { poll } from "../rpc";
// Stocks have no tab of their own any more. They live as a tab on Markets (cards that turn over to
// their iToken, or a list with both side by side), and every stock has its own page, like a token
// page: #/stock/NVDA. The same page turns over to the stock's iToken: #/stock/iNVDA.
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import { CURRENT, HL_INFO } from "../chains";
import { LIVE } from "../baskets";
import {
  BASKETS,
  STOCKS,
  basketsWith,
  stockHistory,
  usd,
  PRICES_AT,
  type Stock,
} from "../data";
import { FlipCert } from "../components/Cert";
import { BasketTable } from "../components/BasketTable";
import { Change, Line, StockLogo, go } from "../components/shared";
import {
  I_STATUS,
  iTokenOf,
  refreshITokens,
  useITokens,
  type ITokenView,
} from "../itokenView";
import { HYPER, iTokenSupply } from "../itokens";
import { totalSupplyOf } from "../onchain";
import { seeded as rng } from "../data";
import { ITokenPanel } from "./ITokens";
import { SeedActions } from "./Seeding";
import { SeedBar } from "../components/SeedBar";
import { useWallet } from "../wallet";
import { readCache, writeCache } from "../cache";
import { readTokenActivity, readTrackRecord, type TokenTx, type TrackPoint } from "../itokenActivity";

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
      {first && iTokenOf(first)?.example
        ? " iTokens are examples until they launch: −1× each stock's day, reset daily."
        : ""}
    </p>
  );
}

// ------------------------------------------------------------------ the Stocks tab on Markets
type Kind = "All" | "Stocks" | "Funds";
type Sort = "Liquid" | "A–Z" | "Movers";
const SORT_LABEL: Record<Sort, string> = {
  Liquid: "Most liquid",
  "A–Z": "A to Z",
  Movers: "Biggest moves",
};

/** Sort and kind in one dropdown, so the row above the cards stays short. */
function FilterMenu({
  kind,
  setKind,
  sort,
  setSort,
}: {
  kind: Kind;
  setKind: (k: Kind) => void;
  sort: Sort;
  setSort: (s: Sort) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) =>
      ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const row = (on: boolean, label: string, pick: () => void) => (
    <button
      key={label}
      role="menuitemradio"
      aria-checked={on}
      className={on ? "fm-row on" : "fm-row"}
      onClick={() => (pick(), setOpen(false))}
    >
      {label}
      {on && <Check size={14} />}
    </button>
  );
  return (
    <div className="fm" ref={ref}>
      <button
        className="btn-chip fm-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <SlidersHorizontal size={14} />
        {SORT_LABEL[sort]}
        {kind !== "All" && <span className="dim">· {kind}</span>}
        <ChevronDown
          size={14}
          style={{
            transition: "transform .2s",
            transform: open ? "rotate(180deg)" : undefined,
          }}
        />
      </button>
      {open && (
        <div className="fm-panel" role="menu">
          <div className="eyebrow fm-h">Sort</div>
          {(["Liquid", "A–Z", "Movers"] as const).map((x) =>
            row(sort === x, SORT_LABEL[x], () => setSort(x)),
          )}
          <div className="eyebrow fm-h">Show</div>
          {(["All", "Stocks", "Funds"] as const).map((x) =>
            row(kind === x, x, () => setKind(x)),
          )}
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
  let list = Object.values(STOCKS).filter(
    (s) => f === "All" || (f === "Funds" ? s.kind === "etf" : s.kind !== "etf"),
  );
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
            <button
              className="btn-chip"
              onClick={() => setAllFlipped((b) => !b)}
              aria-pressed={allFlipped}
            >
              {allFlipped ? "Show stocks" : "Turn all to iTokens"}
            </button>
          )}
          <div className="filters" role="group" aria-label="View">
            {(["Cards", "List"] as const).map((x) => (
              <button
                key={x}
                className={view === x ? "on" : undefined}
                onClick={() => setView(x)}
              >
                {x}
              </button>
            ))}
          </div>
        </div>
      </div>
      {view === "Cards" ? (
        <StockGrid list={list} allFlipped={allFlipped} />
      ) : (
        <StockList list={list} />
      )}
      <PricesNote />
    </div>
  );
}

function StockGrid({
  list,
  allFlipped,
}: {
  list: Stock[];
  allFlipped: boolean;
}) {
  const [flips, setFlips] = useState<Record<string, boolean>>({});
  useEffect(() => setFlips({}), [allFlipped]);
  return (
    <div className="stock-grid">
      {list.map((s) => (
        <FlipCert
          key={s.ticker}
          t={s.ticker}
          size="md"
          plus
          flipped={flips[s.ticker] ?? allFlipped}
          onFlip={(b) => setFlips((m) => ({ ...m, [s.ticker]: b }))}
        />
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
            const v = iTokenOf(s.ticker);
            const n = basketsWith(s.ticker).length;
            return (
              <tr key={s.ticker} onClick={() => go(`/stock/${s.ticker}`)}>
                <td className="rank">{i + 1}</td>
                <td>
                  <span className="cell-name">
                    <StockLogo t={s.ticker} size={32} />
                    <span style={{ lineHeight: 1.3 }}>
                      <span style={{ display: "block", fontWeight: 500 }}>
                        {s.ticker}
                      </span>
                      <span className="dim cell-sub">{s.name}</span>
                    </span>
                  </span>
                </td>
                <td className="r" style={{ lineHeight: 1.3 }}>
                  <span className="num" style={{ display: "block" }}>
                    {usd(s.price)}
                  </span>
                  <span className="show-sm-inline">
                    <Change v={s.change24h} />
                  </span>
                </td>
                <td className="r hide-sm">
                  <Change v={s.change24h} />
                </td>
                <td className="r">
                  {v ? (
                    <a
                      href={`#/stock/${v.symbol}`}
                      className="i-chip"
                      onClick={(e) => e.stopPropagation()}
                      title={`${v.symbol}: ${I_STATUS[v.status]}`}
                    >
                      <StockLogo t={s.ticker} size={18} inverse />
                      <span className="i-sym">{v.symbol}</span>
                      {v.price > 0 ? (
                        <Change v={v.change24h} />
                      ) : (
                        <span className="dim">{I_STATUS[v.status]}</span>
                      )}
                    </a>
                  ) : (
                    <span
                      className="dim"
                      title={`Hyperliquid has no short market for ${s.ticker} yet`}
                    >
                      No short market
                    </span>
                  )}
                </td>
                <td className="r num hide-sm">
                  {v && v.price > 0 ? iPrice(v.price) : "—"}
                </td>
                <td className="r num hide-md">{n || "—"}</td>
                <td className="r hide-md">
                  <a
                    href={`#/create/${s.ticker}`}
                    className="btn-text"
                    style={{ height: "auto", fontSize: 14 }}
                    onClick={(e) => e.stopPropagation()}
                  >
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
  robinhood:
    "Robinhood adds each dividend to the token's value. Nothing to claim.",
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
  const iv = iTokenOf(ticker);
  if (inverse && !iv) {
    go(`/stock/${ticker}`);
    return null;
  }
  const v = iv!; // only read where it exists
  const flip = (b: boolean) => go(`/stock/${b && iv ? iv.symbol : ticker}`);
  const n = basketsWith(inverse ? `i${ticker}` : ticker).length;

  return (
    <div className="wrap tok">
      <div className="tok-crumb mono dim">
        <a href="#/markets/stocks">MARKETS</a> <span>/</span>{" "}
        <a href="#/markets/stocks">STOCKS</a> <span>/</span>{" "}
        <span className="muted">{inverse ? v.symbol : ticker}</span>
      </div>

      <div className="tok-grid">
        <div className="tok-main">
          <header className="tok-head">
            <span className={`tok-logo${inverse ? " inv" : ""}`}>
              <StockLogo t={ticker} size={48} inverse={inverse} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h1 className="display tok-title">
                {inverse ? v.symbol : s.name}
              </h1>
              <div className="tok-sub">
                {inverse ? (
                  <>
                    Inverse {s.name} <span className="x-tag">−1×</span> · iToken
                    on {HYPER?.name ?? "HyperEVM"}
                  </>
                ) : (
                  <>
                    {ticker} · {s.kind === "etf" ? "Fund" : "Stock"} token ·{" "}
                    {CURRENT.name}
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
                <span className="dim">
                  {v.example
                    ? "No contract until it launches"
                    : "Contract not deployed yet"}
                </span>
              )
            ) : (
              <CopyAddress a={s.token} />
            )}
            {inverse ? (
              <span className={`status s-${v.status}`}>
                {I_STATUS[v.status]}
              </span>
            ) : (
              <span className="dim">Issued by {s.issuer}</span>
            )}
            <span className="dim">
              In {n} basket{n === 1 ? "" : "s"}
            </span>
            {iv && (
              <div
                className="tok-switch"
                role="group"
                aria-label="The stock or its iToken"
              >
                <button
                  className={inverse ? undefined : "on"}
                  onClick={() => flip(false)}
                  aria-pressed={!inverse}
                >
                  {ticker}
                </button>
                <button
                  className={inverse ? "on" : undefined}
                  onClick={() => flip(true)}
                  aria-pressed={inverse}
                >
                  {v.symbol}
                </button>
              </div>
            )}
          </div>

          <div className="tok-card-sm">
            <FlipCert
              t={ticker}
              size="md"
              flipped={inverse}
              onFlip={flip}
              open={false}
            />
          </div>

          {inverse ? <ITokenBody v={v} /> : <StockBody s={s} />}
        </div>

        <aside className="tok-side">
          <div className="tok-card">
            <FlipCert
              t={ticker}
              size="lg"
              flipped={inverse}
              onFlip={flip}
              open={false}
            />
          </div>
          {inverse ? (
            <ITokenTrade v={v} />
          ) : (
            <div className="tok-cta">
              <a
                className="btn btn-lime"
                href={`#/create/${ticker}`}
                style={{ width: "100%" }}
              >
                <Plus size={16} /> Start a basket with {ticker}
              </a>
              <p
                className="dim"
                style={{ fontSize: 13, margin: "12px 0 0", lineHeight: 1.5 }}
              >
                {iv
                  ? `Turn the card over for ${iv.symbol}, which goes up when ${ticker} goes down.`
                  : `${ticker} has no iToken yet: Hyperliquid has no short market for it.`}
              </p>
            </div>
          )}
        </aside>
      </div>

      {inverse && v.token && !v.example ? (
        <BasketsAndActivity t={`i${ticker}`} v={v} />
      ) : (
        <InBaskets t={inverse ? `i${ticker}` : ticker} />
      )}
    </div>
  );
}

/** How much of a stock every basket holds together: from the chain for live baskets, else from the
 *  example baskets' League stakes at their weights. */
/** Tokens in circulation, read from the token contract: minted minus redeemed (or burned).
 *  null while it loads or when the chain can't be read. */
function useSupply(read: (() => Promise<number | null>) | null, key: string) {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    setN(null);
    if (!read) return;
    let stop = false;
    read().then(
      (x) => !stop && setN(x),
      () => {},
    );
    return () => {
      stop = true;
    };
  }, [key]);
  return n;
}

const units = (n: number) =>
  n >= 1e6
    ? `${(n / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}M`
    : n.toLocaleString(undefined, { maximumFractionDigits: n >= 100 ? 0 : 2 });

function heldAcross(s: Stock) {
  let usdHeld = 0;
  let example = false;
  for (const b of basketsWith(s.ticker)) {
    const w = b.parts.find((p) => p.t === s.ticker)!.w / 100;
    const live = b.address ? LIVE.get(b.address.toLowerCase()) : undefined;
    if (live) {
      const i = live.tokens.findIndex(
        (a) => a.toLowerCase() === s.token?.toLowerCase(),
      );
      if (i >= 0) {
        usdHeld +=
          (Number(live.holdings[i]) / 10 ** (s.decimals ?? 18)) * s.price;
        continue;
      }
    }
    example = true;
    usdHeld += (b.supply ? b.supply * b.price : b.staked) * w;
  }
  return { usd: usdHeld, units: s.price ? usdHeld / s.price : 0, example };
}

function StockBody({ s }: { s: Stock }) {
  const hist = stockHistory(s.ticker);
  const month = (hist[hist.length - 1] / hist[0] - 1) * 100;
  const div = DIVIDENDS[CURRENT.key];
  const n = basketsWith(s.ticker).length;
  const held = heldAcross(s);
  const supply = useSupply(
    s.token
      ? async () =>
          Number(await totalSupplyOf(s.token)) / 10 ** (s.decimals ?? 18)
      : null,
    `${CURRENT.key}:${s.token}`,
  );
  return (
    <>
      <div className="tok-price">
        <span className="figure">{usd(s.price)}</span>
        <Change v={s.change24h} />
      </div>
      <div className="facts">
        <Fact
          k="30 days"
          v={<Change v={month} digits={1} />}
          sub={s.history ? `${CURRENT.priceSource} daily closes` : "Example"}
        />
        <Fact
          k="Held in baskets"
          v={held.usd ? usd(held.usd, 0) : "—"}
          sub={
            held.usd
              ? `${units(held.units)} ${s.ticker} across ${n} basket${n === 1 ? "" : "s"}${held.example ? ", example" : ""}`
              : "In no basket yet"
          }
        />
        <Fact
          k="Circulating supply"
          v={supply !== null ? `${units(supply)}` : "—"}
          sub={
            supply !== null
              ? `${s.symbol} issued by ${s.issuer}, ${usd(supply * s.price, 0)}`
              : `Read from the ${s.symbol} contract when the chain answers`
          }
        />
        <Fact
          k={
            CURRENT.key === "elysium"
              ? "Hyperliquid liquidity"
              : "Pool liquidity"
          }
          v={s.liquidityUsd ? usd(s.liquidityUsd, 0) : "—"}
          sub={
            CURRENT.key === "elysium"
              ? "Orders within 2% of the price, the thinner side"
              : `#${s.liquidityRank} on ${CURRENT.short}`
          }
        />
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
  const short = useShort(v);
  const track = useTrack(v);
  const [view, setView] = useState<"price" | "band">("price");
  const month =
    v.history.length > 1
      ? (v.history[v.history.length - 1] / v.history[0] - 1) * 100
      : null;
  const h = stockHistory(t);
  const stockMonth = (h[h.length - 1] / h[0] - 1) * 100;
  const sign = (x: number, d: number) =>
    `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}%`;
  const liveSupply = useSupply(
    v.token && !v.example ? () => iTokenSupply(v.token!) : null,
    `${v.symbol}:${v.token}`,
  );
  const circ =
    v.status === "seeding" || v.status === "not-launched"
      ? null
      : v.example
        ? exampleShares(v)
        : (liveSupply ?? v.live?.supply ?? null);
  return (
    <>
      <div className="tok-price">
        <span className="figure">{v.price > 0 ? iPrice(v.price) : "—"}</span>
        {v.price > 0 && <Change v={v.change24h} />}
        {v.example && <span className="ex-tag">Example</span>}
      </div>
      <p className="muted tok-explain">
        {v.symbol} goes up when {t} goes down, one for one, reset every day at
        the US close. If {t} falls 2% today, {v.symbol} rises about 2%. Over
        many days the daily resets compound, so a long move won't come out at
        exactly −1×.
      </p>
      <ShortPosition v={v} short={short} />
      <div className="facts">
        <Fact
          k="Circulating supply"
          v={circ !== null ? units(circ) : "—"}
          sub={
            v.status === "seeding" && v.seed
              ? `Issued when the seed fills. ${usd(v.seed.committedUsd, 0)} of ${usd(v.seed.targetUsd, 0)} in`
              : v.status === "not-launched"
                ? "None until it's seeded"
                : circ !== null
                  ? `Minted minus redeemed, ${usd(circ * v.price, 0)}${v.example ? ", example" : ""}`
                  : "Minted minus redeemed"
          }
        />
        <Fact
          k="30 days"
          v={month !== null ? <Change v={month} digits={1} /> : "—"}
          sub={`${t} ${sign(stockMonth, 1)} over the same days`}
        />
        <Fact
          k="Tracking, average day"
          v={v.gapAvg !== null ? `${v.gapAvg.toFixed(3)}%` : "—"}
          sub={
            v.gapAvg !== null
              ? `off exact −1×. Worst day ${v.gapMax!.toFixed(3)}%`
              : "Shows once it has a few days of prices"
          }
        />
      </div>
      {(track.length > 1 || short.s) && (
        <div className="tok-chart">
          <div className="tok-chart-head">
            <div className="tok-views" role="tablist" aria-label="Chart">
              <button
                role="tab"
                aria-selected={view === "price"}
                className={view === "price" ? "on" : undefined}
                onClick={() => setView("price")}
              >
                Price
              </button>
              <button
                role="tab"
                aria-selected={view === "band"}
                className={view === "band" ? "on" : undefined}
                onClick={() => setView("band")}
              >
                Leverage band
              </button>
            </div>
            {view === "price" ? (
              <span className="legend">
                <i className="lg-dot" /> {v.symbol}
                <i className="lg-inv" /> {t} (inverted)
              </span>
            ) : (
              <span className="mono dim">
                {v.example ? "EXAMPLE · " : ""}LIVE · EVERY 15 S
              </span>
            )}
          </div>
          {view === "band" ? (
            <LeverageBand v={v} s={short.s} />
          ) : (
            track.length > 1 && <TrackChart pts={track} />
          )}
          {!v.example && view === "price" && (
            <p className="dim" style={{ fontSize: 12, marginTop: 10 }}>
              Dotted: {v.symbol}'s value per share. Solid: {t} (inverted), the
              price {v.symbol}'s short trades at on Hyperliquid, turned upside
              down from the same start. If {v.symbol} tracks exactly −1×, the
              two lines sit on top of each other, and any space between them is
              drift. A point is added at each daily reset and rebalance, and the
              last one is now.
            </p>
          )}
        </div>
      )}
    </>
  );
}

interface Short {
  size: number; //       units of the stock shorted (positive)
  notional: number; //   dollars
  entry: number;
  mark: number;
  pnl: number;
  funding: number; //    funding paid (−) or received (+) since the position opened
  leverage: number; //   short notional over the token's whole value, the real exposure (not Hyperliquid's leverage setting)
  account: number; //    the token's Hyperliquid account value
  liqPx: number | null;
}

/** The iToken's short on Hyperliquid, read from Hyperliquid's public API: the token's own HyperCore
 *  account holds it. On a preview, an example the size of a full $200 seed, 10% kept as cash. */
/** The preview's example iToken size: a few thousand dollars of shares, steady per token. */
const exampleShares = (v: ITokenView) =>
  Math.round((1500 + rng(v.symbol)() * 6500) / Math.max(v.price, 0.01));

function useShort(v: ITokenView): {
  s: Short | null;
  example: boolean;
  loading: boolean;
} {
  const key = `short:${(v.token ?? "").toLowerCase()}`;
  const [s, setS] = useState<Short | null>(() =>
    v.token ? readCache<Short>(key) : null,
  );
  const [loading, setLoading] = useState(!!v.token && !readCache<Short>(key));
  // The token's whole value: shares times the share price (cash on HyperEVM plus the Hyperliquid account).
  const tokenValue = v.live?.supply && v.price ? v.live.supply * v.price : null;
  useEffect(() => {
    const cached = v.token ? readCache<Short>(key) : null;
    setS(cached);
    if (!v.token) return setLoading(false);
    let on = true;
    setLoading(!cached);
    const read = () =>
      fetch(HL_INFO, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "clearinghouseState",
          user: v.token,
          dex: "xyz",
        }),
      })
        .then((r) => r.json())
        .then((st) => {
          if (!on) return;
          const p = st?.assetPositions?.find(
            (a: { position: { coin: string } }) =>
              a.position.coin.replace(/^xyz:/, "") === v.stock.ticker,
          )?.position;
          if (!p) {
            writeCache(key, null);
            return setS(null);
          }
          const size = Math.abs(Number(p.szi));
          const notional = Number(p.positionValue);
          // Hyperliquid's leverage.value is the account's margin setting (10× here), not how levered
          // the token is: that is the short's size over the token's whole value.
          const account = Number(st?.marginSummary?.accountValue ?? 0);
          const next: Short = {
            size,
            notional,
            entry: Number(p.entryPx),
            mark: size ? notional / size : 0,
            pnl: Number(p.unrealizedPnl),
            funding: -Number(p.cumFunding?.sinceOpen ?? 0),
            leverage: 0,
            account,
            liqPx: p.liquidationPx ? Number(p.liquidationPx) : null,
          };
          writeCache(key, next);
          setS(next);
        })
        .catch(() => {})
        .finally(() => on && setLoading(false));
    read();
    const id = poll(read, 30_000); // the band moves as the stock moves; keep it current
    return () => {
      on = false;
      clearInterval(id);
    };
  }, [v.token, v.stock.ticker, key]);
  if (v.example) {
    const px = v.stock.price;
    const notional = Math.round(exampleShares(v) * v.price * 0.9 * 100) / 100; // the example supply's value, less the 10% cash buffer
    const entry = px * (1 + v.stock.change24h / 100);
    return {
      s: {
        size: notional / px,
        notional,
        entry,
        mark: px,
        pnl: (entry - px) * (notional / px),
        funding: Math.round(notional * 0.0002 * 100) / 100,
        leverage: 1,
        account: notional,
        liqPx: px * 2.05,
      },
      example: true,
      loading: false,
    };
  }
  const value = tokenValue ?? s?.account ?? 0;
  return {
    s: s ? { ...s, leverage: value > 0 ? s.notional / value : 0 } : null,
    example: false,
    loading,
  };
}

/** What's behind the token: its short on Hyperliquid, so anyone can see the hedge. */
function ShortPosition({
  v,
  short,
}: {
  v: ITokenView;
  short: ReturnType<typeof useShort>;
}) {
  const { s, example, loading } = short;
  const t = v.stock.ticker;
  const signed = (x: number) => `${x >= 0 ? "+" : "−"}${usd(Math.abs(x), 2)}`;
  return (
    <section className="short-pos">
      <div className="tok-chart-head">
        <span className="mono dim">
          {example ? "EXAMPLE · " : ""}THE SHORT BEHIND IT · HYPERLIQUID
        </span>
        {s && <span className="mono dim">xyz:{t}</span>}
      </div>
      {s ? (
        <div className="facts">
          <Fact
            k="Short"
            v={`${s.size.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${t}`}
            sub={`${usd(s.notional, 2)} at ${usd(s.mark, 2)}`}
          />
          <Fact
            k="Opened at"
            v={usd(s.entry, 2)}
            sub={`Unrealised ${signed(s.pnl)}`}
          />
          <Fact
            k="Leverage"
            v={`${s.leverage.toFixed(2)}×`}
            sub={
              s.liqPx
                ? `Liquidated only if ${t} reaches ${usd(s.liqPx, 2)}, ${s.mark > 0 ? `+${Math.round((s.liqPx / s.mark - 1) * 100)}% from here` : "far above today"}`
                : "No liquidation price"
            }
          />
          <Fact
            k="Funding"
            v={signed(s.funding)}
            sub="Received (+) or paid (−) since it opened"
          />
        </div>
      ) : (
        <p className="dim" style={{ fontSize: 13, margin: "12px 0 0" }}>
          {loading
            ? "Reading Hyperliquid…"
            : v.token
              ? `No open short on xyz:${t} right now. It opens once the seed is in and money reaches Hyperliquid.`
              : `${v.symbol} opens its short on Hyperliquid's xyz:${t} market once it's seeded.`}
        </p>
      )}
      <p
        className="dim"
        style={{ fontSize: 12, margin: "10px 0 0", lineHeight: 1.5 }}
      >
        The token keeps about 10% of its money as cash on HyperEVM for sales,
        and shorts {t} with the rest, at about 1× and reset every day.
      </p>
    </section>
  );
}

/** The runner keeps the short between these, as a share of the token's value (runner/README.md:
 *  BAND_LOW_BPS 9000, BAND_HIGH_BPS 11100), and trades back to exactly 1× every day at the US close. */
const BAND = { low: 0.9, target: 1, high: 1.11 };

/** Where the hedge sits now against its 1× target and the band the runner keeps it in: like a
 *  liquidity pool's range, so anyone can watch it drift and get pulled back. */
function LeverageBand({ v, s }: { v: ITokenView; s: Short | null }) {
  const t = v.stock.ticker;
  if (!s)
    return (
      <p className="dim" style={{ fontSize: 13, margin: "16px 0 0" }}>
        The band shows once {v.symbol} has a short open on Hyperliquid.
      </p>
    );
  const lo = 0.8;
  const hi = 1.3;
  const pos = (x: number) =>
    `${(Math.min(Math.max((x - lo) / (hi - lo), 0), 1) * 100).toFixed(2)}%`;
  const inBand = s.leverage >= BAND.low && s.leverage <= BAND.high;
  // How far the stock can move before the short leaves the band: a short's leverage moves with the
  // stock (up when it rises), so this is the stock move that would carry it to each edge.
  const toEdge = (edge: number) => {
    const L = s.leverage;
    if (L <= 0) return 0;
    // leverage after a stock move m: L(1+m) / (1 - L m)  =>  m = (edge - L) / (L (1 + edge))
    return ((edge - L) / (L * (1 + edge))) * 100;
  };
  return (
    <div className="lev-band">
      <div className="lev-track" aria-hidden>
        <div
          className="lev-range"
          style={{
            left: pos(BAND.low),
            width: `calc(${pos(BAND.high)} - ${pos(BAND.low)})`,
          }}
        />
        <div className="lev-target" style={{ left: pos(BAND.target) }} />
        <div
          className={`lev-now ${inBand ? "" : "out"}`}
          style={{ left: pos(s.leverage) }}
        />
      </div>
      <div className="lev-scale mono dim" aria-hidden>
        <span style={{ left: pos(BAND.low) }}>{BAND.low.toFixed(2)}×</span>
        <span style={{ left: pos(BAND.target) }}>1.00×</span>
        <span style={{ left: pos(BAND.high) }}>{BAND.high.toFixed(2)}×</span>
      </div>
      <div className="facts" style={{ marginTop: 26 }}>
        <Fact
          k="Now"
          v={`${s.leverage.toFixed(3)}×`}
          sub={
            inBand
              ? "Inside the band"
              : "Outside the band: the runner is trading it back"
          }
        />
        <Fact
          k="Band"
          v={`${BAND.low.toFixed(2)}× to ${BAND.high.toFixed(2)}×`}
          sub="Back to 1.00× every day at the US close"
        />
        <Fact
          k="Room"
          v={`${t} ${toEdge(BAND.high) >= 0 ? "+" : "−"}${Math.abs(toEdge(BAND.high)).toFixed(1)}% / ${toEdge(BAND.low) >= 0 ? "+" : "−"}${Math.abs(toEdge(BAND.low)).toFixed(1)}%`}
          sub="The move that would reach the top or bottom edge"
        />
      </div>
      <p
        className="dim"
        style={{ fontSize: 12, margin: "12px 0 0", lineHeight: 1.5 }}
      >
        Leverage here is the short's size, {usd(s.notional, 2)}, over everything{" "}
        {v.symbol} holds, {usd(s.notional / (s.leverage || 1), 2)}. When {t}{" "}
        rises the short grows against it and the dot moves right; when {t} falls
        it moves left. If it leaves the shaded band, the runner trades the short
        back toward 1×.
      </p>
    </div>
  );
}

/** One point on the tracking chart: the token's value and where exact −1× says it should be. */
interface TrackPt {
  x: number; //      time (or day number for an example)
  token: number; //  the token's value per share
  target: number; // the stock, inverted, from the same start
}

/** The token's record against the stock inverted. A live token draws its checkpoints (read from
 *  the chain) and now; −1× compounds at each checkpoint, as the token's own daily reset does. */
function useTrack(v: ITokenView): TrackPt[] {
  const [rec, setRec] = useState<TrackPoint[]>([]);
  const token = v.token;
  useEffect(() => {
    if (v.example || !token) return;
    let on = true;
    const read = () => readTrackRecord(token).then((r) => on && setRec(r), () => {});
    read();
    const id = poll(read, 60_000);
    return () => {
      on = false;
      clearInterval(id);
    };
  }, [token, v.example]);
  if (v.example) return v.history.map((h, i) => ({ x: i, token: h, target: v.ideal[i] ?? h }));
  const pts = rec;
  if (pts.length < 2) return [];
  const out: TrackPt[] = [{ x: pts[0].at, token: pts[0].nav, target: pts[0].nav }];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[i - 1].target;
    out.push({ x: pts[i].at, token: pts[i].nav, target: prev * (1 - (pts[i].px / pts[i - 1].px - 1)) });
  }
  return out;
}

/** Two lines on one scale and one time axis: the token (dotted) and the stock inverted (solid). */
function TrackChart({ pts }: { pts: TrackPt[] }) {
  const all = pts.flatMap((p) => [p.token, p.target]);
  let min = Math.min(...all);
  let max = Math.max(...all);
  // a flat record still gets a little room, so a tiny gap isn't blown up to the full height
  const pad = Math.max((max - min) * 0.15, ((max + min) / 2) * 0.002);
  min -= pad;
  max += pad;
  const W = 760;
  const H = 220;
  const x0 = pts[0].x;
  const span = pts[pts.length - 1].x - x0 || 1;
  const X = (x: number) => (((x - x0) / span) * W).toFixed(1);
  const Y = (y: number) => (H - ((y - min) / (max - min || 1)) * (H - 4) - 2).toFixed(1);
  const line = (k: "token" | "target") => pts.map((p) => `${X(p.x)},${Y(p[k])}`).join(" ");
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      style={{ display: "block", width: "100%", height: H }}
      aria-hidden
    >
      <polyline
        points={line("target")}
        fill="none"
        stroke="var(--text-2)"
        strokeWidth={1.6}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <polyline
        points={line("token")}
        fill="none"
        stroke="var(--accent)"
        strokeWidth={2.2}
        strokeDasharray="2 4"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function ITokenTrade({ v }: { v: ITokenView }) {
  const w = useWallet();
  // Buy and sell only once the seed has filled; until then the panel is the seed itself.
  if (v.live && HYPER && v.live.status !== "seeding")
    return (
      <ITokenPanel t={v.live} me={w.address} onDone={() => refreshITokens()} />
    );
  // Seeded but not read yet (no saved reading in this browser): wait for the read rather than show
  // the seed panel of a token that is already trading.
  if (v.status === "loading" || (!v.live && v.seed?.status === "seeded"))
    return (
      <div className="plate plate-lit" style={{ padding: 22 }}>
        <p className="dim" style={{ fontSize: 13.5, margin: 0 }}>
          Reading {v.symbol} from {HYPER?.name ?? "the chain"}…
        </p>
      </div>
    );
  return (
    <div className="tok-cta">
      {v.status === "seeding" && v.seed ? (
        <div className="plate plate-lit" style={{ padding: 22 }}>
          <div className="eyebrow" style={{ marginBottom: 14 }}>
            Seeding <span className="nocase">{v.symbol}</span>
          </div>
          <SeedBar seed={v.seed} />
          <SeedActions
            seed={v.seed}
            me={w.address ?? undefined}
            onDone={() => refreshITokens()}
          />
          <p
            className="dim"
            style={{ fontSize: 12.5, margin: "14px 0 0", lineHeight: 1.5 }}
          >
            {v.symbol} opens once its $200 seed is full. Everyone who seeds gets
            in at the same price, and if it isn't full in 7 days, everyone is
            refunded.
          </p>
        </div>
      ) : (
        <div className="plate plate-lit" style={{ padding: 22 }}>
          <div className="eyebrow" style={{ marginBottom: 10 }}>
            <span className="nocase">{v.symbol}</span> isn't seeded yet
          </div>
          <p
            className="muted"
            style={{ fontSize: 13.5, margin: "0 0 16px", lineHeight: 1.5 }}
          >
            It opens once $200 is seeded. Everyone who seeds gets in at the same
            price, and if it isn't full in 7 days, everyone is refunded.
          </p>
          {v.token ? (
            <a
              className="btn btn-lime"
              href="#/markets/seeding"
              style={{ width: "100%" }}
            >
              Start seeding {v.symbol}
            </a>
          ) : (
            <button className="btn btn-lime" disabled style={{ width: "100%" }}>
              {v.example
                ? `Seeding opens when ${CURRENT.short} goes live`
                : `Start seeding ${v.symbol}`}
            </button>
          )}
          {v.example && (
            <p
              className="dim"
              style={{ fontSize: 12, margin: "12px 0 0", lineHeight: 1.5 }}
            >
              The numbers here are an example built from {v.stock.ticker}'s last
              30 days.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** An iToken's lower section: the baskets that hold it beside everything that has happened to it,
 *  on HyperEVM and on Hyperliquid. */
function BasketsAndActivity({ t, v }: { t: string; v: ITokenView }) {
  const rows = BASKETS.filter((b) => b.parts.some((p) => p.t === t));
  const [tab, setTab] = useState<"txs" | "baskets">("txs");
  const key = `activity-view:${v.token!.toLowerCase()}`;
  const [txs, setTxs] = useState<TokenTx[] | null>(() =>
    readCache<TokenTx[]>(key),
  );
  const [complete, setComplete] = useState(true);
  useEffect(() => {
    let on = true;
    const read = () =>
      readTokenActivity(v.token!, `xyz:${v.stock.ticker}`)
        .then((x) => {
          if (!on) return;
          writeCache(key, x.txs.slice(0, 100));
          setTxs(x.txs);
          setComplete(x.complete);
        })
        .catch(() => on && setTxs((p) => p ?? []));
    read();
    const id = poll(read, 60_000); // log scans are the RPC's most limited call
    return () => {
      on = false;
      clearInterval(id);
    };
  }, [v.token, v.stock.ticker, key]);
  const when = (at: number) =>
    at
      ? new Date(at * 1000).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "—";
  const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
  return (
    <section style={{ marginTop: 88 }}>
      <div
        className="tok-views tok-views-lg"
        role="tablist"
        aria-label={`${t} below`}
      >
        <button
          role="tab"
          aria-selected={tab === "txs"}
          className={tab === "txs" ? "on" : undefined}
          onClick={() => setTab("txs")}
        >
          Transactions
        </button>
        <button
          role="tab"
          aria-selected={tab === "baskets"}
          className={tab === "baskets" ? "on" : undefined}
          onClick={() => setTab("baskets")}
        >
          In {rows.length} basket{rows.length === 1 ? "" : "s"}
        </button>
      </div>
      <div style={{ marginTop: 24 }}>
        {tab === "baskets" ? (
          rows.length ? (
            <BasketTable rows={rows} compact />
          ) : (
            <p className="dim" style={{ fontSize: 13 }}>
              No basket holds {t} yet.
            </p>
          )
        ) : txs === null ? (
          <p className="dim" style={{ fontSize: 13 }}>
            Reading {t}'s history…
          </p>
        ) : txs.length === 0 ? (
          <p className="dim" style={{ fontSize: 13 }}>
            Nothing has happened to {t} yet.
          </p>
        ) : (
          <>
            <table className="table tx-tbl">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What</th>
                  <th className="r">Amount</th>
                  <th className="r hide-md">Where</th>
                </tr>
              </thead>
              <tbody>
                {txs.slice(0, 40).map((x, i) => (
                  <tr key={`${x.hash ?? x.kind}-${x.at}-${i}`}>
                    <td className="mono dim">{when(x.at)}</td>
                    <td>
                      {x.text}
                      {x.who && (
                        <span className="dim mono"> · {short(x.who)}</span>
                      )}
                    </td>
                    <td className="r mono">
                      {x.usd !== null ? usd(x.usd, 2) : "—"}
                    </td>
                    <td className="r dim hide-md">
                      {x.hash && HYPER?.explorer ? (
                        <a
                          href={`${HYPER.explorer}/tx/${x.hash}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          HyperEVM
                        </a>
                      ) : x.hash ? (
                        "HyperEVM"
                      ) : (
                        "Hyperliquid"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!complete && (
              <p className="dim" style={{ fontSize: 12, marginTop: 10 }}>
                Older HyperEVM activity is still loading: the public RPC allows
                only a few reads a minute.
              </p>
            )}
          </>
        )}
      </div>
    </section>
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
