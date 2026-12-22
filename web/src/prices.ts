// Live stock prices and their real history, read straight from the Chainlink feeds (Robinhood Chain
// and Base). Each feed keeps every round on chain, about 50 a day, so 30 days of prices for all listed
// stocks is a handful of batched reads (Multicall3) when the app loads. No indexer.
//
// Fills in each stock's price, its real 24h change and a 30-day daily-close history, then tells the
// app to re-render. Elysium has no feeds yet: its stocks keep the snapshot price and demo history.
import { useSyncExternalStore } from "react";
import { parseAbi, type Address } from "viem";
import rh from "../../markets/robinhood.json";
import bs from "../../markets/base.json";
import { CURRENT, DEPLOYMENT, IS_TESTNET, LOCAL_FORK } from "./chains";
import { STOCKS } from "./data";
import { adapterAbi, client } from "./onchain";
import { poll } from "./rpc";
import { revalueBaskets } from "./baskets";

const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 id) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);

const DAYS = 30;
const STEP = 25; //   sample every 25th round (about twice a day)
const SAMPLES = 70; // enough to reach back 30 days at ~50 rounds a day
const FINE = 60; //    the most recent rounds, read one by one

type Row = { symbol: string; feed?: string | null; listed?: boolean };
const FEEDS: Record<string, Address> = Object.fromEntries(
  (CURRENT.key === "robinhood" ? (rh.tokens as Row[]) : CURRENT.key === "base" ? (bs.tokens as Row[]) : [])
    .filter((t) => t.listed && t.feed)
    .map((t) => [CURRENT.key === "base" ? t.symbol.replace(/c$/, "") : t.symbol, t.feed as Address]),
);

type Status = { loading: boolean; live: boolean; version: number; at: number | null; stale?: boolean };
let status: Status = { loading: Object.keys(FEEDS).length > 0 && !LOCAL_FORK, live: false, version: 0, at: null };
const subs = new Set<() => void>();
const set = (p: Partial<Status>) => {
  status = { ...status, ...p };
  subs.forEach((f) => f());
};
export const usePriceStatus = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => status,
  );

/** Daily closes, oldest first, for the last DAYS days: the last sample at or before each day's end (UTC). */
function dailyCloses(samples: { t: number; px: number }[], now: number): number[] {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const out: number[] = [];
  const dayEnd = (d: number) => Math.floor(now / 86_400) * 86_400 - d * 86_400 + 86_399;
  for (let d = DAYS - 1; d >= 0; d--) {
    const end = d === 0 ? now : dayEnd(d);
    let px: number | null = null;
    for (const s of sorted) if (s.t <= end) px = s.px;
    if (px !== null) out.push(px);
  }
  return out;
}

async function load() {
  const tickers = Object.keys(FEEDS).filter((t) => STOCKS[t]);
  if (!tickers.length) return;
  try {
    const latest = await client.multicall({ contracts: tickers.map((t) => ({ address: FEEDS[t], abi: feedAbi, functionName: "latestRoundData" as const })), allowFailure: true, batchSize: 64_000 });
    const decs = await client.multicall({ contracts: tickers.map((t) => ({ address: FEEDS[t], abi: feedAbi, functionName: "decimals" as const })), allowFailure: true, batchSize: 64_000 });
    // rounds to sample per feed: back from the latest within its current phase
    const plan: { i: number; id: bigint }[] = [];
    tickers.forEach((_, i) => {
      const l = latest[i];
      if (l.status !== "success") return;
      const id = l.result[0];
      const phase = id >> 64n;
      const agg = id & ((1n << 64n) - 1n);
      // every one of the last FINE rounds (for an exact 24h change, across weekends and holidays),
      // then every STEP-th round back to ~30 days (for the daily closes)
      const backs = [...Array(FINE).keys()].map((k) => k + 1).concat([...Array(SAMPLES).keys()].map((k) => (k + 1) * STEP).filter((b) => b > FINE));
      for (const b of backs) {
        if (agg <= BigInt(b)) break;
        plan.push({ i, id: (phase << 64n) | (agg - BigInt(b)) });
      }
    });
    const rounds = await client.multicall({ contracts: plan.map((p) => ({ address: FEEDS[tickers[p.i]], abi: feedAbi, functionName: "getRoundData" as const, args: [p.id] })), allowFailure: true, batchSize: 64_000 });
    const now = Math.floor(Date.now() / 1000);
    tickers.forEach((t, i) => {
      const l = latest[i];
      const d = decs[i];
      if (l.status !== "success" || d.status !== "success") return;
      const scale = 10 ** d.result;
      const samples = [{ t: Number(l.result[3]), px: Number(l.result[1]) / scale }];
      plan.forEach((p, j) => {
        const r = rounds[j];
        if (p.i === i && r.status === "success" && r.result[1] > 0n) samples.push({ t: Number(r.result[3]), px: Number(r.result[1]) / scale });
      });
      const s = STOCKS[t];
      s.price = samples[0].px;
      // the price about a day before the latest update (feeds pause over weekends: compare like for like)
      const dayAgo = samples[0].t - 86_400;
      const prev = samples.filter((x) => x.t <= dayAgo).sort((a, b) => b.t - a.t)[0];
      if (prev) s.change24h = (s.price / prev.px - 1) * 100;
      s.history = dailyCloses(samples, now);
      s.live = true;
    });
    set({ loading: false, live: true, version: status.version + 1, at: Date.now() });
    revalueBaskets();
  } catch (e) {
    console.warn("live prices unavailable:", (e as Error).message ?? e);
    set({ loading: false });
  }
}

// not on a local fork: a fork fetches each historical round from mainnet one by one, which stalls it
if (Object.keys(FEEDS).length && !LOCAL_FORK) void load();

/** HyperEVM testnet has no Chainlink feeds: read each stock's price from the adapter the contracts
 *  themselves use (Hyperliquid's oracle through the precompile), every minute, so the page shows the
 *  prices the contracts act on and when they were read. */
async function loadAdapter() {
  const dep = DEPLOYMENT;
  if (!dep?.adapter) return;
  const list = Object.values(STOCKS);
  const got = await Promise.all(list.map((s) => client.readContract({ address: dep.adapter!, abi: adapterAbi, functionName: "priceOf", args: [s.token] }).catch(() => null)));
  // The adapter returns its last price with ok = false when the oracle stops moving (testnet's often
  // does): show that price and when it was read, and say the prices aren't moving.
  let any = false;
  let fresh = false;
  got.forEach((r, i) => {
    if (r && r[0] > 0n) {
      list[i].price = Number(r[0]) / 1e18;
      any = true;
      if (r[1]) {
        list[i].live = true;
        fresh = true;
      }
    }
  });
  if (!any) return;
  set({ loading: false, live: fresh, version: status.version + 1, at: Date.now(), stale: !fresh });
  revalueBaskets();
}
if (IS_TESTNET && DEPLOYMENT?.adapter && !LOCAL_FORK) {
  void loadAdapter();
  poll(() => void loadAdapter(), 60_000);
}
