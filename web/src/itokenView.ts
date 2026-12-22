// Every stock's iToken, as the pages show it: the stock card's back face and the flip side of each
// stock's page. One place joins what the chain says (HyperEVM's iTokens from itokens.ts, seeds from
// seeding.ts) with what a page needs to draw (a price, a 30-day line, how well it tracks −1× the stock).
//
// Live numbers come only from the chain. On a chain in preview, where no iToken is deployed, every
// stock gets an example iToken built from the stock's own 30 days: the same −1×, reset every day,
// marked `example` so the pages label it.
import { useSyncExternalStore } from "react";
import type { Address } from "viem";
import { DEPLOYMENT, IS_TESTNET } from "./chains";
import { PREVIEW, STOCKS, seeded, stockHistory, type Stock } from "./data";
import { HYPER, readITokens, type IToken, type ITokenStatus } from "./itokens";
import { readInverseSeeds, type Seed } from "./seeding";
import { readCache, writeCache } from "./cache";
import shortPerps from "../../markets/short-perps.json";
import { poll } from "./rpc";

// An iToken shorts the stock's perp on Hyperliquid, so only a stock with one can have an iToken
// (markets/short-perps.json, from `node scripts/short-markets.mjs`). SPY and QQQ have none today.
// On testnet only the iTokens actually deployed there count, so nothing else offers a flip side.
const SHORTABLE = new Set<string>(IS_TESTNET ? [] : shortPerps.perps);
/** Whether `t` (NVDA) can have an iToken: Hyperliquid has a short market for it, or one is deployed. */
export function hasIToken(t: string) {
  if (SHORTABLE.has(t)) return true;
  if (Object.values(DEPLOYMENT?.inverse ?? {}).some((v) => v.stock === t)) return true;
  return state.live.some((x) => x.stock === t);
}

/** Where an iToken stands, in the words the pages use. */
export type IStatus = ITokenStatus | "not-launched" | "loading";

export const I_STATUS: Record<IStatus, string> = {
  open: "Open",
  settling: "Settling, a few seconds",
  "buys-paused": "Buys paused, sales open",
  seeding: "Seeding",
  closed: "Closed",
  "not-launched": "Not launched yet",
  loading: "Reading the chain…",
};

export interface ITokenView {
  symbol: string; //          iNVDA
  stock: Stock;
  token: Address | null; //   its HyperEVM (or this chain's) contract, once deployed
  status: IStatus;
  price: number; //           dollars per share: the live NAV, or the example's
  priceSettling: boolean; //  the price is the last reading while money settles, not a tradable one
  change24h: number; //       −1× the stock's day, which is what the token is built to do
  history: number[]; //       30 days of share prices
  ideal: number[]; //         exactly −1× the stock each day, from the same start
  stockLine: number[]; //     the stock's own closes on the same scale, from the same start
  gapAvg: number | null; //   average daily miss against exact −1×, in %
  gapMax: number | null; //   the worst day's miss, in %
  example: boolean; //        true on a preview chain: made from the stock's moves, not read from a token
  live: IToken | null; //     the chain's own reading, for buying and selling
  seed: Seed | null; //       its $200 seed, while it fills
}

export const isIToken = (t: string) => /^i[A-Z0-9]+$/.test(t) && !!STOCKS[t.slice(1)] && hasIToken(t.slice(1));
export const iSymbol = (t: string) => `i${t}`;

/** Exactly −1× the stock each day, starting at `start`. */
function inverseOf(h: number[], start: number) {
  const out = [start];
  for (let i = 1; i < h.length; i++) out.push(out[i - 1] * (1 - (h[i] / h[i - 1] - 1)));
  return out;
}

/** The stock's closes rebased to start at `start`, so it can share the chart with its −1× line. */
const rebase = (h: number[], start: number) => (h.length && h[0] ? h.map((x) => (x / h[0]) * start) : []);

/** The example token: −1× each day plus a small daily miss, like the 19 Dec simulation's (a few
 *  hundredths of a percent, from fees and the daily reset landing a little off the close). */
