// HIP-4 outcome markets: one ERC-20 per side of a Hyperliquid outcome, on HyperEVM.
//
// Each side is an OutcomeVault (contracts/hip4). Minting and redeeming are requests: the dollars or
// tokens wait in the vault until its next batch (about a minute), which trades buys and sales with
// each other at mid and sends the rest to Hyperliquid as one immediate-or-cancel order. Whatever
// doesn't fill comes back. After settlement each token pays a fixed amount of USDC.
//
// The vaults live on HyperEVM, like the iTokens, so this file uses the same HyperEVM client
// (itokens.ts). The list comes from deployments/hip4[.testnet].json (scripts/deploy-hip4.mjs); the
// book depth for the risk card comes from Hyperliquid's info API, the same book the vault trades on.
import { maxUint256, parseAbi, type Address } from "viem";
import { HYPER, hyper, hyperChain } from "./itokens";
import { erc20Abi, run, type OnStep } from "./onchain";
import { walletClient } from "./wallet";
import { LOCAL_FORK } from "./chains";

interface Hip4Deployment {
  chainId: number;
  factory: Address;
  usdc: Address;
  vaults: {
    address: Address;
    outcome: number;
    side: number;
    settleTime: number;
    name: string;
    symbol: string;
    about?: string;
    asset?: string; //    BTC, NVDA: the logo on its card (outcomeNames.ts)
    question?: string; // "BTC above 44,800 at 17:30 UTC on 23 Dec?"
    sideName?: string; // "Yes", "No", a team's short name
    kind?: string; //     outcomeNames.ts `outcomeKind`: the app shows "stock" only
  }[];
}

const files = import.meta.glob("../../deployments/hip4*.json", { eager: true, import: "default" }) as Record<string, Hip4Deployment>;
const pick = (name: string) => files[`../../deployments/${name}.json`] ?? null;

/** Mainnet if deployed, else testnet, matching the HyperEVM chain the iTokens use. */
export const HIP4: Hip4Deployment | null = LOCAL_FORK
  ? pick("hip4.rehearsal")
  : HYPER?.id === 999
    ? pick("hip4")
    : pick("hip4.testnet");

/** The sides the app shows: stock markets only (xyz:NVDA), never crypto, an index, a commodity or
 *  sports, even where the deployment lists one for testing. */
export const STOCK_SIDES = HIP4?.vaults.filter((v) => v.kind === "stock") ?? [];
export const HAS_OUTCOMES = STOCK_SIDES.length > 0;

const HL_INFO = HYPER?.id === 999 ? "https://api.hyperliquid.xyz/info" : "https://api.hyperliquid-testnet.xyz/info";

export const outcomeAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function settleTime() view returns (uint64)",
  "function capUsd() view returns (uint256)",
  "function buysPaused() view returns (bool)",
  "function settled() view returns (bool)",
  "function settling() view returns (bool)",
  "function phase() view returns (uint8)",
  "function escrowBuyUsd() view returns (uint256)",
  "function payoutPerUnitWad() view returns (uint256)",
  "function priceChecked() view returns (uint256 usdWad, bool ok)",
  "function requestCount() view returns (uint256)",
  "function requests(uint256) view returns (address owner, bool isBuy, uint8 state, uint8 tries, uint64 limitPx, uint128 amount)",
  "function requestMint(uint256 usd, uint64 maxPx) returns (uint256 id)",
  "function requestRedeem(uint256 units, uint64 minPx) returns (uint256 id)",
  "function cancel(uint256 id)",
  "function redeemSettled(uint256 units) returns (uint256 usd)",
  "event Requested(uint256 indexed id, address indexed owner, bool isBuy, uint256 amount, uint64 limitPx)",
  "event Minted(uint256 indexed id, address indexed owner, uint256 units, uint256 usd, uint256 fee)",
  "event Redeemed(uint256 indexed id, address indexed owner, uint256 units, uint256 usd, uint256 fee)",
  "event Returned(uint256 indexed id, address indexed owner, uint256 amount)",
  "error BadAmount()",
  "error BadPrice()",
  "error BuysClosed()",
  "error SalesClosed()",
  "error CapReached(uint256 capUsd)",
  "error NotOwner()",
  "error NotOpen()",
  "error NotSettled()",
  "error AlreadySettled()",
  "error Busy()",
  "error NoBook()",
]);

