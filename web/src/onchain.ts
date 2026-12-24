// Talking to the contracts: reading the baskets a factory has made, and the three things a person
// does: create a basket (with a seed of the stocks), mint shares (paying in the stocks), redeem shares
// (receiving the stocks). All in kind; buying with dollars needs the zap, which isn't built yet.
import { createPublicClient, defineChain, maxUint256, parseAbi, parseEventLogs, type Address, type TransactionReceipt } from "viem";
import { MULTICALL3, multicallBatch, rpcTransport, retryRateLimit, txEnd, txStart } from "./rpc";
import { CURRENT, DEPLOYMENT, LOCAL_FORK, TARGET } from "./chains";
import { walletClient } from "./wallet";
import { unpricedLegs, waitingMinShares } from "./zapLogic";
import { plainRevert, reasonOf } from "./errors";
import { stockByToken } from "./data";

/** Creator fee a new basket gets unless its creator picks another (0 to 0.5% on chain). */
export const DEFAULT_CREATOR_FEE_BPS = 25;

export const chain = defineChain({
  id: TARGET.id,
  name: LOCAL_FORK ? `${CURRENT.name} (local fork)` : CURRENT.name,
  nativeCurrency: CURRENT.gas,
  rpcUrls: { default: { http: [TARGET.rpc] } },
  // Multicall3 sits at the same address on Robinhood Chain and Base (and so on their forks)
  ...(CURRENT.key === "elysium" ? {} : { contracts: { multicall3: { address: MULTICALL3 } } }),
});
export const client = createPublicClient({ chain, transport: rpcTransport(TARGET.rpc), ...(CURRENT.key === "elysium" ? {} : multicallBatch) });

export const factoryAbi = parseAbi([
  "function basketCount() view returns (uint256)",
  "function variantsOf(address[] tokens) view returns (uint256 live, uint256 nextMinSeedUsd)",
  "function MAX_VARIANTS() view returns (uint256)",
  "function hypePriceUsd18() view returns (uint256)",
  "function hypePrice() view returns (uint256 usd18, bool ok)",
  "error TooManyVariants()",
  "error BadThesis(uint256 length)",
  "function baskets(uint256) view returns (address)",
  "function mintable(address) view returns (bool)",
  "function createBasket((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis) p) returns (address)",
  "error ModeNotLive()",
  "error BadName()",
  "error BadTokenCount(uint256 n)",
  "error LengthMismatch()",
  "error NotSorted(uint256 index)",
  "error NotAllowed(address token)",
  "error TooFewStocks(uint256 stocks)",
  "error BadWeight(uint256 index, uint16 weightBps)",
  "error WeightsNotFull(uint256 sum)",
  "error TooMuchCrypto(uint256 cryptoBps)",
  "error CreatorFeeTooHigh(uint16 feeBps)",
  "error BasketTooSimilar(address existing, uint256 gapBps)",
  "error TooManyVariants()",
  "error NoPrice(address token)",
  "error SeedTooSmall(uint256 usd)",
  "error SeedOffWeights(uint256 index, uint256 actualBps, uint16 declaredBps)",
  "error BadTransfer(address token, uint256 expected, uint256 received)",
  "error InverseNotLive(address token)",
  "error TooMuchOutcome(uint256 outcomeBps)",
  "error HypePriceStale()",
  "function inverseLive(address token) view returns (bool)",
  "function rebalancer() view returns (address)",
  "function previewCreate((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis) p) view returns (uint256)",
]);
export const vaultAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function tokens() view returns (address[])",
  "function weights() view returns (uint16[])",
  "function holdings() view returns (uint256[])",
  "function creatorFeeBps() view returns (uint16)",
  "function creator() view returns (address)",
  "function thesis() view returns (string)",
  "function previewMint(uint256 shares) view returns (uint256[])",
  "function previewRedeem(uint256 shares) view returns (uint256[])",
  "function mint(uint256 shares, address receiver, uint256[] maxAmounts) returns (uint256[])",
  "function redeem(uint256 shares, address receiver, uint256[] minAmounts) returns (uint256[])",
  "error ZeroShares()",
  "error TooMuch(uint256 index, uint256 need, uint256 max)",
  "error TooLittle(uint256 index, uint256 got, uint256 min)",
  "error NotMintable(address token)",
  "error BadTransfer(address token, uint256 expected, uint256 received)",
]);
export const erc20Abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
export const zapAbi = parseAbi([
  "error SeedTooSmall(uint256 usd)",
  "error BadThesis(uint256 length)",
  "error HypePriceStale()",
  "error NoPrice(address token)",
  "error BasketTooSimilar(address existing, uint256 gapBps)",
  "error TooManyVariants()",
  "error SeedOffWeights(uint256 index, uint256 actualBps, uint16 declaredBps)",
  "error InverseNotLive(address token)",
  "error TooFewShares(uint256 shares, uint256 minShares)",
  "function zapIn(address basket, uint256 usdIn, uint256[] split, uint16[] firstBps, uint256 minShares, address receiver) returns (uint256 shares)",
  "function zapInOrQueue(address basket, uint256 usdIn, uint256[] split, uint16[] firstBps, uint256 minShares, address receiver) returns (uint256 shares, uint256 id)",
  "function zapOut(address basket, uint256 shares, uint16[] firstBps, uint256 minUsdOut, address receiver) returns (uint256 usdOut)",
  "function legsOpen(address basket) view returns (bool)",
  "function basketFeeBps() view returns (uint16)",
  "function cancelQueuedZap(uint256 id)",
  "function queuedZapHead() view returns (uint256)",
  "function queuedZapCount() view returns (uint256)",
  "function queuedZap(uint256 id) view returns ((address payer, address basket, address receiver, uint128 usdIn, uint64 queuedAt, bool done, uint256 minShares, uint256[] split, uint16[] firstBps))",
  "function ZAP_CANCEL_AFTER() view returns (uint256)",
  "event ZapInQueued(uint256 indexed id, address indexed basket, address indexed payer, uint256 usdIn)",
  "error LegsClosed()",
  "error NotPayer()",
  "error AlreadyDone()",
  "error NotDue()",
  "function zapCreate((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis) p, uint256 usdIn, uint16[] firstBps, uint256 minShares) returns (address basket)",
  "error BadRoute(address token)",
  "error NotZapper()",
  "error BasketTooSimilar(address existing, uint256 gapBps)",
  "error SeedTooSmall(uint256 usd)",
  "error SeedOffWeights(uint256 index, uint256 actualBps, uint16 declaredBps)",
  "error NoPrice(address token)",
  "error BadWeight(uint256 index, uint16 weightBps)",
  "error TooFewStocks(uint256 stocks)",
  "error BadName()",
  "error NotBasket(address basket)",
  "error NoPool(address token)",
  // raised inside an iToken the router mints, so the create can say which rule stopped it
  "error Frozen()",
  "error NotSeeded()",
  "error BadSplit()",
  "error TooFewShares(uint256 shares, uint256 minShares)",
  "error TooLittleOut(uint256 usdOut, uint256 minUsdOut)",
  "error TokenUnavailable(address token)",
  "error ZeroAmount()",
  "error TooMuch(uint256 index, uint256 need, uint256 max)",
  "error NotMintable(address token)",
]);
export const adapterAbi = parseAbi(["function priceOf(address token) view returns (uint256 usdWad, bool ok)"]);

