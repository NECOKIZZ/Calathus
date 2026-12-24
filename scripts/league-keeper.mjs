// The Funding League's keeper (spec §4.7): finalizes every round that has ended, in order.
//
//   KEEPER_KEY=0x… node scripts/league-keeper.mjs robinhood|base [--rehearse]
//
// For each ended round it:
//   1. measures each League basket's return: its NAV per share (a Rider's holdings per share never
//      change) at a 30-minute time-weighted average of the Chainlink prices after the round's start
//      and after its end (spec §4.3);
//   2. reads each basket's counted stake and values it at the start NAV, and the basket's age;
//   3. runs the open-source engine (league-engine.mjs); if it says void, voids the round BEFORE
//      selling anything, so nobody pays funding for it;
//   4. otherwise sells every pot (at least 95% of its value at the end NAV; the contract itself never
//      sells under 90% at the price adapter), scores the exact dollar pot, and submits the prizes; the
//      inputs are written to deployments/league/<chain>-round-<n>.json and their hash is committed on
//      chain, so anyone can recompute the result;
//   5. a day later (the challenge window, during which the owner can send the prizes back), finalizes
//      the round so the prizes pay; the next run does it.
// A paused token or a price with no update for 4 days voids the round.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { parseAbi, getAddress, keccak256, toHex } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";
import { score } from "./league-engine.mjs";

