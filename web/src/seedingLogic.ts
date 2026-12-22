// Pure seeding logic with no chain, wallet or browser imports, so it can be unit tested
// with plain node. seeding.ts does the reading and the transactions and uses these rules.
//
// Two rules matter most here. Example seeds exist only on a chain with no deployment, and
// they never count as the visitor's own seed. And an i token's own commitment has to be
// remembered outside the contract, because executeSeed zeroes seedCommitOf as it issues
// shares, so reading the contract after the seed fills would say the seeder put in nothing.

export type SeedStatus = "seeding" | "ready" | "seeded" | "refunding";

export interface SeedLeg {
  symbol: string;
  weightBps: number;
}

/** One seed in progress or done, in dollars. `mineUsd` is the connected wallet's commitment. */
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
  creator?: `0x${string}`;
  basket?: `0x${string}`; // the basket once filled
  tokens?: number; //       how many stocks, for a basket
  /** True only for the made-up seeds shown on a preview chain. Never seedable, never an alert. */
  example?: boolean;
  /** Basket only. The creator fee in basis points, charged on buys. */
  creatorFeeBps?: number;
  /** Basket only. Dollars of the creator's opening commitment that stay locked until the
   *  seed fills or is refunded. Anything above this can be withdrawn, so the card shows
   *  the locked amount, not the creator's current commitment. */
  creatorLockedUsd?: number;
  /** Basket only. What the basket will hold, with weights. */
  legs?: SeedLeg[];
}

/** Status from the numbers, the same way the contracts decide. */
export function seedStatus(
  s: { committedUsd: number; targetUsd: number; deadline: number; filled: boolean },
  nowSec: number,
): SeedStatus {
  if (s.filled) return "seeded";
  // Deadline means deadline (BasketSeeder.fill and InverseToken.executeSeed revert after it), so
  // past the deadline a seed is refunding even when full: no Fill button that can only fail.
  if (s.deadline !== 0 && nowSec > s.deadline) return "refunding";
  return s.committedUsd >= s.targetUsd ? "ready" : "seeding";
}

/**
 * Example seeds are for a preview chain only, meaning a chain with no deployment at all.
 * A live deployment that happens to have no i tokens or no seeder yet shows an empty
 * state instead, never examples dressed up as real seeds.
 */
export function examplesAllowed(hasDeployment: boolean): boolean {
  return !hasDeployment;
}

/** Actions refuse example seeds outright, whatever the buttons say. */
export function assertSeedable(seed: Seed): void {
  if (seed.example) throw new Error("This is an example seed on a preview chain. It cannot be seeded.");
}

/** Identity of a seed for the seen-alerts record. Chain scoped, because basket round
 *  numbers and even token addresses can repeat across chains. */
export function seedKey(chainId: number, seed: Pick<Seed, "kind" | "id">): string {
  return `${chainId}:${seed.kind}:${seed.id.toLowerCase()}`;
}

/** The key format used before chain scoping, still honoured so an alert already
 *  dismissed does not come back. */
export function legacySeedKey(seed: Pick<Seed, "kind" | "id">): string {
  return `${seed.kind}:${seed.id}`;
}

/** Seeds the connected wallet put money into that have filled since it last looked.
 *  Example seeds never alert, even if one is marked seeded with money against it. */
export function filterNewlySeeded(seeds: Seed[], seenKeys: ReadonlySet<string>, chainId: number): Seed[] {
  return seeds.filter(
    (s) =>
      !s.example &&
      s.status === "seeded" &&
      s.mineUsd > 0 &&
      !seenKeys.has(seedKey(chainId, s)) &&
      !seenKeys.has(legacySeedKey(s)),
  );
}

// ------------------------------------------------- remembering an i token commitment
/** Where one wallet's commitment to one i token is remembered, per chain. */
export function commitmentKey(chainId: number, wallet: string, token: string): string {
  return `${chainId}:${wallet.toLowerCase()}:${token.toLowerCase()}`;
}

export type CommitmentRecords = Record<string, number>;

/** Set a remembered commitment to its exact current value. Zero or less forgets it,
 *  which is what a refund should do. Returns a new record set. */
export function withCommitment(records: CommitmentRecords, key: string, usd: number): CommitmentRecords {
  const next = { ...records };
  if (usd > 0) next[key] = usd;
  else delete next[key];
  return next;
}

/**
 * The wallet's commitment to show for an i token. Before the seed fills the contract is
 * the truth, including after a refund. Once it has filled, executeSeed has zeroed
 * seedCommitOf, so the remembered commitment is the only record of what went in.
 */
export function resolveMineUsd(input: { filled: boolean; onchainMineUsd: number; recordedUsd?: number }): number {
  if (input.onchainMineUsd > 0) return input.onchainMineUsd;
  return input.filled ? (input.recordedUsd ?? 0) : 0;
}

/** Net dollars a wallet committed to an i token, from its SeedCommitted and
 *  SeedRefunded events. This is the recovery path when no local record exists, for
 *  example when the seed was committed from another browser. */
export function netSeedCommitUsd(committed: bigint[], refunded: bigint[], decimals: number): number {
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const net = sum(committed) - sum(refunded);
  return net > 0n ? Number(net) / 10 ** decimals : 0;
}

/**
 * First block for the i token event-recovery scan. The deployment's deploy block when it
 * recorded one, so the scan starts at the token instead of genesis. Anything missing or
 * malformed falls back to block zero, the old behaviour.
 */
export function eventScanFromBlock(deployBlock: number | undefined | null): bigint {
  return typeof deployBlock === "number" && Number.isSafeInteger(deployBlock) && deployBlock >= 0
    ? BigInt(deployBlock)
    : 0n;
}

// ------------------------------------------------------------ card disclosure text
/** Basis points as a percent with no trailing zeros. 25 becomes "0.25%", 50 "0.5%". */
export function bpsPercent(bps: number): string {
  return `${parseFloat((bps / 100).toFixed(2))}%`;
}

/** The creator fee line for a basket seed card. The fee is charged on buys only.
 *  Undefined when the fee is not known, so the card says nothing rather than guess. */
export function creatorFeeLabel(creatorFeeBps: number | undefined): string | undefined {
  if (creatorFeeBps === undefined) return undefined;
  if (creatorFeeBps === 0) return "No creator fee";
  return `Creator fee ${bpsPercent(creatorFeeBps)} on mints`;
}

/** The creator's locked amount for a basket seed card. This is the part that cannot be
 *  taken back before the seed fills or is refunded, unlike a larger opening commitment.
 *  Undefined when not known, so the card says nothing rather than guess. */
export function creatorLockedLabel(creatorLockedUsd: number | undefined): string | undefined {
  if (creatorLockedUsd === undefined || !(creatorLockedUsd >= 0)) return undefined;
  const amount = Number.isInteger(creatorLockedUsd)
    ? `$${creatorLockedUsd.toLocaleString("en-US")}`
    : `$${creatorLockedUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `Creator locked ${amount}`;
}

/** The weights line for a basket seed card, heaviest first. */
export function weightsLabel(legs: SeedLeg[] | undefined): string | undefined {
  if (!legs || legs.length === 0) return undefined;
  return [...legs]
    .sort((a, b) => b.weightBps - a.weightBps)
    .map((l) => `${l.symbol} ${bpsPercent(l.weightBps)}`)
    .join(" · ");
}