// ------------------------------------------------------------------ reads
export interface LiveBasket {
  address: Address;
  name: string;
  symbol: string;
  supply: bigint;
  tokens: Address[];
  weightsBps: number[];
  holdings: bigint[];
  creatorFeeBps: number;
  creator: Address;
  thesis: string;
}

export async function readBasket(address: Address): Promise<LiveBasket> {
  const c = { address, abi: vaultAbi } as const;
  const [name, symbol, supply, tokens, weights, holdings, creatorFeeBps, creator, thesis] = await Promise.all([
    client.readContract({ ...c, functionName: "name" }),
    client.readContract({ ...c, functionName: "symbol" }),
    client.readContract({ ...c, functionName: "totalSupply" }),
    client.readContract({ ...c, functionName: "tokens" }),
    client.readContract({ ...c, functionName: "weights" }),
    client.readContract({ ...c, functionName: "holdings" }),
    client.readContract({ ...c, functionName: "creatorFeeBps" }),
    client.readContract({ ...c, functionName: "creator" }),
    client.readContract({ ...c, functionName: "thesis" }).catch(() => ""),
  ]);
  return { address, name, symbol, supply, tokens: [...tokens], weightsBps: weights.map(Number), holdings: [...holdings], creatorFeeBps: Number(creatorFeeBps), creator, thesis };
}

export async function readAllBaskets(): Promise<LiveBasket[]> {
  if (!DEPLOYMENT) return [];
  const n = await client.readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "basketCount" });
  const addrs = await Promise.all(
    Array.from({ length: Number(n) }, (_, i) => client.readContract({ address: DEPLOYMENT!.factory, abi: factoryAbi, functionName: "baskets", args: [BigInt(i)] })),
  );
  return Promise.all(addrs.map(readBasket));
}

/** The adapter's price for each token: what the factory will check the seed against. */
export async function pricesOf(tokens: Address[]) {
  if (!DEPLOYMENT) throw new Error("not deployed");
  return Promise.all(
    tokens.map(async (t) => {
      const [px, ok] = await client.readContract({ address: DEPLOYMENT!.adapter, abi: adapterAbi, functionName: "priceOf", args: [t] });
      return { px, ok };
    }),
  );
}

export const totalSupplyOf = (t: Address) => client.readContract({ address: t, abi: erc20Abi, functionName: "totalSupply" });
export const decimalsOf = (t: Address) => client.readContract({ address: t, abi: erc20Abi, functionName: "decimals" });
export const balanceOf = (t: Address, who: Address) => client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [who] });

// ------------------------------------------------------------------ writes
export type Step = { label: string; state: "todo" | "busy" | "done" | "failed"; hash?: string };
export type OnStep = (steps: Step[]) => void;

/** Send each step in turn, waiting for each to land (on `waiter`, this chain's client unless a page
 *  talks to another chain). Returns each step's receipt (null for a step that needed no transaction). */
/** A transaction that was mined but reverted carries no reason in its receipt. Replay it as a call
 *  against the latest state to read why; if the replay passes, say so plainly. */
async function minedRevert(hash: `0x${string}`, label: string): Promise<Error> {
  try {
    const tx = await client.getTransaction({ hash });
    await client.call({ account: tx.from, to: tx.to ?? undefined, data: tx.input, value: tx.value });
    return new Error(`${label} was refused on chain, and trying it again now would pass. Try again.`);
  } catch (e) {
    return new Error(`${label} was refused on chain: ${reasonOf(e, ZAP?.dollar.symbol)}`);
  }
}

