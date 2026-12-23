// Keeps Elysium's pushed HyperCore reader fresh until Kinetiq's market-data precompile is live: every
// INTERVAL seconds it reads each listed market's spot price and best bid/ask from Hyperliquid's API and
// posts them in one transaction. Prices go up in HyperCore's own units (8 - szDecimals decimals).
//
//   KEEPER_KEY=0x… node scripts/elysium-keeper.mjs [--once] [--rehearse]
//
// With --ref it is the reference keeper instead: REF_KEEPER_KEY (a different, separately held key)
// posts each market's reference price with pushRef, from a different source where one exists: the
// perp oracle price (Hyperliquid's own oracle, xyz dex for stocks, main dex for HYPE), else the spot
// book's mid. The adapter refuses a pushed price more than maxDeviationBps from its reference.
//
// Retired at the upgrade: the adapter's owner calls setReader(<precompile reader>).
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const REHEARSE = process.argv.includes("--rehearse");
const REF = process.argv.includes("--ref");
const ONCE = process.argv.includes("--once");
const INTERVAL = Number(process.env.INTERVAL ?? 60);
const ROOT = new URL("../", import.meta.url);
const d = JSON.parse(readFileSync(new URL(REHEARSE ? "deployments/elysium.rehearsal.json" : "deployments/elysium.json", ROOT), "utf8"));
const Reader = JSON.parse(readFileSync(new URL("artifacts/contracts/hypercore/PushedHyperCoreReader.sol/PushedHyperCoreReader.json", ROOT), "utf8"));
const rpcUrl = REHEARSE ? "http://127.0.0.1:8545" : (process.env.ELYSIUM_RPC_URL ?? "https://rpc.elysium.kinetiq.xyz");
// rehearsal keys: hardhat accounts 0 (price) and 1 (reference)
const key = REHEARSE
  ? REF ? "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" : "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
  : REF ? process.env.REF_KEEPER_KEY : process.env.KEEPER_KEY;
if (!key) {
  console.error(REF ? "REF_KEEPER_KEY is not set" : "KEEPER_KEY is not set");
  process.exit(1);
}
const chain = defineChain({ id: d.chainId, name: "Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const transport = http(rpcUrl);
const pub = createPublicClient({ chain, transport });
const account = privateKeyToAccount(key);
const wallet = createWalletClient({ account, chain, transport });

const API = "https://api.hyperliquid.xyz/info";
const post = (body) => fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const markets = Object.entries(d.markets);
// HyperCore prices as integers: 5 significant figures in the API, at most 8 - szDecimals decimals
const units = (px, szDecimals) => BigInt(Math.round(Number(px) * 10 ** (8 - szDecimals)));

async function tick() {
  const [meta, ctxs] = await post({ type: "spotMetaAndAssetCtxs" });
  // the stats array is not in universe order: match each pair to its stats by name
  const ctxOf = new Map(ctxs.map((c) => [c.coin, c]));
  const byIndex = new Map(meta.universe.map((u) => [u.index, { u, c: ctxOf.get(u.name) ?? {} }]));
  const idx = [], px = [], bid = [], ask = [];
  let time = 0;
  for (const [name, m] of markets) {
    const s = byIndex.get(m.spotIndex);
    if (!s) continue;
    const book = await post({ type: "l2Book", coin: s.u.name });
    const [bids, asks] = book.levels ?? [[], []];
    if (!bids[0] || !asks[0] || !s.c.markPx) {
      console.log(`  ${name}: one-sided book, skipped`);
      continue;
    }
    idx.push(m.spotIndex);
    px.push(units(s.c.markPx, m.szDecimals));
    bid.push(units(bids[0].px, m.szDecimals));
    ask.push(units(asks[0].px, m.szDecimals));
    time = Math.max(time, Math.floor(book.time / 1000));
  }
  if (!idx.length) return console.log("nothing to push");
  // an Elysium block can lag HyperCore by a second or two; stay inside the reader's skew allowance
  const block = await pub.getBlock();
  const t = BigInt(Math.min(time, Number(block.timestamp) + 2));
  const hash = await wallet.writeContract({ address: d.reader, abi: Reader.abi, functionName: "push", args: [idx, px, bid, ask, t] });
  const rc = await pub.waitForTransactionReceipt({ hash });
  console.log(`${new Date().toISOString()} pushed ${idx.length} markets at HyperCore time ${t}: ${rc.status} ${hash}`);
}

/** Reference prices: the perp oracle where the asset has a perp, else the spot book's mid. */
async function refTick() {
  const [[xMeta, xCtx], [mMeta, mCtx], [sMeta]] = await Promise.all([
    post({ type: "metaAndAssetCtxs", dex: "xyz" }),
    post({ type: "metaAndAssetCtxs" }),
    post({ type: "spotMetaAndAssetCtxs" }),
  ]);
  const oracle = new Map();
  xMeta.universe.forEach((u, i) => !u.isDelisted && xCtx[i]?.oraclePx && oracle.set(u.name.replace(/^xyz:/, ""), xCtx[i].oraclePx));
  mMeta.universe.forEach((u, i) => !u.isDelisted && mCtx[i]?.oraclePx && !oracle.has(u.name) && oracle.set(u.name, mCtx[i].oraclePx));
  const pairName = new Map(sMeta.universe.map((u) => [u.index, u.name]));
  const assets = [], px = [];
  let time = Math.floor(Date.now() / 1000);
  for (const [name, m] of markets) {
    let p = oracle.get(m.underlying);
    if (!p) {
      const book = await post({ type: "l2Book", coin: pairName.get(m.spotIndex) });
      const [bids, asks] = book.levels ?? [[], []];
      if (!bids[0] || !asks[0]) {
        console.log(`  ${name}: no reference, skipped`);
        continue;
      }
      p = (Number(bids[0].px) + Number(asks[0].px)) / 2;
    }
    assets.push(m.spotIndex);
    px.push(units(p, m.szDecimals));
  }
  if (!assets.length) return console.log("nothing to push");
  const block = await pub.getBlock();
  const t = BigInt(Math.min(time, Number(block.timestamp) + 2));
  const hash = await wallet.writeContract({ address: d.reader, abi: Reader.abi, functionName: "pushRef", args: [assets, px, t] });
  const rc = await pub.waitForTransactionReceipt({ hash });
  console.log(`${new Date().toISOString()} pushed ${assets.length} references: ${rc.status} ${hash}`);
}
const run = REF ? refTick : tick;

if (ONCE) await run();
else {
  for (;;) {
    await run().catch((e) => console.error("tick failed:", e.shortMessage ?? e.message));
    await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
}