/** The fixed numbers the vault enforces (OutcomeVault constants). */
export const LIMITS = { minBuy: 1, maxBuy: 250, bandPct: 1, buyCutoffMin: 30, sellCutoffMin: 5, feePct: 0.3, coreFeePct: 0.14, thinSpread: 0.02, thinDepth: 1000 };

export type OutcomeStatus = "open" | "buys-closed" | "sales-closed" | "settling" | "settled";

export interface Book {
  bid: number | null; // best bid, dollars per share
  ask: number | null;
  bidDepth: number; // dollars resting within 2 cents of the best price
  askDepth: number;
  bidTotal: number; // every dollar on the bid side, for exit cover
}

export interface OutcomeSide {
  address: Address;
  outcome: number;
  side: number;
  name: string;
  symbol: string;
  asset: string | null;
  question: string;
  sideName: string;
  /** The market's other side, when it's listed too: its address and symbol. */
  other: { address: Address; symbol: string } | null;
  about: string;
  settleTime: number; // unix seconds
  status: OutcomeStatus;
  supply: number; // shares
  capUsd: number;
  waitingBuyUsd: number;
  payout: number | null; // dollars per share after settlement
  held: bigint | null; // the wallet's units (6 decimals)
}

export interface MyRequest {
  id: bigint;
  isBuy: boolean;
  state: "waiting" | "in-batch" | "done";
  tries: number;
  limitPx: number;
  amount: bigint;
}

const coin = (o: { outcome: number; side: number }) => `#${o.outcome * 10 + o.side}`;

function otherOf(v: { outcome: number; side: number }) {
  const o = STOCK_SIDES.find((x) => x.outcome === v.outcome && x.side !== v.side);
  return o ? { address: o.address, symbol: o.symbol } : null;
}

/** How far the side's price moved in the last 24 hours, in dollars a share (Hyperliquid's hourly
 *  candles: the first open in the window to the last close). null when it didn't trade. */
export async function readDayMove(o: { outcome: number; side: number }): Promise<number | null> {
  try {
    const end = Date.now();
    const r = await fetch(HL_INFO, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "candleSnapshot", req: { coin: coin(o), interval: "1h", startTime: end - 86_400_000, endTime: end } }),
    });
    if (!r.ok) return null;
    const c = (await r.json()) as { o: string; c: string }[];
    if (!Array.isArray(c) || !c.length) return null;
    return Number(c[c.length - 1].c) - Number(c[0].o);
  } catch {
    return null;
  }
}

/** The book's middle, as the market's chance for this side (0 to 1); the one price when one side is empty. */
export function chanceOf(b: Book | null | undefined): number | null {
  if (!b) return null;
  if (b.bid != null && b.ask != null) return (b.bid + b.ask) / 2;
  return b.bid ?? b.ask ?? null;
}

/** Markets: the listed sides grouped by outcome, Yes (side 0) first. */
export function marketsOf(list: OutcomeSide[]): OutcomeSide[][] {
  const by = new Map<number, OutcomeSide[]>();
  for (const o of list) by.set(o.outcome, [...(by.get(o.outcome) ?? []), o]);
  return [...by.values()].map((g) => g.sort((a, b) => a.side - b.side));
}