export async function run(
  steps: { label: string; go: () => Promise<`0x${string}` | null> }[],
  onStep: OnStep,
  waiter: { waitForTransactionReceipt: (a: { hash: `0x${string}` }) => Promise<TransactionReceipt> } = client,
): Promise<(TransactionReceipt | null)[]> {
  const receipts: (TransactionReceipt | null)[] = [];
  const view: Step[] = steps.map((s) => ({ label: s.label, state: "todo" }));
  const show = () => onStep(view.map((s) => ({ ...s })));
  show();
  txStart(); // the page's polling stands aside while this runs
  try {
  for (let i = 0; i < steps.length; i++) {
    view[i].state = "busy";
    show();
    try {
      // a step refused for RPC load (before anything was sent) is tried again a few seconds later
      const hash = await retryRateLimit(steps[i].go);
      let rc: TransactionReceipt | null = null;
      if (hash) {
        view[i].hash = hash;
        show();
        rc = await waiter.waitForTransactionReceipt({ hash });
        if (rc.status !== "success") throw await minedRevert(hash, steps[i].label);
      }
      receipts.push(rc);
      view[i].state = "done";
      show();
    } catch (e) {
      view[i].state = "failed";
      show();
      throw e;
    }
  }
  } finally {
    txEnd();
  }
  return receipts;
}

/** An approval step, skipped (no transaction) when the allowance already covers it. */
export function approveStep(token: Address, symbol: string, spender: Address, amount: bigint, owner: Address) {
  return {
    label: `Allow ${symbol}`,
    go: async () => {
      const have = await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
      if (have >= amount) return null;
      // One standing approval per spender, as Uniswap's app asks for on its first trade of a token
      // (one approval for a maximum amount, then no approval step again). The wallet shows the
      // amount and lets the user lower it.
      return walletClient().writeContract({ chain, address: token, abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] });
    },
  };
}

export interface Leg {
  token: Address;
  symbol: string;
  weightBps: number;
}

/** Seed amounts for a dollar seed at the adapter's prices: each leg's share of the seed, in its units. */
export async function seedAmounts(legs: Leg[], seedUsd: number) {
  const prices = await pricesOf(legs.map((l) => l.token));
  const bad = legs.filter((_, i) => !prices[i].ok).map((l) => l.symbol);
  if (bad.length) throw new Error(`No usable price right now for ${bad.join(", ")}. Markets may be closed; try again later.`);
  const decs = await Promise.all(legs.map((l) => decimalsOf(l.token)));
  // a hair over the seed, so rounding never lands it under the $10 minimum
  const usdWad = BigInt(Math.round(seedUsd * 100)) * 10n ** 16n + 10n ** 15n;
  return legs.map((l, i) => ((usdWad * BigInt(l.weightBps)) / 10_000n) * 10n ** BigInt(decs[i]) / prices[i].px + 1n);
}

export async function createBasket(p: { name: string; symbol: string; thesis: string; legs: Leg[]; seedUsd: number; owner: Address; mode?: number }, onStep: OnStep): Promise<Address> {
  if (!DEPLOYMENT) throw new Error("not deployed");
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1)); // the factory wants them sorted
  const amounts = await seedAmounts(legs, p.seedUsd);
  const bals = await Promise.all(legs.map((l) => balanceOf(l.token, p.owner)));
  const short = legs.filter((_, i) => bals[i] < amounts[i]).map((l) => l.symbol);
  if (short.length) throw new Error(`Not enough ${short.join(", ")} in your wallet for the seed.`);
  const args = { name: p.name, symbol: p.symbol, tokens: legs.map((l) => l.token), weightsBps: legs.map((l) => l.weightBps), seedAmounts: amounts, creatorFeeBps: DEFAULT_CREATOR_FEE_BPS, mode: p.mode ?? 0, thesis: p.thesis } as const;
  let basket: Address | null = null;
  await run(
    [
      ...legs.map((l, i) => approveStep(l.token, l.symbol, DEPLOYMENT!.factory, amounts[i], p.owner)),
      {
        label: "Create the basket",
        go: async () => {
          const sim = await client.simulateContract({ account: p.owner, address: DEPLOYMENT!.factory, abi: factoryAbi, functionName: "createBasket", args: [args] });
          basket = sim.result;
          return walletClient().writeContract({ ...sim.request, chain });
        },
      },
    ],
    onStep,
  );
  return basket!;
}

export async function mintShares(b: LiveBasket, symbols: string[], shares: bigint, owner: Address, onStep: OnStep) {
  const need = await client.readContract({ address: b.address, abi: vaultAbi, functionName: "previewMint", args: [shares] });
  const bals = await Promise.all(b.tokens.map((t) => balanceOf(t, owner)));
  const short = b.tokens.filter((_, i) => bals[i] < need[i]).map((_, i) => symbols[i]);
  if (short.length) throw new Error(`Not enough ${short.join(", ")} in your wallet.`);
  await run(
    [
      ...b.tokens.map((t, i) => approveStep(t, symbols[i], b.address, need[i], owner)),
      {
        label: "Mint shares",
        go: () => walletClient().writeContract({ chain, address: b.address, abi: vaultAbi, functionName: "mint", args: [shares, owner, need.map((x) => x + x / 1000n + 1n)] }),
      },
    ],
    onStep,
  );
}

