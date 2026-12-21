// Seeding: i tokens and baskets that are still collecting their seed (SPEC section 5).
//
// An i token seeds at $200 (InverseToken.commitSeed / executeSeed). A basket can be seeded by several
// people through the BasketSeeder (open / commit / fill / refund). Both run a 7-day window from the
// first commitment and refund everyone in full if the target isn't met. This file reads that state for
// the seeding bar and sends the commit, fill and refund transactions. Example seeds come back only on
// a chain in preview (no deployment at all) so the page can be seen before launch. A live deployment
// with nothing seeding yet returns empty lists, never examples. The pure rules live in seedingLogic.ts.

import { parseAbi, parseUnits, type Address } from "viem";
import { DEPLOYMENT, TARGET } from "./chains";
import { DEFAULT_CREATOR_FEE_BPS, approveStep, chain, client, factoryAbi, run, type Leg, type OnStep } from "./onchain";
import {
  assertSeedable,
  commitmentKey,
  eventScanFromBlock,
  examplesAllowed,
  filterNewlySeeded,
  netSeedCommitUsd,
  resolveMineUsd,
  seedKey,
  seedStatus,
  withCommitment,
  type CommitmentRecords,
  type Seed,
} from "./seedingLogic";
import { walletClient } from "./wallet";

export { seedStatus, type Seed, type SeedLeg, type SeedStatus } from "./seedingLogic";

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
  "event SeedCommitted(address indexed payer, address indexed receiver, uint256 usd, uint256 totalCommitUsd)",
  "event SeedRefunded(address indexed owner, uint256 usd)",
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

const dollarDecimals = () => DEPLOYMENT?.dollar?.decimals ?? 6;
const toUsd = (raw: bigint) => Number(raw) / 10 ** dollarDecimals();

// ------------------------------------------- remembering an i token commitment
// executeSeed zeroes seedCommitOf as it issues shares, so after an i token fills the
// contract no longer says what the connected wallet put in, and the fully seeded alert
// would never fire. The commitment is remembered in this browser instead, synced from
// the contract on every read before the fill and recorded by the commit action itself,
// because the commit that reaches $200 executes in the same flow with no read between.
// Basket seeds need none of this. BasketSeeder.fill leaves commitOf in place.
const COMMITMENTS_KEY = "calathus-seed-commitments";

