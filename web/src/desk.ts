// Elysium: buying and seeding baskets with HYPE or USDC through the FillDesk. You open an order and pay;
// a filler delivers the stocks in kind within moments, checked at the price adapter; until then you can
// cancel and get back exactly what you paid. HYPE is the default way to pay, USDC the other.
import { parseAbi, parseEventLogs, type Address } from "viem";
import { CURRENT, DEPLOYMENT } from "./chains";
import { DEFAULT_CREATOR_FEE_BPS, approveStep, chain, client, erc20Abi, run, type Leg, type OnStep } from "./onchain";
import { walletClient } from "./wallet";

export type Pay = "HYPE" | "USDC";
export const PAYS: Pay[] = ["HYPE", "USDC"];

/** The desk where it's deployed; on Elysium's preview the choice still shows, disabled. */
export const DESK =
  DEPLOYMENT?.fillDesk && DEPLOYMENT.whype && DEPLOYMENT.usdc ? { desk: DEPLOYMENT.fillDesk, whype: DEPLOYMENT.whype, usdc: DEPLOYMENT.usdc } : null;
/** Whether this chain pays through the desk (Elysium), live or in preview. */
export const USES_DESK = !!DESK || CURRENT.key === "elysium";

export const BASKET_FEE = 0.0025;
export const SEED_FEE = 0.01;

const newBasket = "(string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis)";
export const deskAbi = parseAbi([
  "function openBuyWithHype(address basket, uint256 minShares) payable returns (uint256)",
  "function openBuy(address basket, address payToken, uint256 amount, uint256 minShares) returns (uint256)",
  `function openSeedWithHype(${newBasket} p) payable returns (uint256)`,
  `function openSeed(${newBasket} p, address payToken, uint256 amount) returns (uint256)`,
  "function cancel(uint256 id)",
  "function orderCount() view returns (uint256)",
  "function order(uint256 id) view returns ((address owner, address payToken, uint256 pay, address basket, uint256 minShares, uint64 openedAt, bool native, bool seed, uint8 status))",
  "function payValue(address token, uint256 amount) view returns (uint256 usd, bool ok)",
  "event Opened(uint256 indexed id, address indexed owner, address indexed basket, address payToken, uint256 pay, bool seed)",
  "error BadPayToken(address token)",
  "error TooSmall(uint256 usd)",
  "error NotBasket(address basket)",
  "error NoPrice(address token)",
  "error SeedTooSmall(uint256 payUsd, uint256 requiredUsd)",
  "error NotOwner(uint256 id)",
  "error NotOpen(uint256 id)",
]);

// ------------------------------------------------------------------ HYPE's price
let hypeCache: { usd: number; at: number } | null = null;
/** HYPE in dollars: the desk's own price (the adapter) where it's live, else Hyperliquid's mid. */
export async function hypeUsd(): Promise<number | null> {
  if (hypeCache && Date.now() - hypeCache.at < 30_000) return hypeCache.usd;
  let usd: number | null = null;
  if (DESK) {
    const [v, ok] = await client.readContract({ address: DESK.desk, abi: deskAbi, functionName: "payValue", args: [DESK.whype, 10n ** 18n] }).catch(() => [0n, false] as const);
    if (ok) usd = Number(v) / 1e18;
  }
  if (usd === null) {
    const mids = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "allMids" }) })
      .then((r) => r.json())
      .catch(() => null);
    const m = mids && Number(mids.HYPE);
    if (m) usd = m;
  }
  if (usd !== null) hypeCache = { usd, at: Date.now() };
  return usd;
}

/** Dollars that `amount` of `pay` is worth, at `hype` dollars a HYPE. */
export const payUsd = (pay: Pay, amount: number, hype: number | null) => (pay === "USDC" ? amount : hype ? amount * hype : 0);

/** The seed a new Elysium basket needs, in dollars: the larger of 1 HYPE and $12 over the smallest
 *  weight (so every first order clears Hyperliquid's $10 minimum), as the factory checks it. */
export const elysiumSeedTarget = (minWeightPct: number, hype: number | null) => Math.max(hype ?? 0, minWeightPct > 0 ? 12 / (minWeightPct / 100) : 0);

// ------------------------------------------------------------------ orders
const units = (pay: Pay, amount: string) => {
  const [i, f = ""] = amount.split(".");
  const dec = pay === "HYPE" ? 18 : 6;
  return BigInt(i || "0") * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
};

function openedId(receipt: { logs: Parameters<typeof parseEventLogs>[0]["logs"] } | null): bigint | null {
  if (!receipt) return null;
  const ev = parseEventLogs({ abi: deskAbi, logs: receipt.logs, eventName: "Opened" })[0];
  return ev ? ev.args.id : null;
}