export async function redeemShares(b: LiveBasket, shares: bigint, owner: Address, onStep: OnStep) {
  const out = await client.readContract({ address: b.address, abi: vaultAbi, functionName: "previewRedeem", args: [shares] });
  await run(
    [
      {
        label: "Redeem shares",
        go: () => walletClient().writeContract({ chain, address: b.address, abi: vaultAbi, functionName: "redeem", args: [shares, owner, out.map((x) => x - x / 1000n)] }),
      },
    ],
    onStep,
  );
}

// ------------------------------------------------------------------ zaps: buy, sell and create with the chain's dollar
export const ZAP = DEPLOYMENT?.zap && DEPLOYMENT.dollar ? { router: DEPLOYMENT.zap, dollar: DEPLOYMENT.dollar } : null;
/** The router's fee on a basket buy or sale, as a fraction. 0.25% at launch (ZapRouter.basketFeeBps,
 *  SPEC 4.4); read from the router on every basket reload, since the guardian can change it. */
export const ROUTER_FEE = { basket: 0.0025 };
export async function loadRouterFee() {
  if (!ZAP) return;
  const bps = await client.readContract({ address: ZAP.router, abi: zapAbi, functionName: "basketFeeBps" });
  ROUTER_FEE.basket = Number(bps) / 10_000;
}
// how much of each stock's order goes through its first (deepest) route; above $5k the app also tries
// splitting with the second route, and keeps whichever the simulation says gives more
const SPLITS = [10_000, 7_000, 5_000];
const SPLIT_FROM_USD = 5_000;

/** The chain's i tokens (lowercase addresses). The router mints them at NAV, so they need no pool. */
const INVERSE = new Set(Object.values(DEPLOYMENT?.inverse ?? {}).map((x) => x.token.toLowerCase()));
/** The chain's i tokens by lowercase address, with their symbol (iTSLA). */
export const INVERSE_LEGS = new Map(Object.entries(DEPLOYMENT?.inverse ?? {}).map(([symbol, x]) => [x.token.toLowerCase(), { symbol, stock: x.stock }]));

/** Each i token's NAV per share in dollars, from the price adapter. While an i token is settling a
 *  transfer the adapter says the price is not usable for minting, but the number is still its NAV
 *  estimate, which is what a page or a waiting buy's minimum needs. A token with no NAV is left out. */
export async function readInversePrices(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!DEPLOYMENT || !INVERSE.size) return out;
  const tokens = [...INVERSE] as Address[];
  const prices = await pricesOf(tokens);
  tokens.forEach((t, i) => {
    if (prices[i].px > 0n) out.set(t, Number(prices[i].px) / 1e18);
  });
  return out;
}
export const hasInverseLeg = (tokens: Address[]) => tokens.some((t) => INVERSE.has(t.toLowerCase()));

/** Stocks without a dollar route: a basket holding one can't be zapped (in kind still works). */
export function unzappable(tokens: Address[]): Address[] {
  if (!ZAP || !DEPLOYMENT) return tokens;
  const routed = new Set(Object.values(DEPLOYMENT.markets).filter((m) => m.routes?.length).map((m) => m.token.toLowerCase()));
  return tokens.filter((t) => !routed.has(t.toLowerCase()) && !INVERSE.has(t.toLowerCase()));
}

/** How to divide the dollars: each leg's dollar value inside the basket, at the adapter's prices
 *  (in 1e18 dollars). A stock needs a usable price; an i token only needs a NAV, since one that is
 *  settling a transfer is still priced at its NAV estimate and the buy waits for it. */
async function splitOf(b: LiveBasket) {
  const prices = await pricesOf(b.tokens);
  const bad = unpricedLegs(b.tokens, prices, (t) => INVERSE.has(t.toLowerCase()));
  if (bad.length) {
    const names = bad.map((t) => INVERSE_LEGS.get(t.toLowerCase())?.symbol ?? stockByToken(t)?.ticker ?? `${t.slice(0, 6)}…`);
    throw new Error(`No usable price right now for ${names.join(", ")} in ${b.symbol}. Markets may be closed; try again later.`);
  }
  const decs = await Promise.all(b.tokens.map(decimalsOf));
  return b.tokens.map((_, i) => (b.holdings[i] * prices[i].px) / 10n ** BigInt(decs[i]));
}

export const dollarBalance = (who: Address) => (ZAP ? balanceOf(ZAP.dollar.token, who) : Promise.resolve(0n));

type Sim = { result: bigint; firstBps: number[] };

/** Simulate a zap with each route split worth trying, keep the best. */
async function best(n: number, usdSize: number, sim: (firstBps: number[]) => Promise<bigint>): Promise<Sim> {
  const tries = usdSize >= SPLIT_FROM_USD ? SPLITS : SPLITS.slice(0, 1);
  let top: Sim | null = null;
  let lastErr: unknown = null;
  for (const f of tries) {
    const firstBps = Array.from({ length: n }, () => f);
    try {
      const result = await sim(firstBps);
      if (!top || result > top.result) top = { result, firstBps };
    } catch (e) {
      lastErr = e;
    }
  }
  if (!top) throw lastErr;
  return top;
}

const withSlippage = (x: bigint, slippage: number) => (x * BigInt(Math.round((1 - slippage) * 10_000))) / 10_000n;
const usdNum = (x: bigint) => Number(x) / 10 ** (ZAP?.dollar.decimals ?? 6);

