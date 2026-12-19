// Seeding: i tokens and baskets that are still collecting their seed (SPEC section 5).
//
// An i token seeds at $200 (InverseToken.commitSeed / executeSeed). A basket can be seeded by several
// people through the BasketSeeder (open / commit / fill / refund). Both run a 7-day window from the
// first commitment and refund everyone in full if the target isn't met. This file reads that state for
// the seeding bar and sends the commit, fill and refund transactions. On a chain in preview (no
// deployment) it returns example seeds so the page can be seen before launch.

import { parseAbi, parseUnits, type Address } from "viem";
import { DEPLOYMENT } from "./chains";
import { DEFAULT_CREATOR_FEE_BPS, approveStep, chain, client, factoryAbi, run, type Leg, type OnStep } from "./onchain";
import { walletClient } from "./wallet";

/** Every i token's seed target. Mirrors InverseToken.SEED_TARGET_USD (owner's decision, 19 Dec 2026). */
export const INVERSE_SEED_TARGET_USD = 200;
const WINDOW_SECONDS = 7 * 24 * 3600;

const inverseAbi = parseAbi([
  "function seeded() view returns (bool)",
  "function seedCommitUsd() view returns (uint256)",
  "function seedDeadline() view returns (uint256)",
  "function seedCommitterCount() view returns (uint256)",
  "function seedCommitOf(address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function commitSeed(uint256 usd) returns (uint256)",
  "function executeSeed() returns (uint256)",
  "function refundSeed() returns (uint256)",
]);

const seederAbi = parseAbi([
  "function roundCount() view returns (uint256)",
  "function rounds(uint256) view returns (address creator, uint8 status, uint64 deadline, uint256 targetUsd, uint256 requiredUsd18, uint256 totalUsd, uint256 creatorLockedUsd, address basket)",
  "function committers(uint256) view returns (address[])",
  "function commitOf(uint256, address) view returns (uint256)",
  "function params(uint256) view returns ((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis))",
  "function commit(uint256 id, uint256 amount) returns (uint256)",
  "function fill(uint256 id, uint16[] firstBps) returns (address)",
  "function refund(uint256 id) returns (uint256)",
  "function open((string name, string symbol, address[] tokens, uint16[] weightsBps, uint256[] seedAmounts, uint16 creatorFeeBps, uint8 mode, string thesis) p, uint256 firstCommitUsd) returns (uint256)",
  "error TooSmall(uint256 amount, uint256 minimum)",
]);

export type SeedStatus = "seeding" | "ready" | "seeded" | "refunding";

/** One seed in progress or done, in dollars. `mine` is the connected wallet's commitment. */
export interface Seed {
  kind: "itoken" | "basket";
  id: string; //           i token address, or the basket seed's round number
  name: string;
  symbol: string;
  committedUsd: number;
  targetUsd: number;
  seeders: number;
  deadline: number; //     unix seconds; 0 = the window starts with the first commitment
  status: SeedStatus;
  mineUsd: number;
  creator?: Address;
  basket?: Address; //      the basket once filled
  tokens?: number; //       how many stocks, for a basket
}

const dollarDecimals = () => DEPLOYMENT?.dollar?.decimals ?? 6;
const toUsd = (raw: bigint) => Number(raw) / 10 ** dollarDecimals();

/** Status from the numbers, the same way the contracts decide. */
export function seedStatus(s: { committedUsd: number; targetUsd: number; deadline: number; filled: boolean }, nowSec: number): SeedStatus {
  if (s.filled) return "seeded";
  if (s.deadline !== 0 && nowSec > s.deadline) return s.committedUsd >= s.targetUsd ? "ready" : "refunding";
  return s.committedUsd >= s.targetUsd ? "ready" : "seeding";
}

