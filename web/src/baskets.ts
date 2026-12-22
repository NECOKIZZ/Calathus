// Live baskets: on a chain with a deployment, every basket the factory has made, read from the chain
// and turned into the same shape the pages already draw. The pages read the shared BASKETS list; App
// subscribes here, so a reload of the list re-renders every page.
import { useSyncExternalStore } from "react";
import { BASKETS, stockByToken, type Basket } from "./data";
import { DEPLOYMENT } from "./chains";
import { INVERSE_LEGS, loadRouterFee, readAllBaskets, readInversePrices, type LiveBasket } from "./onchain";
import { reasonOf } from "./errors";
import { STOCK_SIDES, readBook } from "./outcomes";
import { isRateLimit, retryRateLimit } from "./rpc";

type Status = { loading: boolean; error: string | null; version: number };
let status: Status = { loading: !!DEPLOYMENT, error: null, version: 0 };
const subs = new Set<() => void>();
const set = (p: Partial<Status>) => {
  status = { ...status, ...p };
  subs.forEach((f) => f());
};
export const useBasketStatus = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => status,
  );

/** Raw on-chain state, by vault address, for the mint and redeem panels. */
export const LIVE = new Map<string, LiveBasket>();

/** Each i token's NAV per share in dollars, read from the chain's price adapter (the same price the
 *  router and the factory use). Filled on every reload; an i token missing here can't be valued. */
export const I_PRICES = new Map<string, number>();

/** Each listed outcome token's bid on Hyperliquid in dollars a share: what a basket's slice of it is
 *  worth (the same bid the vault's price check uses). */
export const O_PRICES = new Map<string, number>();
const OUT_SIDES = new Map(STOCK_SIDES.map((v) => [v.address.toLowerCase(), v]));

async function readOutcomePrices(tokens: string[]) {
  const sides = [...new Set(tokens.map((t) => t.toLowerCase()))].map((t) => OUT_SIDES.get(t)).filter((v) => !!v);
  const got = await Promise.all(sides.map((v) => readBook(v!).then((b) => [v!.address.toLowerCase(), b?.bid ?? null] as const)));
  return new Map(got.filter(([, px]) => px != null) as [string, number][]);
}

/** What the pages need to know about one leg: a listed stock, one of this chain's i tokens, or an
 *  outcome token (yNVDA150-31DEC). */
export function legOf(token: string): { ticker: string; symbol: string; decimals: number; price: number } | null {
  const st = stockByToken(token);
  if (st) return { ticker: st.ticker, symbol: st.symbol, decimals: st.decimals, price: st.price };
  const inv = INVERSE_LEGS.get(token.toLowerCase());
  const px = I_PRICES.get(token.toLowerCase());
  if (inv && px) return { ticker: inv.symbol, symbol: inv.symbol, decimals: 18, price: px };
  const out = OUT_SIDES.get(token.toLowerCase());
  const opx = O_PRICES.get(token.toLowerCase());
  return out && opx != null ? { ticker: out.symbol, symbol: out.symbol, decimals: 6, price: opx } : null;
}

/** A live basket in the pages' shape. Its price is its NAV per share at today's prices: the stocks'
 *  from the feeds, an i token's from its own NAV on chain. */
function toBasket(l: LiveBasket): Basket {
  const parts = l.tokens.map((t, i) => ({ t: legOf(t)?.ticker ?? `${t.slice(0, 6)}…`, w: l.weightsBps[i] / 100 }));
  const value = l.tokens.reduce((s, t, i) => {
    const leg = legOf(t);
    return leg ? s + (Number(l.holdings[i]) / 10 ** leg.decimals) * leg.price : s;
  }, 0);
  const supply = Number(l.supply) / 1e18;
  const nav = supply ? value / supply : 0;
  // NAV history: a Rider's holdings per share never change, so its past NAV is those holdings at each
  // day's closing prices (real ones, from the feeds, once prices.ts has loaded them)
  const qty = l.tokens.map((t, i) => {
    const st = stockByToken(t);
    return st && supply ? Number(l.holdings[i]) / 10 ** st.decimals / supply : 0;
  });
  // an i token has no daily closes here, so a basket holding one shows a flat line until it has its own
  const hists = l.tokens.map((t) => stockByToken(t)?.history ?? null);
  const days = hists.every((h) => h && h.length > 1) ? Math.min(...hists.map((h) => h!.length)) : 0;
  const history = days ? Array.from({ length: days }, (_, d) => hists.reduce((sum, h, i) => sum + qty[i] * h![h!.length - days + d], 0)) : [nav, nav];
  const change24h = days > 1 ? (history[days - 1] / history[days - 2] - 1) * 100 : 0;
  return {
    id: l.address.toLowerCase(),
    address: l.address,
    supply,
    name: l.name,
    symbol: l.symbol,
    creator: `${l.creator.slice(0, 6)}…${l.creator.slice(-4)}`,
    mode: "Rider",
    thesis: l.thesis,
    parts,
    price: nav,
    change24h,
    week: [0, 0, 0, 0, 0, 0, 0],
    history,
    staked: 0,
    holders: 0,
  };
}

/** Shown when every leg is a listed stock or one of this chain's i tokens with a price (a delisted
 *  stock's basket still redeems on chain, it just isn't listed here). */
const shownOf = (live: LiveBasket[]) => live.filter((l) => l.tokens.every((t) => legOf(t))).map(toBasket);

/** Re-value the live baskets from the latest stock prices (after prices.ts loads), no chain reads. */
export function revalueBaskets() {
  if (!LIVE.size) return;
  const shown = shownOf([...LIVE.values()]);
  BASKETS.splice(0, BASKETS.length, ...shown);
  set({ version: status.version + 1 });
}

let again: ReturnType<typeof setTimeout> | null = null;

export async function reloadBaskets() {
  if (!DEPLOYMENT) return;
  set({ loading: true, error: null });
  try {
    // the public RPC refuses bursts by IP: wait and try again rather than show no baskets
    const [live, iPrices] = await retryRateLimit(() => Promise.all([readAllBaskets(), readInversePrices(), loadRouterFee().catch(() => {})]), [2000, 4000, 8000, 15000]);
    LIVE.clear();
    for (const l of live) LIVE.set(l.address.toLowerCase(), l);
    I_PRICES.clear();
    for (const [t, px] of iPrices) I_PRICES.set(t, px);
    const oPrices = await readOutcomePrices(live.flatMap((l) => l.tokens)).catch(() => new Map<string, number>());
    O_PRICES.clear();
    for (const [t, px] of oPrices) O_PRICES.set(t, px);
    const shown = shownOf(live);
    BASKETS.splice(0, BASKETS.length, ...shown);
    set({ loading: false, version: status.version + 1 });
  } catch (e) {
    set({ loading: false, error: reasonOf(e) });
    // still refused: try again in half a minute, so the list fills in without a reload
    if (isRateLimit(e) && !again)
      again = setTimeout(() => {
        again = null;
        void reloadBaskets();
      }, 30_000);
  }
}

if (DEPLOYMENT) void reloadBaskets();
