// App data for the chain being shown (chains.ts): its listed stocks with real prices from the latest
// market scan (`npm run markets` in the repo root refreshes markets/*.json). Baskets come from the
// chain's factory once it's deployed (baskets.ts); until then, and for the League and history charts,
// they are demo data.
import rh from "../../markets/robinhood.json";
import bs from "../../markets/base.json";
import hl from "../../markets/hyperliquid-spot.json";
import ely from "../../markets/elysium.json";
import { CURRENT, DEPLOYMENT, IS_TESTNET } from "./chains";

const logoFiles = import.meta.glob("./assets/logos/*.png", { eager: true, import: "default" }) as Record<string, string>;
export const logoOf = (ticker: string): string | undefined => logoFiles[`./assets/logos/${ticker}.png`];

export interface Stock {
  ticker: string; //       the company's own ticker (NVDA), whatever the token is called on this chain
  name: string;
  kind: "stock" | "etf";
  price: number;
  token: `0x${string}`; // the stock token's address on this chain
  symbol: string; //       the token's own symbol (NVDA, NVDAc, wNVDAx, EQTSLA)
  decimals: number;
  issuer: string;
  change24h: number; //    %, demo
  liquidityUsd: number; // DexScreener pool liquidity, or the thinner side of a Hyperliquid book within 2%
  liquidityRank: number; // 1 = most liquid; at most the top 20 are listed
  history?: number[]; //   30 daily closes from the chain's price feed (prices.ts), once loaded
  live?: boolean; //       price and change are live from the feed, not the build's snapshot
}

// deterministic pseudo-random numbers so demo charts don't jump between renders
export function seeded(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 1_000_000) / 1_000_000;
  };
}

const NAMES: Record<string, string> = {
  AAPL: "Apple",
  SKHY: "SK hynix",
  SPCX: "SpaceX",
  SNDK: "SanDisk",
  MU: "Micron Technology",
  NVDA: "NVIDIA",
  MSFT: "Microsoft",
  GOOGL: "Alphabet",
  AMZN: "Amazon",
  META: "Meta Platforms",
  TSLA: "Tesla",
  SPY: "SPDR S&P 500 ETF",
  QQQ: "Invesco QQQ (Nasdaq-100)",
};
const FUNDS = new Set(["SPY", "QQQ", "USO"]);
const clean = (n: string) => n.replace(/\s*•\s*Robinhood Token$/i, "").trim();

type Row = Omit<Stock, "change24h">;

function robinhood(): Row[] {
  type R = { symbol: string; name: string; kind: string | null; token: string; price: number | null; listed?: boolean; liquidityUsd?: number; liquidityRank?: number };
  return (rh.tokens as R[])
    .filter((t) => t.listed && t.price)
    .map((t) => ({ ticker: t.symbol, name: clean(t.name), kind: t.kind === "etf" ? "etf" : "stock", price: t.price!, token: t.token as `0x${string}`, symbol: t.symbol, decimals: 18, issuer: "Robinhood", liquidityUsd: t.liquidityUsd ?? 0, liquidityRank: t.liquidityRank ?? 0 }));
}

function base(): Row[] {
  type R = { symbol: string; name: string; token: string; decimals: number; price: number | null; listed?: boolean; liquidityUsd?: number; liquidityRank?: number };
  return (bs.tokens as R[])
    .filter((t) => t.listed && t.price)
    .map((t) => {
      const ticker = t.symbol.replace(/c$/, "");
      return { ticker, name: NAMES[ticker] ?? t.name, kind: FUNDS.has(ticker) ? "etf" : "stock", price: t.price!, token: t.token as `0x${string}`, symbol: t.symbol, decimals: t.decimals, issuer: "Coinbase", liquidityUsd: t.liquidityUsd ?? 0, liquidityRank: t.liquidityRank ?? 0 };
    });
}