export async function readInverseSeeds(me?: Address): Promise<Seed[]> {
  const list = Object.entries(DEPLOYMENT?.inverse ?? {});
  if (!DEPLOYMENT || list.length === 0) return previewInverseSeeds();
  const now = Math.floor(Date.now() / 1000);
  return Promise.all(
    list.map(async ([symbol, { token, stock }]) => {
      const c = { address: token, abi: inverseAbi } as const;
      const [filled, committed, deadline, seeders, mine] = await Promise.all([
        client.readContract({ ...c, functionName: "seeded" }),
        client.readContract({ ...c, functionName: "seedCommitUsd" }),
        client.readContract({ ...c, functionName: "seedDeadline" }),
        client.readContract({ ...c, functionName: "seedCommitterCount" }),
        me ? client.readContract({ ...c, functionName: "seedCommitOf", args: [me] }) : Promise.resolve(0n),
      ]);
      const s = { committedUsd: filled ? INVERSE_SEED_TARGET_USD : toUsd(committed), targetUsd: INVERSE_SEED_TARGET_USD, deadline: Number(deadline), filled };
      return {
        kind: "itoken" as const,
        id: token,
        name: `Inverse ${stock}`,
        symbol,
        ...s,
        seeders: Number(seeders),
        status: seedStatus(s, now),
        mineUsd: toUsd(mine),
      };
    }),
  );
}

export async function readBasketSeeds(me?: Address): Promise<Seed[]> {
  const seeder = DEPLOYMENT?.seeder;
  if (!DEPLOYMENT || !seeder) return previewBasketSeeds();
  const c = { address: seeder, abi: seederAbi } as const;
  const n = Number(await client.readContract({ ...c, functionName: "roundCount" }));
  const now = Math.floor(Date.now() / 1000);
  const ids = Array.from({ length: n }, (_, i) => BigInt(i)).reverse();
  return Promise.all(
    ids.map(async (id) => {
      const [r, who, p, mine] = await Promise.all([
        client.readContract({ ...c, functionName: "rounds", args: [id] }),
        client.readContract({ ...c, functionName: "committers", args: [id] }),
        client.readContract({ ...c, functionName: "params", args: [id] }),
        me ? client.readContract({ ...c, functionName: "commitOf", args: [id, me] }) : Promise.resolve(0n),
      ]);
      const [creator, status, deadline, targetUsd, , totalUsd, , basket] = r;
      const filled = status === 2;
      const s = { committedUsd: toUsd(totalUsd), targetUsd: toUsd(targetUsd), deadline: Number(deadline), filled };
      return {
        kind: "basket" as const,
        id: id.toString(),
        name: p.name,
        symbol: p.symbol,
        ...s,
        seeders: who.length,
        status: status === 3 ? "refunding" : seedStatus(s, now),
        mineUsd: toUsd(mine),
        creator,
        basket: filled ? basket : undefined,
        tokens: p.tokens.length,
      } satisfies Seed;
    }),
  );
}

// ------------------------------------------------------------------ actions
function dollar() {
  const d = DEPLOYMENT?.dollar;
  if (!d) throw new Error("This chain has no dollar token set up yet.");
  return d;
}

/** Commit dollars to a seed. For an i token, the transaction that reaches $200 also executes the seed. */
export async function commitToSeed(seed: Seed, usd: number, owner: Address, onStep: OnStep) {
  const d = dollar();
  const amount = parseUnits(usd.toFixed(d.decimals), d.decimals);
  if (seed.kind === "itoken") {
    const token = seed.id as Address;
    const fills = seed.committedUsd + usd >= INVERSE_SEED_TARGET_USD;
    await run(
      [
        approveStep(d.token, d.symbol, token, amount, owner),
        { label: `Seed ${seed.symbol}`, go: () => walletClient().writeContract({ chain, address: token, abi: inverseAbi, functionName: "commitSeed", args: [amount] }) },
        ...(fills
          ? [{ label: `Open ${seed.symbol} for trading`, go: () => walletClient().writeContract({ chain, address: token, abi: inverseAbi, functionName: "executeSeed" }) }]
          : []),
      ],
      onStep,
    );
    return;
  }
  const seeder = DEPLOYMENT!.seeder!;
  await run(
    [
      approveStep(d.token, d.symbol, seeder, amount, owner),
      { label: `Seed ${seed.symbol}`, go: () => walletClient().writeContract({ chain, address: seeder, abi: seederAbi, functionName: "commit", args: [BigInt(seed.id), amount] }) },
    ],
    onStep,
  );
}