const chainKey = process.argv[2];
const REHEARSE = process.argv.includes("--rehearse");
if (!["robinhood", "base"].includes(chainKey)) {
  console.error("usage: node scripts/league-keeper.mjs robinhood|base [--rehearse]");
  process.exit(1);
}
const d = JSON.parse(readFileSync(new URL(`deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT), "utf8"));
if (!d.league) throw new Error("no league in this deployment");
const League = artifact("FundingLeague.sol", "FundingLeague");
const Vault = artifact("BasketVault.sol", "BasketVault");
const { pub, send, wallet, account } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.KEEPER_KEY });
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
  "function getRoundData(uint80) view returns (uint80, int256, uint256, uint256, uint80)",
  "function decimals() view returns (uint8)",
]);
const tokAbi = parseAbi(["function oraclePaused() view returns (bool)", "function decimals() view returns (uint8)"]);
const L = { address: d.league, abi: League.abi };
const read = (functionName, args = []) => pub.readContract({ ...L, functionName, args });
const FEED = Object.fromEntries(Object.values(d.markets).map((m) => [m.token.toLowerCase(), m.feed]));
const WINDOW = 30 * 60;
// a price older than this at a snapshot voids the round (a fork's prices never move: no limit there)
const STALE = REHEARSE ? Infinity : 4 * 24 * 3600;

// ------------------------------------------------------------------ prices
/** Time-weighted average of a Chainlink feed over [t0, t1], from its own rounds. null if stale. */
async function avgPrice(feed, t0, t1) {
  const [latestId] = await pub.readContract({ address: feed, abi: feedAbi, functionName: "latestRoundData" });
  const dec = await pub.readContract({ address: feed, abi: feedAbi, functionName: "decimals" });
  const phase = latestId >> 64n;
  const last = latestId & ((1n << 64n) - 1n);
  const at = async (i) => {
    const r = await pub.readContract({ address: feed, abi: feedAbi, functionName: "getRoundData", args: [(phase << 64n) | i] });
    return { px: Number(r[1]) / 10 ** dec, t: Number(r[3]) };
  };
  // the last round at or before t0 (binary search within the phase)
  let lo = 1n, hi = last;
  if ((await at(lo)).t > t0) return null; // the phase starts after t0: can't price the start
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if ((await at(mid)).t <= t0) lo = mid;
    else hi = mid - 1n;
  }
  let cur = await at(lo);
  if (t0 - cur.t > STALE) return null;
  let sum = 0, t = t0;
  for (let i = lo + 1n; i <= last; i++) {
    const nx = await at(i);
    if (nx.t > t1) break;
    sum += cur.px * (nx.t - t);
    t = nx.t;
    cur = nx;
  }
  sum += cur.px * (t1 - t);
  return sum / (t1 - t0);
}

async function navPerShare(basket, t0, t1) {
  const [tokens, held, supply] = await Promise.all([
    pub.readContract({ address: basket, abi: Vault.abi, functionName: "tokens" }),
    pub.readContract({ address: basket, abi: Vault.abi, functionName: "holdings" }),
    pub.readContract({ address: basket, abi: Vault.abi, functionName: "totalSupply" }),
  ]);
  let nav = 0;
  for (let i = 0; i < tokens.length; i++) {
    const feed = FEED[tokens[i].toLowerCase()];
    if (!feed) return null;
    const px = await avgPrice(feed, t0, t1);
    if (px === null) return null;
    const dec = await pub.readContract({ address: tokens[i], abi: tokAbi, functionName: "decimals" });
    nav += (Number(held[i]) / 10 ** dec) * px;
  }
  return nav / (Number(supply) / 1e18);
}

async function anyPaused(basket) {
  if (chainKey !== "robinhood") return false; // B20 tokens have no on-chain pause flag
  const tokens = await pub.readContract({ address: basket, abi: Vault.abi, functionName: "tokens" });
  for (const t of tokens) if (await pub.readContract({ address: t, abi: tokAbi, functionName: "oraclePaused" }).catch(() => true)) return true;
  return false;
}

/** When a basket was created (its first block's time), from the vault's Seeded event. */
const createdAt = new Map();
async function bornAt(basket) {
  if (createdAt.has(basket)) return createdAt.get(basket);
  const head = await pub.getBlockNumber();
  const from = BigInt(d.deployBlock ?? 0);
  const STEP = 9_000_000n;
  for (let a = from; a <= head; a += STEP + 1n) {
    const logs = await pub.getLogs({ address: basket, event: Vault.abi.find((x) => x.name === "Seeded"), fromBlock: a, toBlock: a + STEP > head ? head : a + STEP });
    if (logs.length) {
      const t = Number((await pub.getBlock({ blockNumber: logs[0].blockNumber })).timestamp);
      createdAt.set(basket, t);
      return t;
    }
  }
  createdAt.set(basket, 0);
  return 0;
}

// ------------------------------------------------------------------ one round
async function finalize(r) {
  const [start, end] = (await Promise.all([read("roundStart", [r]), read("roundEnd", [r])])).map(Number);
  const n = Number(await read("leagueBasketCount"));
  const baskets = await Promise.all(Array.from({ length: n }, (_, i) => read("leagueBaskets", [BigInt(i)])));
  const rows = [];
  let voidReason = null;
  for (const b of baskets) {
    const eligibleShares = await read("eligibleIn", [b, r]);
    if (eligibleShares === 0n) continue;
    if (await anyPaused(b)) {
      voidReason = `a token in ${b} is paused`;
      break;
    }
    const navStart = await navPerShare(b, start, start + WINDOW);
    const navEnd = await navPerShare(b, end, end + WINDOW);
    if (navStart === null || navEnd === null) {
      voidReason = `a price in ${b} is stale`;
      break;
    }
    const born = await bornAt(b);
    const name = await pub.readContract({ address: b, abi: Vault.abi, functionName: "symbol" });
    rows.push({
      id: getAddress(b),
      symbol: name,
      stakedShares: eligibleShares.toString(),
      stakedUsd: (Number(eligibleShares) / 1e18) * navStart,
      navStart,
      navEnd,
      ret: (navEnd / navStart - 1) * 100,
      roundsOld: born && born <= start - 7 * 86400 ? 1 : 0,
    });
  }
  // rehearsal only: made-up returns, so a fork (whose prices don't move) can exercise a settled round
  if (REHEARSE && process.env.TEST_RETURNS) {
    const rets = process.env.TEST_RETURNS.split(",").map(Number);
    rows.forEach((x, i) => (x.ret = rets[i % rets.length]));
  }
  const pre = voidReason ? { void: voidReason } : score({ baskets: rows, potUsd: 0n });
  const record = { chain: d.chain, league: d.league, round: r, start, end, window: WINDOW, baskets: rows };
  mkdirSync(new URL("deployments/league/", ROOT), { recursive: true });
  const file = new URL(`deployments/league/${chainKey}${REHEARSE ? ".rehearsal" : ""}-round-${r}.json`, ROOT);
  if (pre.void) {
    record.result = { void: pre.void };
    writeFileSync(file, JSON.stringify(record, null, 1) + "\n");
    await send(`round ${r}: void (${pre.void})`, { ...L, functionName: "voidRound", args: [r] });
    return;
  }

  // sell every pot, in batches, each at no less than 97% of a simulated sale
  const toSell = [];
  for (const b of baskets) {
    const sh = await read("potShares", [b, r]);
    if (sh === 0n) continue;
    const tokens = await pub.readContract({ address: b, abi: Vault.abi, functionName: "tokens" });
    const firstBps = tokens.map(() => 10_000);
    // the least the pot may sell for: 95% of its value at the end NAV (pools cost ~0.7%; this stops a
    // sandwich, not normal costs). A basket that only holds leavers' funding has no NAV row: no floor.
    const row = rows.find((x) => x.id === getAddress(b));
    const min = row ? BigInt(Math.floor((Number(sh) / 1e18) * row.navEnd * 0.95 * 10 ** (d.dollar?.decimals ?? 6))) : 0n;
    toSell.push({ b, firstBps, min });
  }
  for (let i = 0; i < toSell.length; i += 8) {
    const batch = toSell.slice(i, i + 8);
    await send(`round ${r}: sell ${batch.length} pot(s)`, { ...L, functionName: "sellPots", args: [r, batch.map((x) => x.b), batch.map((x) => x.min), batch.map((x) => x.firstBps)] });
  }
  // baskets with a counted stake but nothing to sell still need marking: sell an empty batch for them
  const unsold = [];
  for (const b of baskets) if (!(await read("sold", [b, r])) && (await read("potShares", [b, r])) > 0n) unsold.push(b);
  if (unsold.length) throw new Error(`pots still unsold: ${unsold.join(", ")}`);

  const pot = await read("potUsdOf", [r]);
  const res = score({ baskets: rows, potUsd: pot });
  const prizes = baskets.map((b) => res.prizes[getAddress(b)] ?? 0n);
  record.result = { potUsd: pot.toString(), take: res.take.toString(), m: res.m, winners: res.winners, prizes: Object.fromEntries(Object.entries(res.prizes).map(([k, v]) => [k, v.toString()])) };
  const text = JSON.stringify(record, null, 1) + "\n";
  writeFileSync(file, text);
  const inputsHash = keccak256(toHex(text));
  await send(`round ${r}: settle, pot $${(Number(pot) / 1e6).toFixed(2)}`, { ...L, functionName: "settle", args: [r, prizes, inputsHash] });
}

// ------------------------------------------------------------------ catch up
const now = Number((await pub.getBlock()).timestamp);
let r = Number(await read("finalizedThrough")) + 1;
let done = 0;
const PROPOSED = 3;
for (;;) {
  if (Number(await read("status", [r])) === PROPOSED) {
    // prizes submitted: they pay once the challenge window is over
    const payable = Number(await read("proposedAt", [r])) + Number(await read("CHALLENGE_WINDOW"));
    if (now < payable) {
      console.log(`round ${r}: prizes submitted, payable from ${new Date(payable * 1000).toISOString()}`);
      break;
    }
    await send(`round ${r}: finalize`, { ...L, functionName: "finalizeRound", args: [r] });
    done++;
    r++;
    continue;
  }
  const end = Number(await read("roundEnd", [r]));
  if (now < end + WINDOW) break; // the end price needs the 30 minutes after the open
  await finalize(r);
  done++;
  if (Number(await read("status", [r])) === PROPOSED) continue; // the loop reports when it pays
  r++;
}
console.log(done ? `finalized ${done} round(s); next is ${r}` : `nothing to do; round ${r} ends ${new Date((Number(await read("roundEnd", [r])) + WINDOW) * 1000).toISOString()} (+30 min)`);
void wallet;
void account;