function simIn(b: LiveBasket, usdIn: bigint, split: bigint[], owner: Address) {
  return best(b.tokens.length, usdNum(usdIn), async (f) => (await client.simulateContract({ account: owner, address: ZAP!.router, abi: zapAbi, functionName: "zapIn", args: [b.address, usdIn, split, f, 1n, owner] })).result);
}
function simOut(b: LiveBasket, shares: bigint, owner: Address, navUsd: number) {
  return best(b.tokens.length, (Number(shares) / 1e18) * navUsd, async (f) => (await client.simulateContract({ account: owner, address: ZAP!.router, abi: zapAbi, functionName: "zapOut", args: [b.address, shares, f, 1n, owner] })).result);
}

/** Buy shares with dollars. The swaps are simulated first; the zap then insists on at least
 *  (1 − slippage) of the simulated shares, or it reverts and nothing is spent.
 *
 *  A basket with an i token uses zapInOrQueue. The app first asks the router whether every i token
 *  is taking money (legsOpen). If so, the buy is simulated like any other, and a failed simulation is
 *  shown as an error, not queued. If an i token is paused or settling a transfer, nothing can be
 *  simulated, so the buy is sent to wait with a minimum from the basket's NAV on chain; the router
 *  fills it once the leg reopens (fillQueuedZap, run by the keeper). Whether it waited is read from
 *  the receipt's ZapInQueued event, not guessed, since a leg can close between the check and the
 *  block. The buyer can take a waiting buy back after an hour (reclaimWaitingBuy). */
export async function zapIn(b: LiveBasket, usdIn: bigint, owner: Address, slippage: number, onStep: OnStep): Promise<{ shares: bigint; waiting: boolean; queueId: bigint | null }> {
  if (!ZAP) throw new Error("No zap on this chain.");
  const router = ZAP.router;
  const split = await splitOf(b);
  const queue = hasInverseLeg(b.tokens);
  let got = 0n;
  const receipts = await run(
    [
      approveStep(ZAP.dollar.token, ZAP.dollar.symbol, router, usdIn, owner),
      {
        label: `Mint ${b.symbol}`,
        go: async () => {
          if (!queue) {
            const s = await simIn(b, usdIn, split, owner);
            got = s.result;
            return walletClient().writeContract({ chain, address: router, abi: zapAbi, functionName: "zapIn", args: [b.address, usdIn, split, s.firstBps, withSlippage(s.result, slippage), owner] });
          }
          const open = await client.readContract({ address: router, abi: zapAbi, functionName: "legsOpen", args: [b.address] });
          let firstBps = b.tokens.map(() => 10_000);
          let minShares: bigint;
          if (open) {
            const s = await simIn(b, usdIn, split, owner); // a failure here is a real error: shown, not queued
            got = s.result;
            firstBps = s.firstBps;
            minShares = withSlippage(s.result, slippage);
          } else {
            // nothing can be simulated while a leg is closed: the minimum comes from the basket's NAV on chain
            minShares = waitingMinShares({
              usdIn,
              dollarDecimals: ZAP!.dollar.decimals,
              routerFeeBps: Math.round(ROUTER_FEE.basket * 10_000),
              creatorFeeBps: b.creatorFeeBps,
              supply: b.supply,
              legValuesWad: split,
              slippageBps: Math.round(slippage * 10_000),
            });
            if (minShares === 0n) throw new Error(`${b.symbol}'s price isn't available right now. Try again in a minute.`);
          }
          return walletClient().writeContract({ chain, address: router, abi: zapAbi, functionName: "zapInOrQueue", args: [b.address, usdIn, split, firstBps, minShares, owner] });
        },
      },
    ],
    onStep,
  );
  const rc = receipts[receipts.length - 1];
  const queued = rc ? parseEventLogs({ abi: zapAbi, eventName: "ZapInQueued", logs: rc.logs }).find((l) => l.address.toLowerCase() === router.toLowerCase()) : undefined;
  if (queued) return { shares: 0n, waiting: true, queueId: queued.args.id };
  return { shares: got, waiting: false, queueId: null };
}

export interface WaitingBuy {
  id: bigint;
  basket: Address;
  usdIn: bigint;
  queuedAt: number; // unix seconds
  reclaimAt: number; // unix seconds: the buyer can take it back from then
}

/** The buyer's basket buys still waiting in the router, read from the chain, so they show after a
 *  reload or on another device. The queue's head skips everything already filled or taken back, so
 *  this reads from the head to the end, a page at a time. */
export async function waitingBuys(owner: Address, basket?: Address): Promise<WaitingBuy[]> {
  if (!ZAP) return [];
  const c = { address: ZAP.router, abi: zapAbi } as const;
  const [head, count, after] = await Promise.all([
    client.readContract({ ...c, functionName: "queuedZapHead" }),
    client.readContract({ ...c, functionName: "queuedZapCount" }),
    client.readContract({ ...c, functionName: "ZAP_CANCEL_AFTER" }),
  ]);
  const out: WaitingBuy[] = [];
  for (let from = head; from < count; from += 100n) {
    const ids: bigint[] = [];
    for (let i = from; i < count && i < from + 100n; i++) ids.push(i);
    const rows = await Promise.all(ids.map((id) => client.readContract({ ...c, functionName: "queuedZap", args: [id] })));
    rows.forEach((q, k) => {
      if (q.done || q.payer.toLowerCase() !== owner.toLowerCase()) return;
      if (basket && q.basket.toLowerCase() !== basket.toLowerCase()) return;
      out.push({ id: ids[k], basket: q.basket, usdIn: q.usdIn, queuedAt: Number(q.queuedAt), reclaimAt: Number(q.queuedAt) + Number(after) });
    });
  }
  return out;
}