/** Fill a basket seed that reached its target (anyone may), or open an i token that reached $200. */
export async function completeSeed(seed: Seed, onStep: OnStep) {
  if (seed.kind === "itoken") {
    await run([{ label: `Open ${seed.symbol} for trading`, go: () => walletClient().writeContract({ chain, address: seed.id as Address, abi: inverseAbi, functionName: "executeSeed" }) }], onStep);
    return;
  }
  const n = seed.tokens ?? 3;
  const firstBps = Array.from({ length: n }, () => 10_000);
  await run(
    [{ label: `Create ${seed.symbol}`, go: () => walletClient().writeContract({ chain, address: DEPLOYMENT!.seeder!, abi: seederAbi, functionName: "fill", args: [BigInt(seed.id), firstBps] }) }],
    onStep,
  );
}

/** Take back a commitment from a seed whose 7 days ran out. */
export async function refundSeed(seed: Seed, onStep: OnStep) {
  if (seed.kind === "itoken") {
    await run([{ label: "Refund", go: () => walletClient().writeContract({ chain, address: seed.id as Address, abi: inverseAbi, functionName: "refundSeed" }) }], onStep);
    return;
  }
  await run([{ label: "Refund", go: () => walletClient().writeContract({ chain, address: DEPLOYMENT!.seeder!, abi: seederAbi, functionName: "refund", args: [BigInt(seed.id)] }) }], onStep);
}

// ------------------------------------------------- starting a shared basket seed
/** The creator's opening commitment: at least 10% of the target, locked until the seed fills or is
 *  refunded. Mirrors BasketSeeder.CREATOR_MIN_BPS. */
export const CREATOR_MIN_SHARE = 0.1;

export interface NewBasketInput {
  name: string;
  symbol: string;
  thesis: string;
  legs: Leg[];
}

function basketArgs(p: NewBasketInput) {
  const legs = [...p.legs].sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));
  return {
    name: p.name,
    symbol: p.symbol,
    tokens: legs.map((l) => l.token),
    weightsBps: legs.map((l) => l.weightBps),
    seedAmounts: legs.map(() => 0n), // one entry per token; the values are ignored until the fill buys them
    creatorFeeBps: DEFAULT_CREATOR_FEE_BPS,
    mode: 0,
    thesis: p.thesis,
  } as const;
}

/** Whether a shared seed can be started on this chain. */
export const canSeedTogether = () => !!(DEPLOYMENT?.seeder && DEPLOYMENT.dollar);

/** The seed target (dollars) for this basket, checked against every creation rule, exactly as
 *  BasketSeeder.open will. Throws with the factory's reason if the basket can't be created. */
export async function sharedSeedTarget(p: NewBasketInput): Promise<{ targetUsd: number; minFirstUsd: number }> {
  if (!DEPLOYMENT) throw new Error("No contracts on this chain yet.");
  const required = await client.readContract({ address: DEPLOYMENT.factory, abi: factoryAbi, functionName: "previewCreate", args: [basketArgs(p)] });
  const d = dollar();
  const unit = 10n ** BigInt(d.decimals);
  const target = (required * unit + 10n ** 18n - 1n) / 10n ** 18n; // rounded up, as the seeder does
  const minFirst = (target * 1_000n + 9_999n) / 10_000n;
  return { targetUsd: toUsd(target), minFirstUsd: toUsd(minFirst) };
}