function exampleOf(t: string) {
  const h = stockHistory(t);
  const ideal = inverseOf(h, 10);
  const r = seeded(t + ":inverse");
  const history = [ideal[0]];
  for (let i = 1; i < h.length; i++) {
    const day = -(h[i] / h[i - 1] - 1);
    history.push(history[i - 1] * (1 + day + (r() - 0.55) * 0.0012));
  }
  const gaps = history.slice(1).map((v, i) => Math.abs(v / history[i] - 1 - (ideal[i + 1] / ideal[i] - 1)) * 100);
  return { history, ideal, stockLine: rebase(h, ideal[0]), gapAvg: gaps.reduce((s, g) => s + g, 0) / gaps.length, gapMax: Math.max(...gaps) };
}

// ------------------------------------------------------------------ the store
type State = { live: IToken[]; seeds: Seed[]; loaded: boolean; version: number };
// Start from the last reading this browser saw, so cards and pages draw at once; the chain read
// below replaces it within a second or two.
const cached = readCache<{ live: IToken[]; seeds: Seed[] }>("itokens");
let state: State = { live: cached?.live ?? [], seeds: cached?.seeds ?? [], loaded: false, version: 0 };
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let me: Address | null = null;

async function load() {
  const [live, seeds] = await Promise.all([readITokens(me, state.live).catch(() => state.live), readInverseSeeds(me ?? undefined).catch(() => state.seeds)]);
  state = { live, seeds, loaded: true, version: state.version + 1 };
  // the wallet's own holdings stay out of the cache
  writeCache("itokens", { live: live.map((x) => ({ ...x, held: null, fresh: null })), seeds });
  subs.forEach((f) => f());
}

function subscribe(f: () => void) {
  subs.add(f);
  if (subs.size === 1) {
    load();
    // status and price move as money settles between HyperEVM and Hyperliquid
    if (HYPER || DEPLOYMENT?.inverse) timer = poll(load, 30_000);
  }
  return () => {
    subs.delete(f);
    if (subs.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Reload now, for the connected wallet (its holdings); after a trade, or when the wallet changes. */
export function refreshITokens(wallet?: Address | null) {
  if (wallet !== undefined) me = wallet;
  return load();
}

/** Re-render when the iTokens reload. */
export function useITokens() {
  useSyncExternalStore(subscribe, () => state.version);
  return state;
}

/** A stock's iToken as the pages show it. */
export function iTokenOf(t: string): ITokenView | null {
  const stock = STOCKS[t];
  if (!stock || !hasIToken(t)) return null;
  const symbol = iSymbol(t);
  const live = state.live.find((x) => x.stock === t || x.symbol === symbol) ?? null;
  const seed = state.seeds.find((s) => s.symbol === symbol) ?? null;
  const example = PREVIEW && !live;
  const ex = exampleOf(t);
  const change24h = -stock.change24h;

  if (example) {
    const status: IStatus = seed ? (seed.status === "seeded" ? "open" : "seeding") : "not-launched";
    return { symbol, stock, token: null, status, price: ex.history[ex.history.length - 1], priceSettling: false, change24h, ...ex, example: true, live: null, seed };
  }

  const fromDeployment = Object.entries(DEPLOYMENT?.inverse ?? {}).find(([sym, v]) => sym === symbol || v.stock === t);
  const token = live?.token ?? (fromDeployment?.[1].token as Address | undefined) ?? null;
  // Before the first read lands (and with nothing cached), a deployed token's state is unknown: say
  // so, rather than flashing "not launched" for a token that is live.
  const status: IStatus = live ? live.status : seed ? (seed.status === "seeded" ? "open" : "seeding") : token && !state.loaded ? "loading" : "not-launched";
  // A live token keeps showing its price while money settles (a few seconds after each move): the
  // card and page read "settling" rather than "not live yet". Trades still wait for a trusted price.
  const price = live?.navUsd ?? live?.lastNavUsd ?? null;
  const priceSettling = !!live && live.navUsd === null && price !== null;
  // No price history is kept on chain yet: the line is −1× the stock's closes, ending at today's NAV.
  const closes = stockHistory(t);
  const ideal = price ? inverseOf(closes, 1).map((v, _, a) => (v / a[a.length - 1]) * price) : [];
  const stockLine = ideal.length ? rebase(closes, ideal[0]) : [];
  // The token's own line starts at its first stored price; until then it's today's price alone.
  return { symbol, stock, token, status, price: price ?? 0, priceSettling, change24h, history: price ? [price] : [], ideal, stockLine, gapAvg: null, gapMax: null, example: false, live, seed };
}
