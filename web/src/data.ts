// App data. Stock prices are the real Chainlink snapshot in markets/robinhood.json (Robinhood Chain,
// `npm run markets` in the repo root refreshes it). Baskets, balances and history are demo data until
// the app is wired to the deployed contracts.
import rh from "../../markets/robinhood.json";

const logoFiles = import.meta.glob("./assets/logos/*.png", { eager: true, import: "default" }) as Record<string, string>;
export const logoOf = (ticker: string): string | undefined => logoFiles[`./assets/logos/${ticker}.png`];

export interface Stock {
  ticker: string;
  name: string;
  kind: "stock" | "etf";
  price: number;
  token: string;
  change24h: number; // %, demo
  liquidityUsd: number; // on-chain pool liquidity (DexScreener)
  liquidityRank: number; // 1 = most liquid; only the top 20 are listed
}

type RhRow = { symbol: string; name: string; kind: string | null; token: string; price: number | null; basketable: boolean; listed?: boolean; liquidityUsd?: number; liquidityRank?: number };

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

const cleanName = (n: string) => n.replace(/\s*•\s*Robinhood Token$/i, "").trim();

export const STOCKS: Record<string, Stock> = Object.fromEntries(
  (rh.tokens as RhRow[])
    // listed = basketable and among the chain's 20 most liquid stocks (scripts/markets.mjs)
    .filter((t) => t.listed && t.price)
    .sort((a, b) => (a.liquidityRank ?? 99) - (b.liquidityRank ?? 99))
    .map((t) => {
      const r = seeded(t.symbol);
      return [
        t.symbol,
        {
          ticker: t.symbol,
          name: cleanName(t.name),
          kind: t.kind === "etf" ? "etf" : "stock",
          price: t.price as number,
          token: t.token,
          change24h: (r() - 0.42) * 6,
          liquidityUsd: t.liquidityUsd ?? 0,
          liquidityRank: t.liquidityRank ?? 0,
        } satisfies Stock,
      ];
    }),
);

export const PRICES_AT = rh.generatedAt as string;

export interface Basket {
  id: string;
  name: string;
  symbol: string;
  creator: string;
  mode: "Rider" | "Rebalancer";
  blurb: string;
  parts: { t: string; w: number }[]; // weights in %
  price: number; //                     per share, USD
  change24h: number;
  week: number[]; //                    daily % returns Mon..Sun so far this round
  history: number[]; //                 30 days of share prices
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

export const BASKETS: Basket[] = [
  makeBasket(
    {
      id: "ai-kings",
      name: "AI Kings",
      symbol: "AIK",
      creator: "kemi",
      mode: "Rider",
      blurb: "The companies selling the picks and shovels of AI.",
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
      blurb: "The S&P 500, the Nasdaq, and two giants on top.",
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
      blurb: "Four platforms, equal weights.",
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
      blurb: "From the fab to the memory: the whole chip stack.",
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
      blurb: "Rockets, AI software and crypto rails. Bold, and it moves.",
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
      blurb: "Two index funds and a little oil. Sleeps well.",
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
].filter((b) => b.parts.every((p) => STOCKS[p.t]));

export const basketById = (id: string) => BASKETS.find((b) => b.id === id)!;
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

export const CHAIN = { name: "Robinhood Chain", dollar: "USDG", feeUsd: 0.01 };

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

/** DEMO: 30 days of prices for a stock token, ending at today's real Chainlink price. */
export function stockHistory(t: string): number[] {
  const s = STOCKS[t];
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
