// The landing page's own market: made-up but realistic baskets, stock prices and iTokens, so its
// pictures of the app look full whatever chain the app is on. Only the landing page reads these
// (through the Showcase context); the app itself always shows the chain.
import { createContext, useContext } from "react";
import { ALL_DEMO_BASKETS, seeded, type Basket, type Stock } from "./data";

export const Showcase = createContext(false);
export const useShowcase = () => useContext(Showcase);

// ticker, name, price, 24h change %
const ROWS: [string, string, number, number][] = [
  ["NVDA", "NVIDIA", 186.42, 2.31],
  ["MSFT", "Microsoft", 512.6, 0.84],
  ["TSLA", "Tesla", 421.15, -3.12],
  ["GOOGL", "Alphabet", 302.4, 1.27],
  ["AMZN", "Amazon", 231.8, -0.62],
  ["META", "Meta Platforms", 688.3, 1.95],
  ["AAPL", "Apple", 271.9, 0.41],
  ["AMD", "Advanced Micro Devices", 214.7, 3.48],
  ["TSM", "Taiwan Semiconductor", 298.1, 1.12],
  ["SPY", "SPDR S&P 500 ETF", 684.2, 0.38],
  ["QQQ", "Invesco QQQ (Nasdaq-100)", 612.5, 0.55],
  ["MU", "Micron Technology", 168.3, 2.04],
  ["PLTR", "Palantir", 184.6, -1.45],
  ["COIN", "Coinbase", 312.8, 4.21],
  ["INTC", "Intel", 38.9, -0.87],
  ["CRCL", "Circle", 128.4, -2.36],
  ["SKHY", "SK hynix", 241.5, 1.68],
  ["SPCX", "SpaceX", 205.0, 0.92],
  ["USO", "United States Oil Fund", 74.3, -1.04],
];
const ETF = new Set(["SPY", "QQQ", "USO"]);

export const SHOW_STOCKS: Record<string, Stock> = Object.fromEntries(
  ROWS.map(([ticker, name, price, change24h], i) => [
    ticker,
    {
      ticker,
      name,
      kind: ETF.has(ticker) ? "etf" : "stock",
      price,
      change24h,
      token: "0x0000000000000000000000000000000000000000",
      symbol: ticker,
      decimals: 18,
      issuer: "",
      liquidityUsd: 0,
      liquidityRank: i + 1,
    } satisfies Stock,
  ]),
);
export const SHOW_TICKERS = ROWS.map((r) => r[0]);

export const SHOW_BASKETS: Basket[] = ALL_DEMO_BASKETS.filter((b) => b.parts.every((p) => SHOW_STOCKS[p.t]));

/** A landing-page basket's colour theme: its place in the list, or a steady pick from its id. */
export const showThemeIndex = (b: Basket) => {
  const i = SHOW_BASKETS.indexOf(b);
  return i >= 0 ? i : Math.floor(seeded(b.id)() * 1000);
};

/** A made-up iToken for the landing page: about $10 a share, moving opposite to its stock. */
export function showIToken(t: string) {
  const s = SHOW_STOCKS[t];
  if (!s) return null;
  return {
    symbol: `i${t}`,
    price: 9 + seeded(`i${t}`)() * 3,
    change24h: -s.change24h,
    priceSettling: false,
    status: "open" as const,
  };
}
