// The three chains Calathus runs on. The visitor picks one with the network switcher; the choice is
// remembered on this browser, and switching reloads the app so every page reads that chain's stocks.
//
// Contract addresses come from deployments/<chain>.json in the repo root, written by the deploy
// scripts. A chain with no deployment runs in preview: real stock prices, demo baskets, no
// transactions. Building with VITE_LOCAL_FORK=1 points the app at a local fork (127.0.0.1:8545,
// `npx hardhat node --fork …`) and at deployments/<chain>.rehearsal.json, for end-to-end testing.

export type ChainKey = "robinhood" | "base" | "elysium" | "elysiumTestnet" | "hyperevmTestnet";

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
  // TESTNET: Elysium testnet, where Elysium's own price precompiles (EL1Read) are live in alpha.
  // Prices come straight from HyperCore through ElysiumL1Reader; the stocks are test tokens priced
  // from busy Hyperliquid testnet spot pairs (scripts/deploy-elysium.mjs --testnet). No real money.
  elysiumTestnet: {
    key: "elysiumTestnet",
    name: "Elysium testnet",
    short: "Elysium test",
    id: 99801,
    rpc: "https://testnet-rpc.elysium.kinetiq.xyz",
    explorer: "",
    gas: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    dollar: "USDC",
    priceSource: "Hyperliquid testnet (EL1Read)",
  },
  // TESTNET: the whole app on HyperEVM testnet, with test stand-in stocks priced from Hyperliquid
  // testnet's perps (scripts/deploy-testnet-baskets.mjs). No real money.
  hyperevmTestnet: {
    key: "hyperevmTestnet",
    name: "HyperEVM testnet",
    short: "Testnet",
    id: 998,
    rpc: "https://rpc.hyperliquid-testnet.xyz/evm",
    explorer: "",
    gas: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    dollar: "USDC",
    priceSource: "Hyperliquid testnet",
  },
};

// deployments/<file>.json per chain (the Elysium testnet deploy writes elysium.testnet.json)
const FILE: Partial<Record<ChainKey, string>> = { elysiumTestnet: "elysium.testnet" };
const files = import.meta.glob("../../deployments/*.json", { eager: true, import: "default" }) as Record<string, Deployment>;
const fileFor = (key: ChainKey) => `../../deployments/${FILE[key] ?? key}${import.meta.env.VITE_LOCAL_FORK === "1" ? ".rehearsal" : ""}.json`;

/** The chains the app offers. Elysium only for now (owner's call, 21 Dec 2026): Robinhood Chain and
 *  Base stay defined so their code and deployments keep working, but the switcher doesn't offer them.
 *  Elysium testnet is offered once it has a deployment. */
export const CHAIN_ORDER: ChainKey[] = (["elysium", "elysiumTestnet", "hyperevmTestnet"] as ChainKey[]).filter((k) => k !== "elysiumTestnet" || !!files[fileFor(k)]);
const offered = (k: string | null): k is ChainKey => !!k && (CHAIN_ORDER as string[]).includes(k);

export const LOCAL_FORK = import.meta.env.VITE_LOCAL_FORK === "1";

/** The League is hidden everywhere for now (owner's call, 25 Dec 2026: it broke on Elysium testnet).
 *  Its code and contracts stay; set this to true to bring back its tab, page and stats. */
export const SHOW_LEAGUE = false;
export const LOCAL = { id: 31337, rpc: "http://127.0.0.1:8545" };

const KEY = "calathus-chain";

function readChain(): ChainKey {
  const q = new URLSearchParams(window.location.search).get("chain");
  if (offered(q)) {
    try {
      localStorage.setItem(KEY, q);
    } catch {
      /* storage blocked */
    }
    return q;
  }
  try {
    const s = localStorage.getItem(KEY);
    if (offered(s)) return s;
  } catch {
    /* storage blocked */
  }
  return CHAIN_ORDER[0];
}

/** The chain this page load is showing. */
export const CURRENT: ChainInfo = CHAINS[readChain()];
export const IS_TESTNET = CURRENT.key === "hyperevmTestnet" || CURRENT.key === "elysiumTestnet";
/** Elysium mainnet or testnet: no Multicall3, Hyperliquid books for liquidity. */
export const IS_ELYSIUM = CURRENT.key === "elysium" || CURRENT.key === "elysiumTestnet";
/** Hyperliquid's info API for the chain being shown: testnet's for the testnet chain. */
export const HL_INFO = IS_TESTNET ? "https://api.hyperliquid-testnet.xyz/info" : "https://api.hyperliquid.xyz/info";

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
  /** Elysium: the FillDesk (buy or seed with HYPE or USDC, filled in kind), wrapped HYPE, USDC. */
  fillDesk?: `0x${string}`;
  whype?: `0x${string}`;
  usdc?: `0x${string}`;
  /** OutcomeZap: dollar orders on baskets that hold outcome tokens, filled a batch later (HIP-4). */
  outcomeZap?: `0x${string}`;
  /** BasketRebalancer: keeps Balanced baskets at their weights (on only once the factory names it). */
  rebalancer?: `0x${string}`;
  markets: Record<string, { token: `0x${string}`; routes?: { dex: string; kind: string; pool: string; liquidityUsd: number }[]; symbol?: string; price?: number; decimals?: number; test?: boolean }>;
  /** Testnet: when the deploy script last read the stand-in stocks' prices. */
  pricesAt?: string;
}


/** The deployed contracts on the current chain, or null while it's in preview. */
export const DEPLOYMENT: Deployment | null = files[fileFor(CURRENT.key)] ?? null;
export const isLive = (key: ChainKey) => !!files[fileFor(key)];

// ------------------------------------------------------------------ logos
// A chain's logo, if one is in src/assets/chains/<key>.(svg|png|webp); the app shows a plain dot otherwise.
const chainLogos = import.meta.glob("./assets/chains/*.{svg,png,webp}", { eager: true, import: "default" }) as Record<string, string>;
export const chainLogo = (key: ChainKey): string | null =>
  Object.entries(chainLogos).find(([path]) => path.includes(`/chains/${key}.`))?.[1] ?? null;