/** Take back the dollars of a buy that is still waiting an hour after it was sent (payer only). */
export async function reclaimWaitingBuy(id: bigint, onStep: OnStep) {
  if (!ZAP) throw new Error("No zap on this chain.");
  const router = ZAP.router;
  await run(
    [
      {
        label: "Take your dollars back",
        go: async () => {
          const sim = await client.simulateContract({ account: walletClient().account!, address: router, abi: zapAbi, functionName: "cancelQueuedZap", args: [id] });
          return walletClient().writeContract({ ...sim.request, chain });
        },
      },
    ],
    onStep,
  );
}

/** Sell shares for dollars, with the same simulate-then-protect rule. */
export async function zapOut(b: LiveBasket, shares: bigint, owner: Address, navUsd: number, slippage: number, onStep: OnStep): Promise<bigint> {
  if (!ZAP) throw new Error("No zap on this chain.");
  let got = 0n;
  await run(
    [
      approveStep(b.address, b.symbol, ZAP.router, shares, owner),
      {
        label: `Redeem ${b.symbol}`,
        go: async () => {
          const s = await simOut(b, shares, owner, navUsd);
          got = s.result;
          return walletClient().writeContract({ chain, address: ZAP.router, abi: zapAbi, functionName: "zapOut", args: [b.address, shares, s.firstBps, withSlippage(s.result, slippage), owner] });
        },
      },
    ],
    onStep,
  );
  return got;
}

/** A live quote, when the wallet already allows the router: the exact shares or dollars right now. */
export async function quoteZap(b: LiveBasket, side: "buy" | "sell", amount: bigint, owner: Address, navUsd: number): Promise<bigint | null> {
  if (!ZAP) return null;
  try {
    return side === "buy" ? (await simIn(b, amount, await splitOf(b), owner)).result : (await simOut(b, amount, owner, navUsd)).result;
  } catch {
    return null; // not approved yet, or not enough balance: the panel shows an estimate instead
  }
}

/** Create a basket with dollars: the router buys the seed at the weights and creates it for you. */
/** A plain-text revert (a token's require message) in words. */
export function revertWords(msg: string): string {
  return plainRevert(msg, ZAP?.dollar.symbol);
}

/** A basket-creation revert in words, where the contract says why. */
function createReason(e: unknown): string | null {
  const err = (e as { walk?: (f: (x: unknown) => boolean) => unknown }).walk?.((x) => !!(x as { data?: { errorName?: string } })?.data?.errorName) as { data?: { errorName: string; args?: readonly unknown[] } } | undefined;
  const d = err?.data;
  if (!d) return reasonOf(e, ZAP?.dollar.symbol);
  const usd = (x: unknown) => `$${(Number(x as bigint) / 1e18).toFixed(2)}`;
  switch (d.errorName) {
    case "SeedTooSmall":
      return `After the 1% seed fee and pool costs the seed comes to ${usd(d.args?.[0])}, under this basket's minimum. Seed a little more.`;
    case "BadThesis":
      return "The thesis has to be 40 to 1,000 characters.";
    case "HypePriceStale":
      return "The factory's HYPE price is more than a day old, so baskets can't be created right now.";
    case "BasketTooSimilar":
      return "A live basket already holds these stocks at nearly the same weights. Move a weight by 10 points or more.";
    case "TooManyVariants":
      return "These holdings already have the most live baskets allowed.";
    case "InverseNotLive":
      return "One of the iTokens hasn't finished its seed yet, so it can't go into a basket.";
    case "NoPrice":
      return "One of the holdings has no fresh price right now. Try again in a minute.";
    case "NoPool":
      return "One of the stocks has no dollar pool on this router yet, so the seed can't be swapped into it.";
    case "NotSeeded":
      return "One of the iTokens hasn't finished its seed yet, so it can't go into a basket.";
    case "Frozen":
      return "One of the iTokens is paused while its money moves between chains. Try again once it reopens.";
  }
  // everything else through the shared reader, so the reason reads the same as on every other screen
  return reasonOf(e, ZAP?.dollar.symbol);
}

export async function zapCreate(p: { name: string; symbol: string; thesis: string; legs: Leg[]; usdIn: bigint; owner: Address; mode?: number }, slippage: number, onStep: OnStep): Promise<Address> {
  if (!ZAP) throw new Error("No zap on this chain.");
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
  const args = { name: p.name, symbol: p.symbol, tokens: legs.map((l) => l.token), weightsBps: legs.map((l) => l.weightBps), seedAmounts: legs.map(() => 0n), creatorFeeBps: DEFAULT_CREATOR_FEE_BPS, mode: p.mode ?? 0, thesis: p.thesis } as const;
  let basket: Address | null = null;
  await run(
    [
      approveStep(ZAP.dollar.token, ZAP.dollar.symbol, ZAP.router, p.usdIn, p.owner),
      {
        label: "Create the basket",
        go: async () => {
          const firstBps = legs.map(() => 10_000);
          const sim = await client.simulateContract({ account: p.owner, address: ZAP.router, abi: zapAbi, functionName: "zapCreate", args: [args, p.usdIn, firstBps, 1n] }).catch((e) => {
            throw new Error(createReason(e) ?? (e as Error).message);
          });
          basket = sim.result;
          // the shares you'd get are about the seed's value at $10 a share; protect that with the slippage
          const expected = (p.usdIn * 10n ** 12n * 998n) / 1000n / 10n; // 18-dp shares for a 6-dp dollar seed
          return walletClient().writeContract({ chain, address: ZAP.router, abi: zapAbi, functionName: "zapCreate", args: [args, p.usdIn, firstBps, withSlippage(expected, slippage + 0.01)] });
        },
      },
    ],
    onStep,
  );
  return basket!;
}

