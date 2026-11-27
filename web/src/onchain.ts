// Talking to the contracts: reading the baskets a factory has made, and the three things a person
// does: create a basket (with a seed of the stocks), mint shares (paying in the stocks), redeem shares
// (receiving the stocks). All in kind; buying with dollars needs the zap, which isn't built yet.
import { createPublicClient, defineChain, http, parseAbi, maxUint256, type Address } from "viem";
import { CURRENT, DEPLOYMENT, LOCAL_FORK, TARGET } from "./chains";
import { walletClient } from "./wallet";

export const chain = defineChain({
  id: TARGET.id,
  name: LOCAL_FORK ? `${CURRENT.name} (local fork)` : CURRENT.name,
  nativeCurrency: CURRENT.gas,
  rpcUrls: { default: { http: [TARGET.rpc] } },
});
export const client = createPublicClient({ chain, transport: http(TARGET.rpc) });

export const factoryAbi = parseAbi([
  "function basketCount() view returns (uint256)",
  "function baskets(uint256) view returns (address)",
  "function mintable(address) view returns (bool)",
  "function createBasket((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode) p) returns (address)",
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
]);
export const vaultAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function tokens() view returns (address[])",
  "function weights() view returns (uint16[])",
  "function holdings() view returns (uint256[])",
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
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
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
}

export async function readBasket(address: Address): Promise<LiveBasket> {
  const c = { address, abi: vaultAbi } as const;
  const [name, symbol, supply, tokens, weights, holdings] = await Promise.all([
    client.readContract({ ...c, functionName: "name" }),
    client.readContract({ ...c, functionName: "symbol" }),
    client.readContract({ ...c, functionName: "totalSupply" }),
    client.readContract({ ...c, functionName: "tokens" }),
    client.readContract({ ...c, functionName: "weights" }),
    client.readContract({ ...c, functionName: "holdings" }),
  ]);
  return { address, name, symbol, supply, tokens: [...tokens], weightsBps: weights.map(Number), holdings: [...holdings] };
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

export const decimalsOf = (t: Address) => client.readContract({ address: t, abi: erc20Abi, functionName: "decimals" });
export const balanceOf = (t: Address, who: Address) => client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [who] });

// ------------------------------------------------------------------ writes
export type Step = { label: string; state: "todo" | "busy" | "done" | "failed"; hash?: string };
export type OnStep = (steps: Step[]) => void;

async function run(steps: { label: string; go: () => Promise<`0x${string}` | null> }[], onStep: OnStep) {
  const view: Step[] = steps.map((s) => ({ label: s.label, state: "todo" }));
  const show = () => onStep(view.map((s) => ({ ...s })));
  show();
  for (let i = 0; i < steps.length; i++) {
    view[i].state = "busy";
    show();
    try {
      const hash = await steps[i].go();
      if (hash) {
        view[i].hash = hash;
        show();
        const rc = await client.waitForTransactionReceipt({ hash });
        if (rc.status !== "success") throw new Error(`${steps[i].label} failed on chain`);
      }
      view[i].state = "done";
      show();
    } catch (e) {
      view[i].state = "failed";
      show();
      throw e;
    }
  }
}

/** An approval step, skipped (no transaction) when the allowance already covers it. */
function approveStep(token: Address, symbol: string, spender: Address, amount: bigint, owner: Address) {
  return {
    label: `Allow ${symbol}`,
    go: async () => {
      const have = await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
      if (have >= amount) return null;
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

export async function createBasket(p: { name: string; symbol: string; legs: Leg[]; seedUsd: number; owner: Address }, onStep: OnStep): Promise<Address> {
  if (!DEPLOYMENT) throw new Error("not deployed");
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1)); // the factory wants them sorted
  const amounts = await seedAmounts(legs, p.seedUsd);
  const bals = await Promise.all(legs.map((l) => balanceOf(l.token, p.owner)));
  const short = legs.filter((_, i) => bals[i] < amounts[i]).map((l) => l.symbol);
  if (short.length) throw new Error(`Not enough ${short.join(", ")} in your wallet for the seed.`);
  const args = { name: p.name, symbol: p.symbol, tokens: legs.map((l) => l.token), weightsBps: legs.map((l) => l.weightBps), seedAmounts: amounts, creatorFeeBps: 0, mode: 0 } as const;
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