/** Start a shared basket seed with the creator's opening commitment. Returns the seed's number. */
export async function openBasketSeed(p: NewBasketInput, firstUsd: number, owner: Address, onStep: OnStep): Promise<bigint> {
  const d = dollar();
  const seeder = DEPLOYMENT!.seeder!;
  const amount = parseUnits(firstUsd.toFixed(d.decimals), d.decimals);
  const args = basketArgs(p);
  let id = 0n;
  await run(
    [
      approveStep(d.token, d.symbol, seeder, amount, owner),
      {
        label: "Start the seed",
        go: async () => {
          const sim = await client.simulateContract({ account: owner, address: seeder, abi: seederAbi, functionName: "open", args: [args, amount] });
          id = sim.result;
          return walletClient().writeContract({ chain, address: seeder, abi: seederAbi, functionName: "open", args: [args, amount] });
        },
      },
    ],
    onStep,
  );
  return id;
}

// ------------------------------------------------------------ live i tokens
export interface LiveInverse {
  symbol: string; // iNVDA
  stock: string; //  NVDA
  token: Address;
}

/** The i tokens a basket may hold: only those whose own $200 seed has filled (the factory refuses the
 *  rest, owner's decision, 19 Dec 2026). Read from the factory, so the list matches what it accepts. */
export async function liveInverseTokens(): Promise<LiveInverse[]> {
  const dep = DEPLOYMENT;
  const list = Object.entries(dep?.inverse ?? {});
  if (!dep || list.length === 0) return [];
  const live = await Promise.all(
    list.map(([, { token }]) =>
      client.readContract({ address: dep.factory, abi: factoryAbi, functionName: "inverseLive", args: [token] }).catch(() => false),
    ),
  );
  return list.filter((_, i) => live[i]).map(([symbol, { token, stock }]) => ({ symbol, stock, token }));
}

// --------------------------------------------------------- "fully seeded" alerts
const SEEN_KEY = "calathus-seeded-seen";

function seen(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** Seeds the connected wallet put money into that have filled since it last looked. */
export function newlySeeded(seeds: Seed[]): Seed[] {
  const already = new Set(seen());
  return seeds.filter((s) => s.status === "seeded" && s.mineUsd > 0 && !already.has(`${s.kind}:${s.id}`));
}

export function markSeen(s: Seed) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...seen(), `${s.kind}:${s.id}`])]));
  } catch {
    /* storage blocked: the alert shows again next visit */
  }
}

// ------------------------------------------------------------- preview data
// Examples for a chain without contracts yet, so the page reads right before launch.
const DAY = 24 * 3600;
function previewInverseSeeds(): Seed[] {
  const now = Math.floor(Date.now() / 1000);
  const ex = (symbol: string, stock: string, committed: number, seeders: number, daysLeft: number, mine = 0): Seed => {
    const s = { committedUsd: committed, targetUsd: INVERSE_SEED_TARGET_USD, deadline: committed === 0 ? 0 : now + daysLeft * DAY, filled: committed >= INVERSE_SEED_TARGET_USD };
    return { kind: "itoken", id: symbol, name: `Inverse ${stock}`, symbol, ...s, seeders, status: seedStatus(s, now), mineUsd: mine };
  };
  return [ex("iNVDA", "NVIDIA", 200, 1, 0, 200), ex("iTSLA", "Tesla", 140, 3, 4.5), ex("iMSFT", "Microsoft", 35, 2, 6), ex("iAAPL", "Apple", 0, 0, 7)];
}

function previewBasketSeeds(): Seed[] {
  const now = Math.floor(Date.now() / 1000);
  const s = { committedUsd: 620, targetUsd: 1000, deadline: now + 3 * DAY, filled: false };
  return [{ kind: "basket", id: "0", name: "Short the Hype", symbol: "SHYPE", ...s, seeders: 5, status: seedStatus(s, now), mineUsd: 0, tokens: 4 }];
}

export const windowSeconds = WINDOW_SECONDS;