function elysium(): Row[] {
  type P = { token: string; underlying: string; issuer: string; bestBid: number | null; bestAsk: number | null; listed?: boolean; liquidityRank?: number; depthWithin2PctUsd: { bid: number; ask: number } };
  type E = { token: string; elysium: string; bridged: boolean; decimals: number; hyperEvmSymbol: string };
  const onEly = new Map((ely.tokens as E[]).map((e) => [e.token, e]));
  return (hl.pairs as P[])
    .filter((p) => p.listed && p.bestBid && p.bestAsk && onEly.get(p.token)?.bridged)
    .map((p) => {
      const e = onEly.get(p.token)!;
      return {
        ticker: p.underlying,
        name: NAMES[p.underlying] ?? p.underlying,
        kind: FUNDS.has(p.underlying) ? "etf" : "stock",
        price: (p.bestBid! + p.bestAsk!) / 2,
        token: e.elysium as `0x${string}`,
        symbol: e.hyperEvmSymbol ?? p.token,
        decimals: e.decimals,
        issuer: p.issuer.startsWith("xStocks") ? "xStocks" : p.issuer.startsWith("EQX") ? "EQX" : p.issuer,
        liquidityUsd: Math.min(p.depthWithin2PctUsd.bid, p.depthWithin2PctUsd.ask),
        liquidityRank: p.liquidityRank ?? 0,
      };
    });
}

/** Testnets: the stand-in test stocks the testnet deploy recorded, at the price it last read (live
 *  prices then come from the adapter, prices.ts). */
function testnet(): Row[] {
  return Object.entries(DEPLOYMENT?.markets ?? {}).map(([ticker, m], i) => ({
    ticker,
    name: `${NAMES[ticker] ?? ticker} (testnet)`,
    kind: FUNDS.has(ticker) ? "etf" : "stock",
    price: m.price ?? 0,
    token: m.token,
    symbol: m.symbol ?? `t${ticker}`,
    decimals: m.decimals ?? 18,
    issuer: "Testnet",
    liquidityUsd: m.routes?.[0]?.liquidityUsd ?? 0,
    liquidityRank: i,
  }));
}

const rows =
  CURRENT.key === "robinhood" ? robinhood() : CURRENT.key === "base" ? base() : IS_TESTNET ? testnet() : elysium();

export const STOCKS: Record<string, Stock> = Object.fromEntries(
  rows
    .sort((a, b) => a.liquidityRank - b.liquidityRank)
    .map((t) => {
      const r = seeded(t.ticker);
      return [t.ticker, { ...t, change24h: (r() - 0.42) * 6 } satisfies Stock];
    }),
);
export const stockByToken = (addr: string) => Object.values(STOCKS).find((s) => s.token.toLowerCase() === addr.toLowerCase());

export const PRICES_AT = (
  CURRENT.key === "robinhood" ? rh.generatedAt : CURRENT.key === "base" ? bs.generatedAt : IS_TESTNET ? (DEPLOYMENT?.pricesAt ?? hl.generatedAt) : hl.generatedAt
) as string;

export interface Basket {
  id: string;
  name: string;
  symbol: string;
  creator: string;
  mode: "Rider" | "Rebalancer";
  thesis: string; //                   the creator's case for the basket (on chain for live baskets)
  parts: { t: string; w: number }[]; // weights in %
  price: number; //                     per share, USD
  change24h: number;
  week: number[]; //                    daily % returns Mon..Sun so far this round
  history: number[]; //                 30 days of share prices (a live basket: just today, until there's history)
  address?: `0x${string}`; //           a live basket's vault
  supply?: number; //                   a live basket's shares outstanding
  staked: number; //                    USD staked in the League
  holders: number;
}

function makeBasket(b: Omit<Basket, "price" | "change24h" | "week" | "history">, drift: number): Basket {
  const r = seeded(b.id);
  const history: number[] = [];
  let p = 10;
  for (let i = 0; i < 30; i++) {
    p *= 1 + (r() - 0.5) * 0.035 + drift;
    history.push(p);
  }
  const week = [0, 1, 2, 3, 4].map(() => (r() - 0.45) * 2.4);
  const price = history[history.length - 1];
  return { ...b, price, change24h: (price / history[history.length - 2] - 1) * 100, week: [...week, 0, 0], history };
}