/** Every listed side's state. A side whose reads fail is left out until they succeed. */
export async function readOutcomes(me?: Address | null): Promise<OutcomeSide[]> {
  if (!HIP4 || !hyper) return [];
  const h = hyper;
  const now = Date.now() / 1000;
  const got = await Promise.all(
    STOCK_SIDES.map(async (v) => {
      const c = { address: v.address, abi: outcomeAbi } as const;
      try {
        const [supply, cap, paused, settled, settling, escrow, payout, held] = await Promise.all([
          h.readContract({ ...c, functionName: "totalSupply" }),
          h.readContract({ ...c, functionName: "capUsd" }),
          h.readContract({ ...c, functionName: "buysPaused" }),
          h.readContract({ ...c, functionName: "settled" }),
          h.readContract({ ...c, functionName: "settling" }),
          h.readContract({ ...c, functionName: "escrowBuyUsd" }),
          h.readContract({ ...c, functionName: "payoutPerUnitWad" }),
          me ? h.readContract({ ...c, functionName: "balanceOf", args: [me] }) : Promise.resolve(null),
        ]);
        const status: OutcomeStatus = settled
          ? "settled"
          : settling || now >= v.settleTime
            ? "settling"
            : now + LIMITS.sellCutoffMin * 60 >= v.settleTime
              ? "sales-closed"
              : paused || now + LIMITS.buyCutoffMin * 60 >= v.settleTime
                ? "buys-closed"
                : "open";
        return {
          address: v.address,
          outcome: v.outcome,
          side: v.side,
          name: v.name,
          symbol: v.symbol,
          asset: v.asset ?? null,
          question: v.question ?? v.name.replace(/:\s*[^:]+$/, "?"),
          sideName: v.sideName ?? v.name.split(":").pop()!.trim(),
          other: otherOf(v),
          about: v.about ?? "",
          settleTime: v.settleTime,
          status,
          supply: Number(supply) / 1e6,
          capUsd: Number(cap) / 1e6,
          waitingBuyUsd: Number(escrow) / 1e6,
          payout: settled ? Number(payout) / 1e18 : null,
          held: held as bigint | null,
        } satisfies OutcomeSide;
      } catch {
        return null;
      }
    }),
  );
  return got.filter((x): x is OutcomeSide => x !== null);
}

/** The side's book on Hyperliquid (merged book, as the vault trades it). */
export async function readBook(o: { outcome: number; side: number }): Promise<Book | null> {
  try {
    const r = await fetch(HL_INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "l2Book", coin: coin(o) }) });
    if (!r.ok) return null;
    const j = (await r.json()) as { levels: { px: string; sz: string }[][] } | null;
    if (!j?.levels) return null;
    const [bids, asks] = j.levels;
    const bid = bids[0] ? Number(bids[0].px) : null;
    const ask = asks[0] ? Number(asks[0].px) : null;
    const near = (lv: { px: string; sz: string }[], best: number | null) =>
      best === null ? 0 : lv.filter((l) => Math.abs(Number(l.px) - best) <= 0.02 + 1e-9).reduce((s, l) => s + Number(l.px) * Number(l.sz), 0);
    return {
      bid,
      ask,
      bidDepth: near(bids, bid),
      askDepth: near(asks, ask),
      bidTotal: bids.reduce((s, l) => s + Number(l.px) * Number(l.sz), 0),
    };
  } catch {
    return null;
  }
}

/** The numbers on the risk card, from the side and its book. */
export function riskOf(o: OutcomeSide, b: Book | null) {
  const spread = b?.bid != null && b?.ask != null ? b.ask - b.bid : null;
  const mid = b?.bid != null && b?.ask != null ? (b.bid + b.ask) / 2 : null;
  // $100 bought at the ask, sold at the bid now, after our fee both ways and Hyperliquid's on the sale
  const sellNow = b?.bid && b?.ask ? 100 * (1 - LIMITS.feePct / 100) * (b.bid / b.ask) * (1 - (LIMITS.feePct + LIMITS.coreFeePct) / 100) : null;
  const holdings = b?.bid ? o.supply * b.bid : 0;
  const cover = holdings > 0 && b ? Math.min(999, (b.bidTotal / holdings) * 100) : null;
  const thinReasons: string[] = [];
  if (spread === null || spread > LIMITS.thinSpread) thinReasons.push("wide spread");
  if (!b || Math.min(b.bidDepth, b.askDepth) < LIMITS.thinDepth) thinReasons.push("little depth");
  if (cover !== null && cover < 100) thinReasons.push("bids cover less than the vault holds");
  return { spread, mid, sellNow, holdings, cover, thin: thinReasons.length > 0, thinReasons, capUsed: o.supply * (b?.ask ?? 0) + o.waitingBuyUsd };
}