/** How many live baskets already hold exactly these stocks, and the seed (USD) the next one needs. */
/** Variations of these holdings, the seed the next one needs, and the HYPE price the factory holds:
 *  a new basket's seed must also reach the larger of 1 HYPE at that price and $12 over its smallest
 *  weight (BasketFactory.seedTargetFor). */
export async function variantsOf(tokens: Address[]): Promise<{ live: number; max: number; nextSeedUsd: number | null; hypeUsd: number | null }> {
  if (!DEPLOYMENT) return { live: 0, max: 5, nextSeedUsd: 10, hypeUsd: null };
  const sorted = [...tokens].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const factory = DEPLOYMENT.factory;
  const [[live, next], max, hype] = await Promise.all([
    client.readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "variantsOf", args: [sorted] }),
    client.readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "MAX_VARIANTS" }),
    // the factory's own HYPE price (from its adapter, or the owner's fallback); older factories only have hypePriceUsd18
    client
      .readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "hypePrice" })
      .then(([p, ok]) => (ok ? p : 0n))
      .catch(() => client.readContract({ address: factory, abi: factoryAbi, functionName: "hypePriceUsd18" }).catch(() => 0n)),
  ]);
  return { live: Number(live), max: Number(max), nextSeedUsd: next > 10n ** 40n ? null : Number(next) / 1e18, hypeUsd: hype > 0n ? Number(hype) / 1e18 : null };
}

// ------------------------------------------------------------------ the visitor's positions
export const owedAbi = parseAbi([
  "function owed(address receiver, address token) view returns (uint256)",
  "function claimOwed(address token, address to) returns (uint256)",
]);

export interface Position {
  basket: LiveBasket;
  shares: bigint;
  owed: { token: Address; amount: bigint }[]; // set aside at a redemption while the token was paused
}

/** Every live basket the wallet holds shares of, or is owed tokens by: one batched read. */
export async function readPositions(owner: Address, baskets: LiveBasket[]): Promise<Position[]> {
  if (!baskets.length) return [];
  const calls = baskets.flatMap((b) => [
    { address: b.address, abi: vaultAbi, functionName: "balanceOf" as const, args: [owner] as const },
    ...b.tokens.map((t) => ({ address: b.address, abi: owedAbi, functionName: "owed" as const, args: [owner, t] as const })),
  ]);
  const res = await client.multicall({ contracts: calls, allowFailure: true, batchSize: 64_000 });
  const out: Position[] = [];
  let k = 0;
  for (const b of baskets) {
    const shares = res[k++];
    const owed = b.tokens.map((t) => ({ token: t, amount: (res[k++].result as bigint | undefined) ?? 0n })).filter((o) => o.amount > 0n);
    const sh = (shares.result as bigint | undefined) ?? 0n;
    if (sh > 0n || owed.length) out.push({ basket: b, shares: sh, owed });
  }
  return out;
}

export async function claimOwed(basket: Address, token: Address, owner: Address, onStep: OnStep) {
  await run([{ label: "Claim", go: () => walletClient().writeContract({ chain, address: basket, abi: owedAbi, functionName: "claimOwed", args: [token, owner] }) }], onStep);
}

// ------------------------------------------------------------------ the Funding League
export const leagueAbi = parseAbi([
  "function currentRound() view returns (uint32)",
  "function roundStart(uint32) view returns (uint256)",
  "function roundEnd(uint32) view returns (uint256)",
  "function fundingPpm() view returns (uint256)",
  "function leagueBasketCount() view returns (uint256)",
  "function leagueBaskets(uint256) view returns (address)",
  "function eligibleIn(address, uint32) view returns (uint256)",
  "function leftover(address, uint32) view returns (uint256)",
  "function nextId() view returns (uint256)",
  "function finalizedThrough() view returns (uint32)",
  "function positions(uint256) view returns (address owner, address basket, uint128 principal, uint128 paid, uint32 start, uint32 claimedThrough)",
  "function claimable(uint256) view returns (uint256 usdOwed, uint256 sharesLeft)",
  "function stake(address basket, uint256 shares) returns (uint256 id)",
  "function claim(uint256 id) returns (uint256)",
  "function unstake(uint256 id) returns (uint256 sharesBack, uint256 usdPaid)",
  "error NotBasket()",
  "error NotOwner()",
  "error TooManyBaskets()",
]);
export const LEAGUE = DEPLOYMENT?.league ?? null;

export interface LeagueState {
  round: number;
  start: number;
  end: number;
  fundingPpm: number;
  baskets: { address: Address; counted: bigint; leftover: bigint }[];
}

