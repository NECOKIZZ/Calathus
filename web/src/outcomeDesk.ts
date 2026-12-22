// Dollar orders on baskets that hold outcome tokens (contracts/hip4/OutcomeZap.sol).
//
// An outcome token can't be bought or sold at once: its vault trades on Hyperliquid in the next batch,
// about a minute later. So creating, buying or selling such a basket with dollars is an order: the
// outcome legs go to their vaults now, and the desk finishes the order once they've filled (the
// keeper, scripts/outcome-zap-keeper.mjs, calls `fill`). If a leg doesn't fill or prices move past
// the order's minimum, everything comes back. An order no batch has picked up yet can be taken back.
import { parseAbi, parseEventLogs, type Address } from "viem";
import { DEPLOYMENT } from "./chains";
import { ZAP, approveStep, chain, client, pricesOf, run, type Leg, type LiveBasket, type OnStep } from "./onchain";
import { walletClient } from "./wallet";
import { STOCK_SIDES, readBook } from "./outcomes";
import { waitingMinShares } from "./zapLogic";

export const OUTCOME_ZAP: Address | null = DEPLOYMENT?.outcomeZap ?? null;

/** The outcome tokens the app lists, by address. */
const OUT = new Map(STOCK_SIDES.map((v) => [v.address.toLowerCase(), v]));
export const isOutcomeLeg = (token: string) => OUT.has(token.toLowerCase());
export const outcomeLegOf = (token: string) => OUT.get(token.toLowerCase()) ?? null;
export const hasOutcomeLeg = (tokens: string[]) => tokens.some(isOutcomeLeg);

export const deskAbi = parseAbi([
  "struct NewBasket { string name; string symbol; address[] tokens; uint16[] weightsBps; uint256[] seedAmounts; uint16 creatorFeeBps; uint8 mode; string thesis; }",
  "struct Order { address owner; uint8 kind; uint8 state; uint64 at; address account; address basket; uint256 usdHeld; uint256 min; uint256 result; }",
  "struct OrderLeg { address token; uint256 id; }",
  "function buy(address basket, uint256 usdIn, uint256[] split, uint16[] firstBps, uint64[] pxLimit, uint256 minShares) returns (uint256 id)",
  "function create(NewBasket p, uint256 usdIn, uint16[] firstBps, uint64[] pxLimit, uint256 minShares) returns (uint256 id)",
  "function sell(address basket, uint256 shares, uint16[] firstBps, uint64[] pxLimit, uint256 minUsdNow) returns (uint256 id)",
  "function fill(uint256 id)",
  "function cancel(uint256 id)",
  "function ready(uint256 id) view returns (bool)",
  "function orderCount() view returns (uint256)",
  "function order(uint256 id) view returns (Order)",
  "function legsOf(uint256 id) view returns (OrderLeg[])",
  "event Ordered(uint256 indexed id, address indexed owner, uint8 kind, address basket, uint256 amount)",
  "error NoOutcomeLeg()",
  "error NotReady()",
  "error NotWaiting()",
  "error NotOwner()",
]);

const BAND = 0.02; // the most an outcome leg may move from the book while its order waits
const px8 = (dollars: number) => BigInt(Math.round(Math.min(0.99, Math.max(0.01, dollars)) * 1e8));

/** Per leg, the outcome limit price (8 decimals; 0 for other legs): 2% past the book. */
async function limits(tokens: Address[], buying: boolean): Promise<bigint[]> {
  return Promise.all(
    tokens.map(async (t) => {
      const o = outcomeLegOf(t);
      if (!o) return 0n;
      const b = await readBook(o);
      const ref = buying ? b?.ask : b?.bid;
      if (!ref) throw new Error(`${o.symbol} has no ${buying ? "ask" : "bid"} on Hyperliquid right now. Try again in a minute.`);
      return px8(buying ? ref * (1 + BAND) : ref * (1 - BAND));
    }),
  );
}

/** Each leg's dollar value inside the basket (1e18 dollars): stocks at the adapter's prices, outcome
 *  tokens at their bid on Hyperliquid. */
async function legValues(b: LiveBasket): Promise<bigint[]> {
  const stocks = b.tokens.filter((t) => !isOutcomeLeg(t));
  const prices = stocks.length ? await pricesOf(stocks) : [];
  return Promise.all(
    b.tokens.map(async (t, i) => {
      const o = outcomeLegOf(t);
      if (o) {
        const bid = (await readBook(o))?.bid ?? 0;
        return (b.holdings[i] * BigInt(Math.round(bid * 1e8)) * 10n ** 10n) / 10n ** 6n;
      }
      const k = stocks.indexOf(t);
      return (b.holdings[i] * prices[k].px) / 10n ** 18n;
    }),
  );
}

const orderedId = (logs: Parameters<typeof parseEventLogs>[0]["logs"]) =>
  parseEventLogs({ abi: deskAbi, eventName: "Ordered", logs }).find((l) => l.address.toLowerCase() === OUTCOME_ZAP!.toLowerCase())?.args.id ?? null;

function need() {
  if (!OUTCOME_ZAP || !ZAP) throw new Error("Baskets with outcome tokens open once the outcome desk is deployed on this chain.");
  return { desk: OUTCOME_ZAP, dollar: ZAP.dollar };
}

