// Live activity: buys, redeems, seeds and new baskets as they happen, newest first. On a live chain
// it's read from the contracts' own events (vault Minted and Redeemed, the factory's BasketCreated,
// the fill desk's orders); on a preview it's an example stream made from the example baskets, and
// says so.
import { useEffect, useState } from "react";
import { parseAbi, type Address } from "viem";
import { DEPLOYMENT, IS_TESTNET } from "./chains";
import { BASKETS, PREVIEW, seeded, type Basket } from "./data";
import { client } from "./onchain";
import { DESK } from "./desk";
import { poll } from "./rpc";

export type ActKind = "Buy" | "Redeem" | "Seed" | "Order" | "Cancel";
export interface Act {
  id: string;
  kind: ActKind;
  basket: Basket | null;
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

const vaultEvents = parseAbi([
  "event Minted(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts)",
  "event Redeemed(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts)",
  "event Seeded(address indexed creator, uint256 shares, uint256[] amounts)",
]);
const deskEvents = parseAbi([
  "event Opened(uint256 indexed id, address indexed owner, address indexed basket, address payToken, uint256 pay, bool seed)",
  "event Filled(uint256 indexed id, address indexed filler, address indexed basket, uint256 shares, uint256 stocksUsd, uint256 paidUsd)",
  "event Cancelled(uint256 indexed id)",
]);

/** One log query, or 1,000-block pieces of it where the RPC caps the range (HyperEVM testnet). */
async function logsIn<T>(from: bigint, to: bigint, q: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  if (!IS_TESTNET) return q(from, to);
  const out: T[] = [];
  for (let a = from; a <= to; a += 1_000n) out.push(...(await q(a, a + 999n > to ? to : a + 999n)));
  return out;
}

/** The last ~50,000 blocks of activity on this chain, newest first. */
async function readLive(): Promise<Act[]> {
  if (!DEPLOYMENT) return [];
  const head = await client.getBlockNumber();
  // HyperEVM's public RPC refuses a log query over 1,000 blocks, so there the scan covers the last
  // 3,000 blocks (about an hour) in 1,000-block pieces.
  const span = IS_TESTNET ? 3_000n : 50_000n;
  const from = DEPLOYMENT.deployBlock !== undefined && BigInt(DEPLOYMENT.deployBlock) > head - span ? BigInt(DEPLOYMENT.deployBlock) : head > span ? head - span : 0n;
  const vaults = BASKETS.map((b) => b.address).filter(Boolean) as Address[];
  const acts: Act[] = [];
  const times = new Map<bigint, number>();
  const timeOf = async (n: bigint) => {
    if (!times.has(n)) times.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp));
    return times.get(n)!;
  };
  const desk = DESK?.desk.toLowerCase();
  if (vaults.length) {
    const logs = await logsIn(from, head, (fromBlock, toBlock) => client.getLogs({ address: vaults, events: vaultEvents, fromBlock, toBlock }));
    for (const l of logs) {
      const b = byAddress(l.address);
      const shares = Number(l.args.shares ?? 0n) / 1e18;
      const args = l.args as { by?: string; receiver?: string; creator?: string };
      const by = args.by ?? args.creator ?? "";
      const receiver = args.receiver ?? by;
      acts.push({
        id: `${l.transactionHash}-${l.logIndex}`,
        kind: l.eventName === "Redeemed" ? "Redeem" : l.eventName === "Seeded" ? "Seed" : "Buy",
        basket: b,
        who: short(receiver),
        shares,
        usd: b ? shares * b.price : null,
        // a mint through the desk was paid in HYPE or USDC (the fill event below says which); else the stocks
        paid: by.toLowerCase() === desk ? null : "stocks",
        at: await timeOf(l.blockNumber),
        tx: l.transactionHash,
        example: false,
      });
    }
  }
  if (DESK) {
    const logs = await logsIn(from, head, (fromBlock, toBlock) => client.getLogs({ address: DESK!.desk, events: deskEvents, fromBlock, toBlock }));
    for (const l of logs) {
      if (l.eventName !== "Opened" && l.eventName !== "Cancelled") continue;
      const a = l.args as { owner?: string; basket?: string; payToken?: string; pay?: bigint; seed?: boolean };
      const hype = a.payToken?.toLowerCase() === DESK.whype.toLowerCase();
      acts.push({
        id: `${l.transactionHash}-${l.logIndex}`,
        kind: l.eventName === "Cancelled" ? "Cancel" : "Order",
        basket: a.basket ? byAddress(a.basket) : null,
        who: a.owner ? short(a.owner) : "",
        shares: null,
        usd: null,
        paid: a.pay !== undefined ? `${(Number(a.pay) / (hype ? 1e18 : 1e6)).toLocaleString(undefined, { maximumFractionDigits: hype ? 3 : 2 })} ${hype ? "HYPE" : "USDC"}` : null,
        at: await timeOf(l.blockNumber),
        tx: l.transactionHash,
        example: false,
      });
    }
  }
  return acts.sort((x, y) => y.at - x.at).slice(0, 100);
}

// ------------------------------------------------------------------ the example stream
const rnd = seeded("activity");
const hex = () => Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(rnd() * 16)]).join("");
let n = 0;
function exampleAct(at: number): Act {
  const b = BASKETS[Math.floor(rnd() * BASKETS.length)];
  const r = rnd();
  const kind: ActKind = r < 0.62 ? "Buy" : r < 0.88 ? "Redeem" : "Seed";
  const usd = Math.round((kind === "Seed" ? 60 + rnd() * 240 : 15 + rnd() ** 2 * 2400) * 100) / 100;
  const paid = kind === "Redeem" ? "stocks" : rnd() < 0.7 ? "HYPE" : rnd() < 0.85 ? "USDC" : "stocks";
  return { id: `ex-${n++}`, kind, basket: b, who: short(`0x${hex()}`), shares: usd / b.price, usd, paid, at, tx: null, example: true };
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
