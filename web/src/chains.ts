// The three chains Calathus runs on. The visitor picks one with the network switcher; the choice is
// remembered on this browser, and switching reloads the app so every page reads that chain's stocks.
//
// Contract addresses come from deployments/<chain>.json in the repo root, written by the deploy
// scripts. A chain with no deployment runs in preview: real stock prices, demo baskets, no
// transactions. Building with VITE_LOCAL_FORK=1 points the app at a local fork (127.0.0.1:8545,
// `npx hardhat node --fork …`) and at deployments/<chain>.rehearsal.json, for end-to-end testing.

export type ChainKey = "robinhood" | "base" | "elysium";

export interface ChainInfo {
  key: ChainKey;
  name: string;
  short: string;
  id: number; //          the real chain id
  rpc: string;
  explorer: string; //   block explorer base URL; empty until verified
  gas: { name: string; symbol: string; decimals: 18 };
  dollar: string; //      the chain's dollar token
  priceSource: string;
}

export const CHAINS: Record<ChainKey, ChainInfo> = {
  robinhood: {
    key: "robinhood",
    name: "Robinhood Chain",
    short: "Robinhood",
    id: 4663,
    rpc: "https://rpc.mainnet.chain.robinhood.com",
    explorer: "", // not verified yet: see docs/OPEN.md
    gas: { name: "Ether", symbol: "ETH", decimals: 18 },
    dollar: "USDG",
    priceSource: "Chainlink",
  },
  base: {
    key: "base",
    name: "Base",
    short: "Base",
    id: 8453,
    rpc: "https://mainnet.base.org",
    explorer: "https://basescan.org",
    gas: { name: "Ether", symbol: "ETH", decimals: 18 },
    dollar: "USDC",
    priceSource: "Chainlink",
  },
  elysium: {
    key: "elysium",
    name: "Elysium",
    short: "Elysium",
    id: 99901,
    rpc: "https://rpc.elysium.kinetiq.xyz",
    explorer: "", // not verified yet: see docs/OPEN.md
    gas: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    dollar: "USDC",
    priceSource: "Hyperliquid",
  },
};

export const CHAIN_ORDER: ChainKey[] = ["robinhood", "base", "elysium"];

export const LOCAL_FORK = import.meta.env.VITE_LOCAL_FORK === "1";
export const LOCAL = { id: 31337, rpc: "http://127.0.0.1:8545" };

const KEY = "calathus-chain";

function readChain(): ChainKey {
  const q = new URLSearchParams(window.location.search).get("chain");
  if (q && q in CHAINS) {
    try {
      localStorage.setItem(KEY, q);
    } catch {
      /* storage blocked */
    }
    return q as ChainKey;
  }
  try {
    const s = localStorage.getItem(KEY);
    if (s && s in CHAINS) return s as ChainKey;
  } catch {
    /* storage blocked */
  }
  return "robinhood"; // where the liquidity is
}

/** The chain this page load is showing. */
export const CURRENT: ChainInfo = CHAINS[readChain()];

/** The chain id and RPC the app actually talks to (a local fork in end-to-end tests). */
export const TARGET = LOCAL_FORK ? { id: LOCAL.id, rpc: LOCAL.rpc } : { id: CURRENT.id, rpc: CURRENT.rpc };

export function chooseChain(key: ChainKey) {
  if (key === CURRENT.key) return;
  try {
    localStorage.setItem(KEY, key);
  } catch {
    /* storage blocked: the URL carries it instead */
  }
  const url = new URL(window.location.href);
  url.searchParams.set("chain", key);
  window.location.href = url.toString();
}

// ------------------------------------------------------------------ deployments
export interface Deployment {
  chainId: number;
  /** Block the deployment started at, when the deploy script recorded one. Event scans
   *  start here instead of genesis. */
  deployBlock?: number;
  factory: `0x${string}`;
  adapter: `0x${string}`;
  reader?: `0x${string}`;
  zap?: `0x${string}`; //  the ZapRouter, where the chain has one (Robinhood: USDG)
  league?: `0x${string}`; // the FundingLeague
  seeder?: `0x${string}`; // the BasketSeeder: shared basket seeds
  /** Calathus inverse tokens on this chain, live or still seeding, by symbol (iNVDA => NVDA). */
  inverse?: Record<string, { token: `0x${string}`; stock: string; deployBlock?: number }>;
  dollar?: { symbol: string; token: `0x${string}`; decimals: number };
  markets: Record<string, { token: `0x${string}`; routes?: { dex: string; kind: string; pool: string; liquidityUsd: number }[] }>;
}

const files = import.meta.glob("../../deployments/*.json", { eager: true, import: "default" }) as Record<string, Deployment>;
const fileFor = (key: ChainKey) => `../../deployments/${key}${LOCAL_FORK ? ".rehearsal" : ""}.json`;

/** The deployed contracts on the current chain, or null while it's in preview. */
export const DEPLOYMENT: Deployment | null = files[fileFor(CURRENT.key)] ?? null;
export const isLive = (key: ChainKey) => !!files[fileFor(key)];
