// What has happened to one iToken: its own events on HyperEVM (seeds, buys, sales, money moved to
// and from Hyperliquid, checkpoints) and its hedge trades on Hyperliquid. Both read straight from the
// chain and Hyperliquid's public API; nothing is kept on a server. HyperEVM's public RPC answers a
// log query of at most 1,000 blocks, so the scan goes in 1,000-block pieces from the token's deploy
// block, batched into a few requests, and remembers where it stopped so a return visit only reads
// the new blocks.
import { parseAbi, type Address } from "viem";
import { HL_INFO } from "./chains";
import { hyper, HYPER } from "./itokens";
import { readCache, writeCache } from "./cache";

export interface TokenTx {
  at: number; //       unix seconds
  kind:
    | "seed"
    | "seeded"
    | "buy"
    | "sell"
    | "to-hl"
    | "to-evm"
    | "margin"
    | "hedge"
    | "checkpoint"
    | "refund";
  text: string; //     one line, in the page's words
  usd: number | null;
  who?: Address; //    the wallet, where the event names one
  hash?: string; //    HyperEVM transaction
  nav?: number; //     a checkpoint's value per share, in dollars
  px?: number; //      a checkpoint's stock price on Hyperliquid (the perp mark the short trades at)
}

const events = parseAbi([
  "event SeedCommitted(address indexed payer, address indexed receiver, uint256 usd, uint256 totalCommitUsd)",
  "event Seeded(uint256 totalCommitUsd, uint256 seedFee, uint256 sharesIssued)",
  "event SeedRefunded(address indexed owner, uint256 usd)",
  "event Minted(address indexed payer, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost)",
  "event Redeemed(address indexed owner, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost)",
  "event RedeemPaid(uint256 indexed id, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee)",
  "event BridgedToCore(address indexed by, uint256 usd)",
  "event BridgedToEvm(address indexed by, uint256 usd)",
  "event MovedToPerp(address indexed by, uint256 usd)",
  "event MovedToSpot(address indexed by, uint256 usd)",
  "event Checkpoint(uint256 navPerShare, uint256 markPx, uint256 spotPx, bool dailyReset)",
]);

const d6 = (x: bigint) => Number(x) / 1e6;
const d18 = (x: bigint) => Number(x) / 1e18;
const fmt = (x: number) =>
  x.toLocaleString(undefined, { maximumFractionDigits: 2 });

function describe(
  name: string,
  a: Record<string, unknown>,
): Omit<TokenTx, "at" | "hash"> | null {
  const b = (k: string) => a[k] as bigint;
  switch (name) {
    case "SeedCommitted":
      return {
        kind: "seed",
        text: "Seeded",
        usd: d6(b("usd")),
        who: a.receiver as Address,
      };
    case "Seeded":
      return {
        kind: "seeded",
        text: `Seed filled, ${fmt(d18(b("sharesIssued")))} shares issued`,
        usd: d6(b("totalCommitUsd")),
      };
    case "SeedRefunded":
      return {
        kind: "refund",
        text: "Seed refunded",
        usd: d6(b("usd")),
        who: a.owner as Address,
      };
    case "Minted":
      return {
        kind: "buy",
        text: `Bought ${fmt(d18(b("shares")))} shares`,
        usd: d6(b("usd")),
        who: a.receiver as Address,
      };
    case "Redeemed":
      return {
        kind: "sell",
        text: `Sold ${fmt(d18(b("shares")))} shares`,
        usd: d6(b("payout")),
        who: a.owner as Address,
      };
    case "RedeemPaid":
      return {
        kind: "sell",
        text: `Queued sale paid, ${fmt(d18(b("shares")))} shares`,
        usd: d6(b("payout")),
        who: a.receiver as Address,
      };
    case "BridgedToCore":
      return {
        kind: "to-hl",
        text: "Cash sent to Hyperliquid",
        usd: d6(b("usd")),
      };
    case "BridgedToEvm":
      return {
        kind: "to-evm",
        text: "Cash brought back from Hyperliquid",
        usd: d6(b("usd")),
      };
    case "MovedToPerp":
      return {
        kind: "margin",
        text: "Cash moved into margin",
        usd: d6(b("usd")),
      };
    case "MovedToSpot":
      return {
        kind: "margin",
        text: "Cash moved out of margin",
        usd: d6(b("usd")),
      };
    case "Checkpoint":
      return {
        kind: "checkpoint",
        text: a.dailyReset
          ? "Daily reset to 1×"
          : "Checkpoint after a rebalance",
        usd: null,
        nav: d18(b("navPerShare")),
        px: d18(b("markPx")),
      };
  }
  return null;
}

// `to`: newest block read; `back`: oldest block read. The scan walks forward to the head and back to
// the deploy block a couple of ranges per refresh, so the public RPC's strict rate limit is never hit
// hard, and history fills in while the page is open (and stays in this browser).
type Saved = { to: string; back: string; txs: TokenTx[] };

const STEP = 1_000n;
const PER_REFRESH = 2; // log ranges per refresh: the public RPC allows only a few a minute

/** The token's events read so far, newest first, plus its Hyperliquid hedge fills; and whether
 *  older HyperEVM history is still being read. */