/** Create a basket with outcome legs. Returns the order's id; the basket exists once it fills. */
export async function deskCreate(p: { name: string; symbol: string; thesis: string; legs: Leg[]; usdIn: bigint; owner: Address; mode?: number }, onStep: OnStep): Promise<bigint | null> {
  const { desk, dollar } = need();
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
  const tokens = legs.map((l) => l.token);
  const args = { name: p.name, symbol: p.symbol, tokens, weightsBps: legs.map((l) => l.weightBps), seedAmounts: legs.map(() => 0n), creatorFeeBps: 25, mode: p.mode ?? 0, thesis: p.thesis } as const;
  const pxLimit = await limits(tokens, true);
  // shares start at $10: about the seed's value after the 1% seed fee and costs, less 4%
  const minShares = (p.usdIn * 10n ** 12n * 95n) / 100n / 10n;
  const rcs = await run(
    [
      approveStep(dollar.token, dollar.symbol, desk, p.usdIn, p.owner),
      {
        label: "Order the basket",
        go: async () => {
          await client.simulateContract({ account: p.owner, address: desk, abi: deskAbi, functionName: "create", args: [args, p.usdIn, tokens.map(() => 10_000), pxLimit, minShares] });
          return walletClient().writeContract({ chain, address: desk, abi: deskAbi, functionName: "create", args: [args, p.usdIn, tokens.map(() => 10_000), pxLimit, minShares] });
        },
      },
    ],
    onStep,
  );
  const rc = rcs[rcs.length - 1];
  return rc ? orderedId(rc.logs) : null;
}

/** Buy shares of a basket with outcome legs. Shares arrive when the order fills, about a minute on. */
export async function deskBuy(b: LiveBasket, usdIn: bigint, owner: Address, slippage: number, routerFeeBps: number, onStep: OnStep): Promise<bigint | null> {
  const { desk, dollar } = need();
  const values = await legValues(b);
  const pxLimit = await limits(b.tokens, true);
  const minShares = waitingMinShares({ usdIn, dollarDecimals: dollar.decimals, routerFeeBps, creatorFeeBps: b.creatorFeeBps, supply: b.supply, legValuesWad: values, slippageBps: Math.round(slippage * 10_000) + 150 });
  if (minShares === 0n) throw new Error(`${b.symbol}'s price isn't available right now. Try again in a minute.`);
  const firstBps = b.tokens.map(() => 10_000);
  const rcs = await run(
    [
      approveStep(dollar.token, dollar.symbol, desk, usdIn, owner),
      {
        label: `Order ${b.symbol}`,
        go: async () => {
          await client.simulateContract({ account: owner, address: desk, abi: deskAbi, functionName: "buy", args: [b.address, usdIn, values, firstBps, pxLimit, minShares] });
          return walletClient().writeContract({ chain, address: desk, abi: deskAbi, functionName: "buy", args: [b.address, usdIn, values, firstBps, pxLimit, minShares] });
        },
      },
    ],
    onStep,
  );
  const rc = rcs[rcs.length - 1];
  return rc ? orderedId(rc.logs) : null;
}

/** Sell shares for dollars: the stocks now, the outcome tokens in the next batch. */
export async function deskSell(b: LiveBasket, shares: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<bigint | null> {
  const { desk } = need();
  const values = await legValues(b);
  const pxLimit = await limits(b.tokens, false);
  // the stocks must bring at least their value now, less fees and slippage
  const stockValue = b.tokens.reduce((s, t, i) => (isOutcomeLeg(t) ? s : s + values[i]), 0n);
  const now = b.supply ? (stockValue * shares) / b.supply : 0n;
  const minUsdNow = (now * BigInt(Math.round((1 - slippage) * 10_000 - 60))) / 10_000n / 10n ** 12n;
  const firstBps = b.tokens.map(() => 10_000);
  const rcs = await run(
    [
      approveStep(b.address, b.symbol, desk, shares, owner),
      {
        label: `Sell ${b.symbol}`,
        go: async () => {
          await client.simulateContract({ account: owner, address: desk, abi: deskAbi, functionName: "sell", args: [b.address, shares, firstBps, pxLimit, minUsdNow] });
          return walletClient().writeContract({ chain, address: desk, abi: deskAbi, functionName: "sell", args: [b.address, shares, firstBps, pxLimit, minUsdNow] });
        },
      },
    ],
    onStep,
  );
  const rc = rcs[rcs.length - 1];
  return rc ? orderedId(rc.logs) : null;
}

export interface DeskOrder {
  id: bigint;
  kind: "buy" | "create" | "sell";
  state: "waiting" | "filled" | "refunded";
  at: number;
  basket: Address;
  usdHeld: bigint;
  result: bigint;
}

/** The wallet's orders, newest first (the last 50 the desk took). */
export async function myDeskOrders(owner: Address): Promise<DeskOrder[]> {
  if (!OUTCOME_ZAP) return [];
  const c = { address: OUTCOME_ZAP, abi: deskAbi } as const;
  const n = Number(await client.readContract({ ...c, functionName: "orderCount" }));
  const ids = Array.from({ length: Math.min(n, 50) }, (_, i) => BigInt(n - 1 - i));
  const rows = await Promise.all(ids.map((id) => client.readContract({ ...c, functionName: "order", args: [id] }).then((o) => ({ id, o }))));
  return rows
    .filter(({ o }) => o.owner.toLowerCase() === owner.toLowerCase())
    .map(({ id, o }) => ({
      id,
      kind: (["buy", "create", "sell"] as const)[o.kind],
      state: (["waiting", "filled", "refunded"] as const)[o.state],
      at: Number(o.at),
      basket: o.basket,
      usdHeld: o.usdHeld,
      result: o.result,
    }));
}

export async function cancelDeskOrder(id: bigint, onStep: OnStep) {
  const { desk } = need();
  await run([{ label: "Take the order back", go: () => walletClient().writeContract({ chain, address: desk, abi: deskAbi, functionName: "cancel", args: [id] }) }], onStep);
}
