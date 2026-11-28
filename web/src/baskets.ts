// Live baskets: on a chain with a deployment, every basket the factory has made, read from the chain
// and turned into the same shape the pages already draw. The pages read the shared BASKETS list; App
// subscribes here, so a reload of the list re-renders every page.
import { useSyncExternalStore } from "react";
import { BASKETS, STOCKS, stockByToken, type Basket } from "./data";
import { DEPLOYMENT } from "./chains";
import { readAllBaskets, type LiveBasket } from "./onchain";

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

/** A live basket in the pages' shape. Its price is its NAV per share at today's stock prices. */
function toBasket(l: LiveBasket): Basket {
  const parts = l.tokens.map((t, i) => ({ t: stockByToken(t)?.ticker ?? `${t.slice(0, 6)}…`, w: l.weightsBps[i] / 100 }));
  const value = l.tokens.reduce((s, t, i) => {
    const st = stockByToken(t);
    return st ? s + (Number(l.holdings[i]) / 10 ** st.decimals) * st.price : s;
  }, 0);
  const supply = Number(l.supply) / 1e18;
  const nav = supply ? value / supply : 0;
  // NAV history: a Rider's holdings per share never change, so its past NAV is those holdings at each
  // day's closing prices (real ones, from the feeds, once prices.ts has loaded them)
  const qty = l.tokens.map((t, i) => {
    const st = stockByToken(t);
    return st && supply ? Number(l.holdings[i]) / 10 ** st.decimals / supply : 0;
  });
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

/** Re-value the live baskets from the latest stock prices (after prices.ts loads), no chain reads. */
export function revalueBaskets() {
  if (!LIVE.size) return;
  const shown = [...LIVE.values()].map(toBasket).filter((b) => b.parts.every((p) => STOCKS[p.t]));
  BASKETS.splice(0, BASKETS.length, ...shown);
  set({ version: status.version + 1 });
}

export async function reloadBaskets() {
  if (!DEPLOYMENT) return;
  set({ loading: true, error: null });
  try {
    const live = await readAllBaskets();
    LIVE.clear();
    for (const l of live) LIVE.set(l.address.toLowerCase(), l);
    // only baskets whose stocks this app lists (a delisted stock's basket still redeems on chain)
    const shown = live.map(toBasket).filter((b) => b.parts.every((p) => STOCKS[p.t]));
    BASKETS.splice(0, BASKETS.length, ...shown);
    set({ loading: false, version: status.version + 1 });
  } catch (e) {
    set({ loading: false, error: (e as Error).message ?? String(e) });
  }
}

if (DEPLOYMENT) void reloadBaskets();
