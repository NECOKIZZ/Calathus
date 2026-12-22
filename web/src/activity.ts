// Live activity: mints, redeems and seeds of baskets and iTokens, newest first. On a live chain it's
// read from the contracts' own events (baskets, the router, the shared seeder, the iTokens and the
// fill desk); on a preview it's an example stream made from the example baskets, and says so.
import { useEffect, useState } from "react";
import { decodeEventLog, parseAbi, type Address, type Log } from "viem";
import { CURRENT, DEPLOYMENT, IS_TESTNET } from "./chains";
import { readCache, writeCache } from "./cache";
import { BASKETS, PREVIEW, seeded, type Basket } from "./data";
import { client } from "./onchain";
import { DESK } from "./desk";
import { poll } from "./rpc";

export type ActKind = "Mint" | "Redeem" | "Seed" | "Refund" | "Order" | "Cancel";
export interface Act {
  id: string;
  kind: ActKind;
  basket: Basket | null;
  itoken: { symbol: string; stock: string } | null; // an iToken's own mint or redeem
  label: string | null; // what to show when it's neither, e.g. a shared seed's name
  who: string; //        short address
  shares: number | null;
  usd: number | null;
  paid: string | null; // HYPE, USDC or "stocks"
  at: number; //         unix seconds
  tx: string | null;
  example: boolean;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const byAddress = (a: string) => BASKETS.find((b) => b.address?.toLowerCase() === a.toLowerCase()) ?? null;

// Every event that is somebody minting, redeeming or seeding, from the baskets, the router, the
// shared seeder and the iTokens. Each address is decoded with its own contract's events.
const vaultEvents = parseAbi([
  "event Minted(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts)",
  "event Redeemed(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts)",
  "event Seeded(address indexed creator, uint256 shares, uint256[] amounts)",
]);
const zapEvents = parseAbi([
  "event ZappedIn(address indexed basket, address indexed by, address indexed receiver, uint256 usdIn, uint256 protocolFee, uint256 creatorFee, uint256 shares)",
  "event ZappedOut(address indexed basket, address indexed by, address indexed receiver, uint256 shares, uint256 usdOut, uint256 protocolFee)",
  "event ZappedCreate(address indexed basket, address indexed creator, uint256 usdIn, uint256 protocolFee)",
]);
const seederEvents = parseAbi([
  "event SeedOpened(uint256 indexed id, address indexed creator, uint256 targetUsd, uint256 deadline, string name)",
  "event Committed(uint256 indexed id, address indexed who, uint256 usd, uint256 totalUsd)",
  "event Refunded(uint256 indexed id, address indexed who, uint256 usd)",
]);
const itokenEvents = parseAbi([
  "event SeedCommitted(address indexed payer, address indexed receiver, uint256 usd, uint256 totalCommitUsd)",
  "event SeedRefunded(address indexed owner, uint256 usd)",
  "event Minted(address indexed payer, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost)",
  "event Redeemed(address indexed owner, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost)",
  "event RedeemPaid(uint256 indexed id, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee)",
]);
const deskEvents = parseAbi([
  "event Opened(uint256 indexed id, address indexed owner, address indexed basket, address payToken, uint256 pay, bool seed)",
  "event Filled(uint256 indexed id, address indexed filler, address indexed basket, uint256 shares, uint256 stocksUsd, uint256 paidUsd)",
  "event Cancelled(uint256 indexed id)",
]);
const factoryReads = parseAbi(["function basketCount() view returns (uint256)", "function baskets(uint256) view returns (address)"]);

const d6 = (x: unknown) => Number(x as bigint) / 1e6;
const d18 = (x: unknown) => Number(x as bigint) / 1e18;

// A stored, already-decoded row: the cache keeps these, not raw logs.
type Row = Omit<Act, "basket" | "example"> & { basketAddr: string | null; block: string; logIndex: number; via: "zap" | "vault" | "other" };

/** One log's row, or null for an event that isn't somebody's action. */
function rowOf(l: Log, kind: "vault" | "zap" | "seeder" | "itoken" | "desk", seedNames: Map<string, string>): Row | null {
  const abi = kind === "vault" ? vaultEvents : kind === "zap" ? zapEvents : kind === "seeder" ? seederEvents : kind === "itoken" ? itokenEvents : deskEvents;
  let ev: { eventName: string; args: Record<string, unknown> };
  try {
    ev = decodeEventLog({ abi, data: l.data, topics: l.topics }) as unknown as typeof ev;
  } catch {
    return null;
  }
  const a = ev.args;
  const base = { id: `${l.transactionHash}-${l.logIndex}`, tx: l.transactionHash ?? null, block: String(l.blockNumber), logIndex: Number(l.logIndex), at: 0, itoken: null, label: null, basketAddr: null as string | null, via: "other" as Row["via"] };
  const it = kind === "itoken" ? Object.entries(DEPLOYMENT?.inverse ?? {}).find(([, v]) => v.token.toLowerCase() === l.address.toLowerCase()) : undefined;
  const itoken = it ? { symbol: it[0], stock: it[1].stock } : null;
  switch (`${kind}:${ev.eventName}`) {
    case "vault:Minted":
      return { ...base, via: "vault", kind: "Mint", basketAddr: l.address, who: short(String(a.receiver)), shares: d18(a.shares), usd: null, paid: "stocks" };
    case "vault:Redeemed":
      return { ...base, via: "vault", kind: "Redeem", basketAddr: l.address, who: short(String(a.receiver)), shares: d18(a.shares), usd: null, paid: "stocks" };
    case "vault:Seeded":
      return { ...base, via: "vault", kind: "Seed", basketAddr: l.address, who: short(String(a.creator)), shares: d18(a.shares), usd: null, paid: "stocks" };
    case "zap:ZappedIn":
      return { ...base, via: "zap", kind: "Mint", basketAddr: String(a.basket), who: short(String(a.receiver)), shares: d18(a.shares), usd: d6(a.usdIn), paid: "USDC" };
    case "zap:ZappedOut":
      return { ...base, via: "zap", kind: "Redeem", basketAddr: String(a.basket), who: short(String(a.receiver)), shares: d18(a.shares), usd: d6(a.usdOut), paid: "USDC" };
    case "zap:ZappedCreate":
      return { ...base, via: "zap", kind: "Seed", basketAddr: String(a.basket), who: short(String(a.creator)), shares: null, usd: d6(a.usdIn), paid: "USDC" };
    case "seeder:SeedOpened":
      seedNames.set(String(a.id), String(a.name));
      return null; // its opening commitment arrives as Committed in the same transaction
    case "seeder:Committed":
      return { ...base, kind: "Seed", label: seedNames.get(String(a.id)) ?? `Basket seed #${String(a.id)}`, who: short(String(a.who)), shares: null, usd: d6(a.usd), paid: "USDC" };
    case "seeder:Refunded":
      return { ...base, kind: "Refund", label: seedNames.get(String(a.id)) ?? `Basket seed #${String(a.id)}`, who: short(String(a.who)), shares: null, usd: d6(a.usd), paid: "USDC" };
    case "itoken:Minted":
      return { ...base, kind: "Mint", itoken, who: short(String(a.receiver)), shares: d18(a.shares), usd: d6(a.usd), paid: "USDC" };
    case "itoken:Redeemed":
      return { ...base, kind: "Redeem", itoken, who: short(String(a.receiver)), shares: d18(a.shares), usd: d6(a.payout), paid: "USDC" };
    case "itoken:RedeemPaid":
      return { ...base, kind: "Redeem", itoken, who: short(String(a.receiver)), shares: d18(a.shares), usd: d6(a.payout), paid: "USDC" };
    case "itoken:SeedCommitted":
      return { ...base, kind: "Seed", itoken, who: short(String(a.receiver)), shares: null, usd: d6(a.usd), paid: "USDC" };
    case "itoken:SeedRefunded":
      return { ...base, kind: "Refund", itoken, who: short(String(a.owner)), shares: null, usd: d6(a.usd), paid: "USDC" };
    case "desk:Opened": {
      const hype = String(a.payToken).toLowerCase() === DESK?.whype.toLowerCase();
      const pay = a.pay as bigint;
      return { ...base, kind: "Order", basketAddr: String(a.basket), who: short(String(a.owner)), shares: null, usd: null, paid: `${(Number(pay) / (hype ? 1e18 : 1e6)).toLocaleString(undefined, { maximumFractionDigits: hype ? 3 : 2 })} ${hype ? "HYPE" : "USDC"}` };
    }
    case "desk:Cancelled":
      return { ...base, kind: "Cancel", who: "", shares: null, usd: null, paid: null };
  }
  return null;
}

// Newest blocks first, a few ranges per refresh (the public RPC allows only a few log reads a
// minute), and the rest filled back toward the deploy block over the next refreshes. What was read is
// kept in the browser, so a return visit only reads what's new.
type Saved = { head: string; gaps: [string, string][]; rows: Row[] };
const PER_REFRESH = IS_TESTNET ? 3 : 1;
const SPAN = IS_TESTNET ? 1_000n : 50_000n; // HyperEVM testnet refuses a log query over 1,000 blocks

let vaultList: string[] = [];

async function readLive(): Promise<Act[]> {
  if (!DEPLOYMENT) return [];
  const dep = DEPLOYMENT;
  // the factory's own list of baskets, so activity shows before the basket list has loaded
  try {
    const n = await client.readContract({ address: dep.factory, abi: factoryReads, functionName: "basketCount" });
    if (Number(n) !== vaultList.length)
      vaultList = (await Promise.all(Array.from({ length: Number(n) }, (_, i) => client.readContract({ address: dep.factory, abi: factoryReads, functionName: "baskets", args: [BigInt(i)] })))).map((x) => x.toLowerCase());
  } catch {
    vaultList = BASKETS.map((b) => b.address?.toLowerCase()).filter(Boolean) as string[];
  }
  const kinds = new Map<string, "vault" | "zap" | "seeder" | "itoken" | "desk">();
  for (const v of vaultList) kinds.set(v, "vault");
  if (dep.zap) kinds.set(dep.zap.toLowerCase(), "zap");
  if (dep.seeder) kinds.set(dep.seeder.toLowerCase(), "seeder");
  for (const v of Object.values(dep.inverse ?? {})) kinds.set(v.token.toLowerCase(), "itoken");
  if (DESK) kinds.set(DESK.desk.toLowerCase(), "desk");
  const addresses = [...kinds.keys()] as Address[];

  const key = `activity:${CURRENT.key}:${dep.factory.toLowerCase()}`;
  const saved = readCache<Saved>(key);
  const head = await client.getBlockNumber();
  const floor = dep.deployBlock !== undefined ? BigInt(dep.deployBlock) : head > 50_000n ? head - 50_000n : 0n;
  let gaps: [bigint, bigint][] = saved ? saved.gaps.map(([a, b]) => [BigInt(a), BigInt(b)] as [bigint, bigint]) : [[floor, head]];
  if (saved && head > BigInt(saved.head)) gaps.push([BigInt(saved.head) + 1n, head]);
  const rows: Row[] = saved?.rows ?? [];
  const seedNames = new Map<string, string>();
  const times = new Map<string, number>(rows.map((r) => [r.block, r.at]));
  for (let budget = PER_REFRESH; budget > 0 && gaps.length; budget--) {
    gaps.sort((x, y) => (x[1] > y[1] ? -1 : 1)); // newest range first
    const [lo, hi] = gaps[0];
    const start = hi - SPAN + 1n > lo ? hi - SPAN + 1n : lo;
    const logs = await client.getLogs({ address: addresses, fromBlock: start, toBlock: hi });
    // seed names first, so a commitment in the same range can be labelled
    for (const l of logs) if (kinds.get(l.address.toLowerCase()) === "seeder") rowOf(l, "seeder", seedNames);
    for (const l of logs) {
      const r = rowOf(l, kinds.get(l.address.toLowerCase())!, seedNames);
      if (!r || rows.some((x) => x.id === r.id)) continue;
      if (!times.has(r.block)) times.set(r.block, Number((await client.getBlock({ blockNumber: BigInt(r.block) })).timestamp));
      r.at = times.get(r.block)!;
      rows.push(r);
    }
    if (start > lo) gaps[0] = [lo, start - 1n];
    else gaps.shift();
  }
  // a mint or redeem through the router also shows as the basket's own event: keep the router's,
  // which knows the dollars
  const zapTx = new Set(rows.filter((r) => r.via === "zap").map((r) => r.tx));
  const kept = rows.filter((r) => !(r.via === "vault" && zapTx.has(r.tx))).sort((x, y) => y.at - x.at || y.logIndex - x.logIndex).slice(0, 300);
  writeCache(key, { head: head.toString(), gaps: gaps.map(([a, b]) => [a.toString(), b.toString()]), rows: kept });
  return kept.slice(0, 100).map((r) => {
    const basket = r.basketAddr ? byAddress(r.basketAddr) : null;
    return { ...r, basket, usd: r.usd ?? (basket && r.shares !== null ? r.shares * basket.price : null), example: false };
  });
}

// ------------------------------------------------------------------ the example stream
const rnd = seeded("activity");
const hex = () => Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
let n = 0;
function exampleAct(at: number): Act {
  const b = BASKETS[Math.floor(rnd() * BASKETS.length)];
  const r = rnd();
  const kind: ActKind = r < 0.62 ? "Mint" : r < 0.88 ? "Redeem" : "Seed";
  const usd = Math.round((kind === "Seed" ? 60 + rnd() * 240 : 15 + rnd() ** 2 * 2400) * 100) / 100;
  const paid = kind === "Redeem" ? "stocks" : rnd() < 0.7 ? "HYPE" : rnd() < 0.85 ? "USDC" : "stocks";
  return { id: `ex-${n++}`, kind, basket: b, itoken: null, label: null, who: short(`0x${hex()}`), shares: usd / b.price, usd, paid, at, tx: null, example: true };
}

/** Activity, newest first, updating as it comes in. */
export function useActivity(): { acts: Act[]; example: boolean; loading: boolean; error: string | null } {
  const example = PREVIEW || !DEPLOYMENT;
  const [acts, setActs] = useState<Act[]>(() => {
    if (!example) return [];
    const now = Math.floor(Date.now() / 1000);
    return Array.from({ length: 24 }, (_, i) => exampleAct(now - i * 37 - Math.floor(rnd() * 30)));
  });
  const [loading, setLoading] = useState(!example);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (example) {
      // a new example every few seconds, so the page reads like the live one will
      const t = setInterval(() => setActs((a) => [exampleAct(Math.floor(Date.now() / 1000)), ...a].slice(0, 60)), 4000);
      return () => clearInterval(t);
    }
    let on = true;
    const load = () =>
      readLive().then(
        (a) => on && (setActs(a), setLoading(false), setError(null)),
        (e) => on && (setLoading(false), setError(String(e?.shortMessage ?? e?.message ?? e))),
      );
    load();
    const t = poll(load, 30_000);
    return () => ((on = false), clearInterval(t));
  }, [example]);
  return { acts, example, loading, error };
}