/** Every demo basket, whatever this chain lists (the landing page shows them all). */
export const ALL_DEMO_BASKETS: Basket[] = [
  makeBasket(
    {
      id: "ai-kings",
      name: "AI Kings",
      symbol: "AIK",
      creator: "kemi",
      mode: "Rider",
      thesis:
        "Whoever wins the AI race, they all buy from the same shops. NVIDIA and AMD sell the chips, TSMC makes them, and Microsoft rents them out by the hour. I'd rather own the shovel sellers than guess which miner strikes gold.",
      parts: [
        { t: "NVDA", w: 30 },
        { t: "MSFT", w: 25 },
        { t: "AMD", w: 25 },
        { t: "TSM", w: 20 },
      ],
      staked: 41_200,
      holders: 318,
    },
    0.004,
  ),
  makeBasket(
    {
      id: "core-four",
      name: "Core Four",
      symbol: "CORE4",
      creator: "tolu",
      mode: "Rider",
      thesis:
        "Most people should own the market and stop there. This is the market, the S&P 500 and the Nasdaq at 60%, with two names I believe in on top. If Tesla and NVIDIA disappoint, the index still carries you.",
      parts: [
        { t: "SPY", w: 40 },
        { t: "QQQ", w: 20 },
        { t: "TSLA", w: 20 },
        { t: "NVDA", w: 20 },
      ],
      staked: 22_850,
      holders: 204,
    },
    0.002,
  ),
  makeBasket(
    {
      id: "big-tech",
      name: "Big Tech",
      symbol: "BIGT",
      creator: "ada",
      mode: "Rider",
      thesis:
        "Four companies own how the world searches, shops, works and scrolls. Each is a toll booth with a moat. Equal weights, because I can't tell you which toll booth grows fastest, only that all four keep collecting.",
      parts: [
        { t: "MSFT", w: 25 },
        { t: "GOOGL", w: 25 },
        { t: "AMZN", w: 25 },
        { t: "META", w: 25 },
      ],
      staked: 30_400,
      holders: 266,
    },
    0.0025,
  ),
  makeBasket(
    {
      id: "chip-stack",
      name: "Chip Stack",
      symbol: "CHIPS",
      creator: "femi",
      mode: "Rider",
      thesis:
        "Every AI model runs on the same stack: a GPU designed by NVIDIA or AMD, fabbed by TSMC, fed by Micron's memory, with Intel fighting to be the second fab. Own the whole stack and you own the bottleneck, wherever it moves.",
      parts: [
        { t: "NVDA", w: 25 },
        { t: "TSM", w: 25 },
        { t: "MU", w: 20 },
        { t: "AMD", w: 15 },
        { t: "INTC", w: 15 },
      ],
      staked: 18_100,
      holders: 151,
    },
    0.005,
  ),
  makeBasket(
    {
      id: "frontier",
      name: "Frontier",
      symbol: "FRNT",
      creator: "zainab",
      mode: "Rider",
      thesis:
        "Four bets on the next decade's infrastructure: rockets and satellites, software that runs governments, the exchange crypto trades on, and the dollar it settles in. Volatile on purpose. Size it like a bet.",
      parts: [
        { t: "SPCX", w: 40 },
        { t: "PLTR", w: 25 },
        { t: "COIN", w: 20 },
        { t: "CRCL", w: 15 },
      ],
      staked: 9_700,
      holders: 97,
    },
    0.006,
  ),
  makeBasket(
    {
      id: "steady",
      name: "Steady",
      symbol: "STDY",
      creator: "bayo",
      mode: "Rider",
      thesis:
        "Half the S&P 500, a third the Nasdaq, and a slice of oil as a hedge for when inflation bites. Nothing clever. It's the basket you hold while you're busy living.",
      parts: [
        { t: "SPY", w: 50 },
        { t: "QQQ", w: 30 },
        { t: "USO", w: 20 },
      ],
      staked: 12_300,
      holders: 133,
    },
    0.001,
  ),
  makeBasket(
    {
      id: "memory",
      name: "Memory",
      symbol: "MEM",
      creator: "ife",
      mode: "Rider",
      thesis:
        "Every GPU is starved for memory. High-bandwidth memory is sold out years ahead, and only a few companies can make it. Own the two that do, plus the biggest buyer, and you own the bottleneck.",
      parts: [
        { t: "MU", w: 35 },
        { t: "SKHY", w: 35 },
        { t: "NVDA", w: 30 },
      ],
      staked: 8_400,
      holders: 71,
    },
    0.005,
  ),
  makeBasket(
    {
      id: "big-seven",
      name: "Big Seven",
      symbol: "BIG7",
      creator: "seyi",
      mode: "Rider",
      thesis:
        "Seven companies make up a third of the US market and most of its earnings growth. Instead of picking one, hold all seven at close to equal weights, so no single one decides your year.",
      parts: [
        { t: "AAPL", w: 15 },
        { t: "MSFT", w: 15 },
        { t: "GOOGL", w: 15 },
        { t: "AMZN", w: 15 },
        { t: "META", w: 15 },
        { t: "NVDA", w: 15 },
        { t: "TSLA", w: 10 },
      ],
      staked: 26_900,
      holders: 241,
    },
    0.003,
  ),
];
const DEMO_BASKETS = ALL_DEMO_BASKETS.filter((b) => b.parts.every((p) => STOCKS[p.t]));