/** The wallet's requests on one side, newest first (the last 50). */
export async function myRequests(vault: Address, me: Address): Promise<MyRequest[]> {
  if (!hyper) return [];
  const h = hyper;
  const n = Number(await h.readContract({ address: vault, abi: outcomeAbi, functionName: "requestCount" }));
  const ids = Array.from({ length: Math.min(n, 50) }, (_, i) => BigInt(n - 1 - i));
  const rows = await Promise.all(ids.map((id) => h.readContract({ address: vault, abi: outcomeAbi, functionName: "requests", args: [id] }).then((r) => ({ id, r }))));
  return rows
    .filter(({ r }) => r[0].toLowerCase() === me.toLowerCase())
    .map(({ id, r }) => ({
      id,
      isBuy: r[1],
      state: r[2] === 0 ? "waiting" : r[2] === 1 ? "in-batch" : "done",
      tries: r[3],
      limitPx: Number(r[4]) / 1e8,
      amount: r[5],
    }));
}

const pxOf = (dollars: number) => BigInt(Math.round(dollars * 1e5)) * 1000n; // 5 decimals, in 8-decimal units

/** Ask to mint with `usd` (6 decimals), paying at most `maxPx` dollars a share. */
export async function requestMint(o: OutcomeSide, usd: bigint, maxPx: number, owner: Address, onStep: OnStep) {
  if (!HIP4 || !hyper || !hyperChain) throw new Error("Outcome markets aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  const usdc = HIP4.usdc;
  await run(
    [
      {
        label: "Allow USDC",
        go: async () => {
          const have = await h.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [owner, o.address] });
          if (have >= usd) return null;
          return walletClient().writeContract({ chain, address: usdc, abi: erc20Abi, functionName: "approve", args: [o.address, maxUint256] });
        },
      },
      {
        label: `Mint ${o.symbol}`,
        go: async () => {
          await h.simulateContract({ account: owner, address: o.address, abi: outcomeAbi, functionName: "requestMint", args: [usd, pxOf(maxPx)] });
          return walletClient().writeContract({ chain, address: o.address, abi: outcomeAbi, functionName: "requestMint", args: [usd, pxOf(maxPx)] });
        },
      },
    ],
    onStep,
    h,
  );
}

/** Ask to redeem `units` (6 decimals) at no less than `minPx` dollars a share. */
export async function requestRedeem(o: OutcomeSide, units: bigint, minPx: number, owner: Address, onStep: OnStep) {
  if (!hyper || !hyperChain) throw new Error("Outcome markets aren't deployed yet.");
  const chain = hyperChain;
  const h = hyper;
  await run(
    [
      {
        label: `Redeem ${o.symbol}`,
        go: async () => {
          await h.simulateContract({ account: owner, address: o.address, abi: outcomeAbi, functionName: "requestRedeem", args: [units, pxOf(minPx)] });
          return walletClient().writeContract({ chain, address: o.address, abi: outcomeAbi, functionName: "requestRedeem", args: [units, pxOf(minPx)] });
        },
      },
    ],
    onStep,
    h,
  );
}

export async function cancelRequest(o: OutcomeSide, id: bigint, onStep: OnStep) {
  if (!hyper || !hyperChain) throw new Error("Outcome markets aren't deployed yet.");
  const chain = hyperChain;
  await run([{ label: "Take back the request", go: () => walletClient().writeContract({ chain, address: o.address, abi: outcomeAbi, functionName: "cancel", args: [id] }) }], onStep, hyper);
}

export async function redeemSettled(o: OutcomeSide, units: bigint, onStep: OnStep) {
  if (!hyper || !hyperChain) throw new Error("Outcome markets aren't deployed yet.");
  const chain = hyperChain;
  await run([{ label: `Claim ${o.symbol}`, go: () => walletClient().writeContract({ chain, address: o.address, abi: outcomeAbi, functionName: "redeemSettled", args: [units] }) }], onStep, hyper);
}