export async function readTokenActivity(
  token: Address,
  coin: string,
): Promise<{ txs: TokenTx[]; complete: boolean }> {
  const key = `activity:${token.toLowerCase()}`;
  const saved = readCache<Saved>(key);
  const out: TokenTx[] = saved?.txs.filter((t) => t.kind !== "hedge") ?? [];
  let complete = false;
  if (hyper && HYPER) {
    const head = await hyper.getBlockNumber();
    const dep = BigInt(
      Object.values(HYPER.dep.inverse).find(
        (v) => v.token.toLowerCase() === token.toLowerCase(),
      )?.deployBlock ?? 0,
    );
    const floor = dep > 0n ? dep : head > 200_000n ? head - 200_000n : 0n;
    let to = saved ? BigInt(saved.to) : head;
    let back = saved ? BigInt(saved.back) : head + 1n;
    const take = async (fromBlock: bigint, toBlock: bigint) => {
      const logs = await hyper!.getLogs({
        address: token,
        events,
        fromBlock,
        toBlock,
      });
      for (const l of logs) {
        const d = describe(l.eventName, l.args as Record<string, unknown>);
        if (d)
          out.push({
            ...d,
            at: Number((l as { blockTimestamp?: bigint }).blockTimestamp ?? 0n),
            hash: l.transactionHash ?? undefined,
          });
      }
    };
    let budget = PER_REFRESH;
    try {
      // new blocks first, so what just happened shows at once
      while (budget > 0 && to < head) {
        const end = to + STEP > head ? head : to + STEP;
        await take(to + 1n, end);
        to = end;
        budget--;
      }
      // then older blocks, back to the deploy block
      while (budget > 0 && back > floor) {
        const start = back - STEP < floor ? floor : back - STEP;
        await take(start, back - 1n);
        back = start;
        budget--;
      }
    } catch {
      // rate limited: keep what was read, carry on next refresh
    }
    complete = back <= floor && to >= head - 5n;
    writeCache(key, { to: to.toString(), back: back.toString(), txs: out });
  }
  // The hedge itself: the token's own fills on Hyperliquid, read fresh every time.
  try {
    const fills: {
      time: number;
      side: string;
      px: string;
      sz: string;
      coin: string;
    }[] = await fetch(HL_INFO, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "userFills", user: token }),
    }).then((r) => r.json());
    for (const f of fills.filter((f) => f.coin === coin)) {
      const usd = Number(f.px) * Number(f.sz);
      out.push({
        at: Math.floor(f.time / 1000),
        kind: "hedge",
        text: `${f.side === "A" ? "Short grew" : "Short shrank"}, ${f.sz} ${coin.replace(/^.*:/, "")} at $${Number(f.px).toFixed(2)}`,
        usd,
      });
    }
  } catch {
    // Hyperliquid unreachable: the HyperEVM side still shows
  }
  return { txs: out.sort((a, b) => b.at - a.at), complete };
}

/** One point of the token's tracking record: its value per share and the stock's price, at a time. */
export interface TrackPoint {
  at: number; // unix seconds
  nav: number; // dollars per share
  px: number; // the stock's price on Hyperliquid
}

const checkpointAbi = parseAbi([
  "function checkpointNavPerShare() view returns (uint256)",
  "function checkpointMarkPx() view returns (uint256)",
  "function lastCheckpointAt() view returns (uint256)",
  "function navPerShare() view returns (uint256)",
  "function state() view returns ((int256 signedNotionalUsd, int256 perpAccountValueUsd, uint256 spotUsdcUsd, uint256 markPx, uint256 spotPx, uint64 coreTime, uint64 l1Block))",
]);

/** The token's checkpoints, oldest first: every one the log scan has read in this browser, plus the
 *  latest straight from the contract, so the record has a start even before the scan reaches it; and
 *  last, now: the token's value per share and the mark it reads itself, the same ones its own
 *  tracking check uses. */
export async function readTrackRecord(token: Address): Promise<TrackPoint[]> {
  const pts = new Map<number, TrackPoint>();
  const saved = readCache<Saved>(`activity:${token.toLowerCase()}`);
  for (const t of saved?.txs ?? [])
    if (t.kind === "checkpoint" && t.nav && t.px) pts.set(t.at, { at: t.at, nav: t.nav, px: t.px });
  if (hyper) {
    try {
      const [nav, px, at, navNow, s] = await Promise.all([
        hyper.readContract({ address: token, abi: checkpointAbi, functionName: "checkpointNavPerShare" }),
        hyper.readContract({ address: token, abi: checkpointAbi, functionName: "checkpointMarkPx" }),
        hyper.readContract({ address: token, abi: checkpointAbi, functionName: "lastCheckpointAt" }),
        hyper.readContract({ address: token, abi: checkpointAbi, functionName: "navPerShare" }),
        hyper.readContract({ address: token, abi: checkpointAbi, functionName: "state" }),
      ]);
      if (nav > 0n && px > 0n && at > 0n) pts.set(Number(at), { at: Number(at), nav: d18(nav), px: d18(px) });
      const now = Math.floor(Date.now() / 1000);
      if (navNow > 0n && s.markPx > 0n && now > Number(at)) pts.set(now, { at: now, nav: d18(navNow), px: d18(s.markPx) });
    } catch {
      // unreadable right now: the scanned checkpoints still draw
    }
  }
  return [...pts.values()].sort((a, b) => a.at - b.at);
}