/** The baskets the pages show. On a chain with a deployment this starts empty and is filled from the
 *  chain (baskets.ts); otherwise it holds the demo baskets above. */
export const BASKETS: Basket[] = DEPLOYMENT ? [] : DEMO_BASKETS;
export const PREVIEW = !DEPLOYMENT;

/** The two kinds of basket in the user's words. Wild (BasketVault.Mode.RIDER): holds the same
 *  quantities forever and lets the weights drift. Balanced (REBALANCER): kept at its weights. The
 *  factory refuses Balanced until its owner turns it on (rebalancerLive). */
export const MODE_LABEL: Record<Basket["mode"], string> = { Rider: "Wild", Rebalancer: "Balanced" };
export const MODE_NOTE: Record<Basket["mode"], string> = {
  Rider: "Holds the same stocks forever and lets the weights drift. Never trades.",
  Rebalancer: "Kept at its weights: the winners are trimmed and the laggards topped up.",
};

export const basketById = (id: string) => BASKETS.find((b) => b.id === id);
export const weekReturn = (b: Basket) => (b.week.reduce((m, r) => m * (1 + r / 100), 1) - 1) * 100;

export interface Contact {
  handle: string;
  address: string;
  color: string;
}

export const CONTACTS: Contact[] = [
  { handle: "tolu.rh", address: "0x7a3f…9c21", color: "#3e6b6e" },
  { handle: "ada.rh", address: "0x0b6e…77d0", color: "#86a85c" },
  { handle: "femi.rh", address: "0x2c41…e8a3", color: "#b8914c" },
  { handle: "zainab.rh", address: "0x91fd…1b07", color: "#6e5221" },
];

export const CHAIN = { name: CURRENT.name, dollar: CURRENT.dollar };

// ------------------------------------------------------------------ formatting
export function splitUsd(v: number): [string, string] {
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [i, d] = s.split(".");
  return [`${v < 0 ? "−" : ""}$${i}`, `.${d}`];
}

export const usd = (v: number, digits = 2) =>
  `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const pct = (v: number, digits = 2) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}%`;

export const shares = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 4 });

// ------------------------------------------------------------------ token vs what's inside
/** A basket token trades on its own. Its market price should track its NAV (the value of the stocks
 *  inside, per share). DEMO: the market series is simulated around the NAV until the token trades. */
export function tracking(b: Basket) {
  const r = seeded(b.id + ":market");
  let prem = 0;
  const nav = b.history;
  const market = nav.map((v) => {
    prem = prem * 0.55 + (r() - 0.5) * 0.007;
    return v * (1 + prem);
  });
  const diffs = market.map((m, i) => m / nav[i] - 1);
  const premiumNow = diffs[diffs.length - 1] * 100;
  const meanAbs = (diffs.reduce((s, d) => s + Math.abs(d), 0) / diffs.length) * 100;
  const maxAbs = Math.max(...diffs.map(Math.abs)) * 100;
  return { nav, market, premiumNow, meanAbs, maxAbs, score: Math.max(0, 100 - meanAbs * 10) };
}

/** 30 days of prices for a stock: the real daily closes from its feed once loaded (prices.ts);
 *  until then, or on a chain without feeds, a demo series ending at today's real price. */
export function stockHistory(t: string): number[] {
  const s = STOCKS[t];
  if (s.history && s.history.length > 1) return s.history;
  const r = seeded(t + ":hist");
  const out: number[] = [];
  let p = 1;
  for (let i = 0; i < 30; i++) {
    p *= 1 + (r() - 0.48) * 0.04;
    out.push(p);
  }
  const k = s.price / out[out.length - 1];
  return out.map((v) => v * k);
}

export const basketsWith = (t: string) => BASKETS.filter((b) => b.parts.some((p) => p.t === t));