function commitmentRecords(): CommitmentRecords {
  try {
    const raw = JSON.parse(localStorage.getItem(COMMITMENTS_KEY) ?? "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function rememberCommitment(wallet: Address, token: Address, usd: number) {
  try {
    const records = commitmentRecords();
    const key = commitmentKey(TARGET.id, wallet, token);
    if (records[key] === (usd > 0 ? usd : undefined)) return; // already exact, polls stay read only
    localStorage.setItem(COMMITMENTS_KEY, JSON.stringify(withCommitment(records, key, usd)));
  } catch {
    /* storage blocked: the event recovery below is the fallback */
  }
}

function recordedCommitment(wallet: Address, token: Address): number | undefined {
  return commitmentRecords()[commitmentKey(TARGET.id, wallet, token)];
}

// Recovery for a seeder with no local record, for example one who committed from
// another browser. The events survive executeSeed. The scan starts at the token's
// deploy block when the deployment recorded one. Some RPCs refuse a long log scan, so
// a failure just leaves the local record as the source, and each wallet and token pair
// is tried at most once per page load rather than every poll.
const eventRecoveryTried = new Set<string>();

async function recoverCommitmentFromEvents(token: Address, me: Address, fromBlock: bigint): Promise<number> {
  const key = commitmentKey(TARGET.id, me, token);
  if (eventRecoveryTried.has(key)) return 0;
  eventRecoveryTried.add(key);
  try {
    const [committed, refunded] = await Promise.all([
      client.getContractEvents({ address: token, abi: inverseAbi, eventName: "SeedCommitted", args: { receiver: me }, fromBlock }),
      client.getContractEvents({ address: token, abi: inverseAbi, eventName: "SeedRefunded", args: { owner: me }, fromBlock }),
    ]);
    const net = netSeedCommitUsd(
      committed.map((l) => l.args.usd ?? 0n),
      refunded.map((l) => l.args.usd ?? 0n),
      dollarDecimals(),
    );
    if (net > 0) rememberCommitment(me, token, net);
    return net;
  } catch {
    return 0;
  }
}

export async function readInverseSeeds(me?: Address): Promise<Seed[]> {
  if (examplesAllowed(!!DEPLOYMENT)) return previewInverseSeeds();
  const list = Object.entries(DEPLOYMENT?.inverse ?? {});
  if (list.length === 0) return []; // live chain, no i tokens yet. An empty state, not examples.
  const now = Math.floor(Date.now() / 1000);
  return Promise.all(
    list.map(async ([symbol, { token, stock, deployBlock }]) => {
      const c = { address: token, abi: inverseAbi } as const;
      const [filled, committed, deadline, seeders, mine] = await Promise.all([
        client.readContract({ ...c, functionName: "seeded" }),
        client.readContract({ ...c, functionName: "seedCommitUsd" }),
        client.readContract({ ...c, functionName: "seedDeadline" }),
        client.readContract({ ...c, functionName: "seedCommitterCount" }),
        me ? client.readContract({ ...c, functionName: "seedCommitOf", args: [me] }) : Promise.resolve(0n),
      ]);
      const onchainMineUsd = toUsd(mine);
      let mineUsd = onchainMineUsd;
      if (me && !filled) {
        // Keep the local record exact while the contract still knows, refunds included.
        rememberCommitment(me, token, onchainMineUsd);
      } else if (me && filled) {
        // seedCommitOf was zeroed by executeSeed. The remembered commitment, or the
        // events behind it, is what tells the alert this wallet seeded.
        mineUsd = resolveMineUsd({ filled, onchainMineUsd, recordedUsd: recordedCommitment(me, token) });
        if (mineUsd === 0) {
          mineUsd = await recoverCommitmentFromEvents(token, me, eventScanFromBlock(deployBlock ?? DEPLOYMENT?.deployBlock));
        }
      }
      const s = { committedUsd: filled ? INVERSE_SEED_TARGET_USD : toUsd(committed), targetUsd: INVERSE_SEED_TARGET_USD, deadline: Number(deadline), filled };
      return {
        kind: "itoken" as const,
        id: token,
        name: `Inverse ${stock}`,
        symbol,
        ...s,
        seeders: Number(seeders),
        status: seedStatus(s, now),
        mineUsd,
      };
    }),
  );
}

/** Symbol for a token address in a basket seed, from the deployment's own lists.
 *  Falls back to a shortened address rather than inventing a name. */
function symbolOf(token: Address): string {
  const dep = DEPLOYMENT;
  if (dep) {
    for (const [symbol, m] of Object.entries(dep.markets)) if (m.token.toLowerCase() === token.toLowerCase()) return symbol;
    for (const [symbol, inv] of Object.entries(dep.inverse ?? {})) if (inv.token.toLowerCase() === token.toLowerCase()) return symbol;
  }
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}

export async function readBasketSeeds(me?: Address): Promise<Seed[]> {
  if (examplesAllowed(!!DEPLOYMENT)) return previewBasketSeeds();
  const seeder = DEPLOYMENT?.seeder;
  if (!seeder) return []; // live chain without a seeder yet. An empty state, not an example.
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
      const [creator, status, deadline, targetUsd, , totalUsd, creatorLockedUsd, basket] = r;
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
        creatorFeeBps: Number(p.creatorFeeBps),
        creatorLockedUsd: toUsd(creatorLockedUsd),
        legs: p.tokens.map((token, i) => ({ symbol: symbolOf(token), weightBps: Number(p.weightsBps[i] ?? 0) })),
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
  assertSeedable(seed);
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
    // Remember the new total now. When this commit filled the seed, executeSeed has
    // already zeroed seedCommitOf, so no later read can recover it from the contract.
    rememberCommitment(owner, token, seed.mineUsd + usd);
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

/** Fill a basket seed that reached its target (anyone may), or open an i token that reached $200.
 *  `owner` is the connected wallet, so its own i token commitment is remembered before
 *  executeSeed zeroes it. */
export async function completeSeed(seed: Seed, onStep: OnStep, owner?: Address) {
  assertSeedable(seed);
  if (seed.kind === "itoken") {
    if (owner && seed.mineUsd > 0) rememberCommitment(owner, seed.id as Address, seed.mineUsd);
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
  assertSeedable(seed);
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
  mode?: number; // 0 Wild (Rider), 1 Balanced (Rebalancer)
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
    mode: p.mode ?? 0,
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

/** Seeds the connected wallet put money into that have filled since it last looked.
 *  Example seeds never alert. */
export function newlySeeded(seeds: Seed[]): Seed[] {
  return filterNewlySeeded(seeds, new Set(seen()), TARGET.id);
}

export function markSeen(s: Seed) {
  if (s.example) return;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...seen(), seedKey(TARGET.id, s)])]));
  } catch {
    /* storage blocked: the alert shows again next visit */
  }
}

// ------------------------------------------------------------- preview data
// Examples for a chain without contracts yet, so the page reads right before launch.
// Every one is marked example, none carries a commitment from the visitor, and the
// readers above only return them when the chain has no deployment at all.
const DAY = 24 * 3600;
function previewInverseSeeds(): Seed[] {
  const now = Math.floor(Date.now() / 1000);
  const ex = (symbol: string, stock: string, committed: number, seeders: number, daysLeft: number): Seed => {
    const s = { committedUsd: committed, targetUsd: INVERSE_SEED_TARGET_USD, deadline: committed === 0 ? 0 : now + daysLeft * DAY, filled: committed >= INVERSE_SEED_TARGET_USD };
    return { kind: "itoken", id: symbol, name: `Inverse ${stock}`, symbol, ...s, seeders, status: seedStatus(s, now), mineUsd: 0, example: true };
  };
  return [ex("iNVDA", "NVIDIA", 200, 1, 0), ex("iTSLA", "Tesla", 140, 3, 4.5), ex("iMSFT", "Microsoft", 35, 2, 6), ex("iAAPL", "Apple", 0, 0, 7)];
}

function previewBasketSeeds(): Seed[] {
  const now = Math.floor(Date.now() / 1000);
  const s = { committedUsd: 620, targetUsd: 1000, deadline: now + 3 * DAY, filled: false };
  return [
    {
      kind: "basket",
      id: "0",
      name: "Short the Hype",
      symbol: "SHYPE",
      ...s,
      seeders: 5,
      status: seedStatus(s, now),
      mineUsd: 0,
      tokens: 4,
      example: true,
      creatorFeeBps: DEFAULT_CREATOR_FEE_BPS,
      creatorLockedUsd: 100, // 10% of the $1,000 example target
      legs: [
        { symbol: "NVDA", weightBps: 4000 },
        { symbol: "TSLA", weightBps: 3000 },
        { symbol: "MSFT", weightBps: 2000 },
        { symbol: "AAPL", weightBps: 1000 },
      ],
    },
  ];
}

export const windowSeconds = WINDOW_SECONDS;
