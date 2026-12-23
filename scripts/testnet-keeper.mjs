// TESTNET ONLY. Keeps the HyperEVM testnet basket setup priced (scripts/deploy-testnet-baskets.mjs):
// every INTERVAL seconds it reads each test stock's Hyperliquid testnet perp oracle price (the xyz
// dex) and pushes it, with a ±5 bp book around it, to the PushedHyperCoreReader. The price adapter
// and every TestPool read that one snapshot, so baskets are created, bought and sold at Hyperliquid
// testnet's own stock prices. About once a day it also sets the factory's HYPE price (owner only),
// which basket creation needs to be under a day old.
//
//   KEEPER_KEY=0x… node scripts/testnet-keeper.mjs [--once]
//
// Stops nothing when it stops: prices just go stale after 5 minutes and new baskets, buys and sales
// revert until it runs again.
import { readFileSync } from "node:fs";
import { artifact, connect, ROOT } from "./lib/deployer.mjs";

const API = "https://api.hyperliquid-testnet.xyz/info";
export const PX_DECIMALS = 6;
export const HALF_SPREAD_BPS = 5n;

/** Pure: the push arguments for every market, from a metaAndAssetCtxs answer. Exported for the test. */
export function snapshotsFrom([meta, ctxs], markets) {
  const byCoin = new Map(meta.universe.map((u, i) => [u.name, ctxs[i]]));
  const idx = [], px = [], bid = [], ask = [];
  for (const m of Object.values(markets)) {
    const ctx = byCoin.get(m.coin);
    const p = ctx && Number(ctx.oraclePx);
    if (!p || !(p > 0)) throw new Error(`no oracle price for ${m.coin}`);
    const v = BigInt(Math.round(p * 10 ** PX_DECIMALS));
    idx.push(m.spotIndex);
    px.push(v);
    bid.push(v - (v * HALF_SPREAD_BPS) / 10_000n);
    ask.push(v + (v * HALF_SPREAD_BPS) / 10_000n);
  }
  return { idx, px, bid, ask };
}

async function info(body) {
  const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${body.type}: HTTP ${r.status}`);
  return r.json();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ONCE = process.argv.includes("--once");
  const INTERVAL = Number(process.env.INTERVAL ?? 60);
  const d = JSON.parse(readFileSync(new URL("deployments/hyperevmTestnet.json", ROOT), "utf8"));
  if (!process.env.KEEPER_KEY) {
    console.error("KEEPER_KEY is not set");
    process.exit(1);
  }
  const { pub, account, send } = await connect("hyperevmTestnet", { key: process.env.KEEPER_KEY });
  const Reader = artifact("hypercore/PushedHyperCoreReader.sol", "PushedHyperCoreReader");
  const Factory = artifact("BasketFactory.sol", "BasketFactory");
  const owner = await pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "owner" });
  const dexes = [...new Set(Object.values(d.markets).map((m) => m.coin.split(":")[0]))];
  console.log(`testnet keeper ${account.address}: ${Object.keys(d.markets).length} stocks every ${INTERVAL}s`);

  for (;;) {
    try {
      const snaps = { idx: [], px: [], bid: [], ask: [] };
      for (const dex of dexes) {
        const ms = Object.fromEntries(Object.entries(d.markets).filter(([, m]) => m.coin.startsWith(`${dex}:`)));
        const s = snapshotsFrom(await info({ type: "metaAndAssetCtxs", dex }), ms);
        for (const k of Object.keys(snaps)) snaps[k].push(...s[k]);
      }
      const time = BigInt(Math.floor(Date.now() / 1000) - 2);
      await send(`push ${snaps.idx.length} prices`, { address: d.reader, abi: Reader.abi, functionName: "push", args: [snaps.idx, snaps.px, snaps.bid, snaps.ask, time] });

      if (owner.toLowerCase() === account.address.toLowerCase()) {
        const at = await pub.readContract({ address: d.factory, abi: Factory.abi, functionName: "hypePriceUpdatedAt" });
        if (Date.now() / 1000 - Number(at) > 20 * 3600) {
          const hype = Number((await info({ type: "allMids" })).HYPE);
          if (hype > 0) await send(`HYPE price $${hype}`, { address: d.factory, abi: Factory.abi, functionName: "setHypePriceUsd18", args: [BigInt(Math.round(hype * 1e6)) * 10n ** 12n] });
        }
      }
    } catch (e) {
      console.error(`keeper: ${e.message}`);
    }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
}