export async function readLeague(): Promise<LeagueState | null> {
  if (!LEAGUE) return null;
  const c = { address: LEAGUE, abi: leagueAbi } as const;
  const [round, n, ppm] = await Promise.all([
    client.readContract({ ...c, functionName: "currentRound" }),
    client.readContract({ ...c, functionName: "leagueBasketCount" }),
    client.readContract({ ...c, functionName: "fundingPpm" }),
  ]);
  const r = Math.max(1, round);
  const [start, end] = await Promise.all([client.readContract({ ...c, functionName: "roundStart", args: [r] }), client.readContract({ ...c, functionName: "roundEnd", args: [r] })]);
  const addrs = await Promise.all(Array.from({ length: Number(n) }, (_, i) => client.readContract({ ...c, functionName: "leagueBaskets", args: [BigInt(i)] })));
  const baskets = await Promise.all(
    addrs.map(async (a) => ({
      address: a,
      counted: await client.readContract({ ...c, functionName: "eligibleIn", args: [a, r] }),
      leftover: await client.readContract({ ...c, functionName: "leftover", args: [a, r] }),
    })),
  );
  return { round, start: Number(start), end: Number(end), fundingPpm: Number(ppm), baskets };
}

export interface StakePosition {
  id: bigint;
  basket: Address;
  principal: bigint;
  start: number;
  usdOwed: bigint;
  sharesLeft: bigint;
}

/** This wallet's League positions (a scan of every position id: fine for a young League). */
export async function readStakes(owner: Address): Promise<StakePosition[]> {
  if (!LEAGUE) return [];
  const c = { address: LEAGUE, abi: leagueAbi } as const;
  const next = Number(await client.readContract({ ...c, functionName: "nextId" }));
  const ids = Array.from({ length: next - 1 }, (_, i) => BigInt(i + 1));
  const pos = await client.multicall({ contracts: ids.map((id) => ({ ...c, functionName: "positions" as const, args: [id] as const })), allowFailure: true, batchSize: 64_000 });
  const me = owner.toLowerCase();
  const mine = ids.filter((_, i) => pos[i].status === "success" && String((pos[i].result as readonly unknown[])[0]).toLowerCase() === me);
  return Promise.all(
    mine.map(async (id) => {
      const p = (await client.readContract({ ...c, functionName: "positions", args: [id] })) as readonly [Address, Address, bigint, bigint, number, number];
      const [usdOwed, sharesLeft] = await client.readContract({ ...c, functionName: "claimable", args: [id] });
      return { id, basket: p[1], principal: p[2], start: Number(p[4]), usdOwed, sharesLeft };
    }),
  );
}

export async function leagueStake(basket: Address, shares: bigint, owner: Address, onStep: OnStep) {
  if (!LEAGUE) throw new Error("No League on this chain.");
  await run(
    [approveStep(basket, "shares", LEAGUE, shares, owner), { label: "Stake", go: () => walletClient().writeContract({ chain, address: LEAGUE, abi: leagueAbi, functionName: "stake", args: [basket, shares] }) }],
    onStep,
  );
}
export async function leagueClaim(id: bigint, onStep: OnStep) {
  await run([{ label: "Claim prizes", go: () => walletClient().writeContract({ chain, address: LEAGUE!, abi: leagueAbi, functionName: "claim", args: [id] }) }], onStep);
}
export async function leagueUnstake(id: bigint, onStep: OnStep) {
  await run([{ label: "Unstake", go: () => walletClient().writeContract({ chain, address: LEAGUE!, abi: leagueAbi, functionName: "unstake", args: [id] }) }], onStep);
}

/** Whether this chain's factory takes Balanced baskets (BasketVault.Mode.REBALANCER). Its owner turns
 *  this on; until then the factory refuses them, so the builder only offers Wild. */
/** Which of these tokens the basket factory takes (listed and not paused). Outcome tokens are listed
 *  one by one by the factory's owner, as Kind.OUTCOME. */
export async function factoryTakes(tokens: Address[]): Promise<Record<string, boolean>> {
  if (!DEPLOYMENT || !tokens.length) return {};
  const dep = DEPLOYMENT;
  const ok = await Promise.all(tokens.map((t) => client.readContract({ address: dep.factory, abi: factoryAbi, functionName: "mintable", args: [t] }).catch(() => false)));
  return Object.fromEntries(tokens.map((t, i) => [t.toLowerCase(), ok[i]]));
}

/** Turn a settled outcome token in a basket into USDC (a winner) or drop it (a loser). Anyone may call it. */
export async function settleBasketOutcome(basket: Address, token: Address, onStep: OnStep) {
  await run(
    [{ label: "Settle the outcome", go: () => walletClient().writeContract({ chain, address: basket, abi: settleAbi, functionName: "settleOutcome", args: [token] }) }],
    onStep,
  );
}
const settleAbi = parseAbi(["function settleOutcome(address token) returns (uint256)", "function tokens() view returns (address[])", "error NotOutcome(address token)", "error NotSettled(address token)"]);

/** A basket's holdings, by address. */
export async function basketTokens(basket: Address): Promise<Address[]> {
  return [...(await client.readContract({ address: basket, abi: settleAbi, functionName: "tokens" }))];
}

export async function rebalancerLive(): Promise<boolean> {
  if (!DEPLOYMENT) return false;
  // Balanced baskets are on once the factory names its rebalancer (BasketRebalancer)
  const r = await client.readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "rebalancer" }).catch(() => null);
  return !!r && !/^0x0+$/.test(r);
}