/** Open a buy of `basket`, paid in HYPE or USDC. Returns the order id. */
export async function deskBuy(p: { basket: Address; pay: Pay; amount: string; minShares: bigint; owner: Address }, onStep: OnStep) {
  if (!DESK) throw new Error(`Buying with ${p.pay} isn't open on ${CURRENT.name} yet.`);
  const a = units(p.pay, p.amount);
  const steps =
    p.pay === "HYPE"
      ? [{ label: "Place the order in HYPE", go: () => walletClient().writeContract({ chain, account: p.owner, address: DESK.desk, abi: deskAbi, functionName: "openBuyWithHype", args: [p.basket, p.minShares], value: a }) }]
      : [
          approveStep(DESK.usdc, "USDC", DESK.desk, a, p.owner),
          { label: "Place the order in USDC", go: () => walletClient().writeContract({ chain, account: p.owner, address: DESK.desk, abi: deskAbi, functionName: "openBuy", args: [p.basket, DESK.usdc, a, p.minShares] }) },
        ];
  const rcs = await run(steps, onStep);
  return openedId(rcs[rcs.length - 1]);
}

/** Open a seed for a new basket, paid in HYPE or USDC; the creator is you. Returns the order id. */
export async function deskSeed(p: { name: string; symbol: string; thesis: string; legs: Leg[]; mode?: number; pay: Pay; amount: string; owner: Address }, onStep: OnStep) {
  if (!DESK) throw new Error(`Seeding with ${p.pay} isn't open on ${CURRENT.name} yet.`);
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
  const args = { name: p.name, symbol: p.symbol, tokens: legs.map((l) => l.token), weightsBps: legs.map((l) => l.weightBps), seedAmounts: legs.map(() => 0n), creatorFeeBps: DEFAULT_CREATOR_FEE_BPS, mode: p.mode ?? 0, thesis: p.thesis } as const;
  const a = units(p.pay, p.amount);
  const steps =
    p.pay === "HYPE"
      ? [{ label: "Place the seed in HYPE", go: () => walletClient().writeContract({ chain, account: p.owner, address: DESK.desk, abi: deskAbi, functionName: "openSeedWithHype", args: [args], value: a }) }]
      : [
          approveStep(DESK.usdc, "USDC", DESK.desk, a, p.owner),
          { label: "Place the seed in USDC", go: () => walletClient().writeContract({ chain, account: p.owner, address: DESK.desk, abi: deskAbi, functionName: "openSeed", args: [args, DESK.usdc, a] }) },
        ];
  const rcs = await run(steps, onStep);
  return openedId(rcs[rcs.length - 1]);
}

export interface DeskOrder {
  id: bigint;
  basket: Address;
  pay: Pay;
  amount: bigint;
  seed: boolean;
  status: "open" | "filled" | "cancelled";
}

/** Your orders on the desk, newest first (the last 200 orders are read). */
export async function myOrders(owner: Address): Promise<DeskOrder[]> {
  if (!DESK) return [];
  const n = await client.readContract({ address: DESK.desk, abi: deskAbi, functionName: "orderCount" });
  const from = n > 200n ? n - 200n : 0n;
  const out: DeskOrder[] = [];
  for (let id = n - 1n; id >= from && id >= 0n; id--) {
    const o = await client.readContract({ address: DESK.desk, abi: deskAbi, functionName: "order", args: [id] });
    if (o.owner.toLowerCase() !== owner.toLowerCase()) continue;
    out.push({ id, basket: o.basket, pay: o.payToken.toLowerCase() === DESK.whype.toLowerCase() ? "HYPE" : "USDC", amount: o.pay, seed: o.seed, status: o.status === 1 ? "open" : o.status === 2 ? "filled" : "cancelled" });
    if (id === 0n) break;
  }
  return out;
}

export async function cancelOrder(id: bigint, owner: Address, onStep: OnStep) {
  if (!DESK) return;
  await run([{ label: "Cancel the order", go: () => walletClient().writeContract({ chain, account: owner, address: DESK.desk, abi: deskAbi, functionName: "cancel", args: [id] }) }], onStep);
}

/** Your USDC or HYPE on this chain. */
export async function payBalance(pay: Pay, who: Address): Promise<bigint> {
  if (pay === "HYPE") return client.getBalance({ address: who });
  if (!DESK) return 0n;
  return client.readContract({ address: DESK.usdc, abi: erc20Abi, functionName: "balanceOf", args: [who] });
}
