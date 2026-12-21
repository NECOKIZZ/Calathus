// TESTNET ONLY. Hyperliquid testnet's stock perps have empty books (spreads of 30-80%, nothing within
// 1% of the price), so an i token's hedge orders would never fill near the real price. This keeps a
// small two-sided book on each testnet i token market: every INTERVAL seconds it cancels its own
// resting orders and places a post-only bid and ask HALF_SPREAD_BPS either side of the perp's oracle
// price, SIZE_USD each. The quoting wallet needs testnet USDC as margin on the market's dex (xyz).
// It is a test fixture: it takes the other side of the runners' hedges and may carry losses.
//
//   QUOTER_KEY=0x… [SIZE_USD=500] [HALF_SPREAD_BPS=10] [INTERVAL=30] node scripts/testnet-quoter.mjs [--once] [--dry-run]
//
// --dry-run prints the orders it would place and sends nothing (no key needed).
import { readFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { signL1Action } from "../runner/src/hyperliquid.mjs";

const API = "https://api.hyperliquid-testnet.xyz";

/** Hyperliquid perp prices: at most 5 significant figures and at most 6 - szDecimals decimals. */
export function perpPx(x, szDecimals) {
  const sig = Number(x.toPrecision(5));
  const dec = Math.max(0, 6 - szDecimals);
  return String(Number(sig.toFixed(dec)));
}

/** Pure: the post-only bid and ask for each market around its oracle price. Exported for the test. */
export function quotesFrom([meta, ctxs], markets, { sizeUsd, halfSpreadBps }) {
  const byCoin = new Map(meta.universe.map((u, i) => [u.name, ctxs[i]]));
  const orders = [];
  for (const m of markets) {
    const oracle = Number(byCoin.get(m.coin)?.oraclePx);
    if (!(oracle > 0)) continue;
    const sz = Number((sizeUsd / oracle).toFixed(m.perpSzDecimals));
    if (!(sz > 0)) continue;
    for (const isBuy of [true, false]) {
      const p = oracle * (1 + ((isBuy ? -1 : 1) * halfSpreadBps) / 10_000);
      orders.push({ a: m.perpAssetId, b: isBuy, p: perpPx(p, m.perpSzDecimals), s: String(sz), r: false, t: { limit: { tif: "Alo" } } });
    }
  }
  return orders;
}

async function post(path, body) {
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const DRY = process.argv.includes("--dry-run");
  const ONCE = process.argv.includes("--once") || DRY;
  const sizeUsd = Number(process.env.SIZE_USD ?? 500);
  const halfSpreadBps = Number(process.env.HALF_SPREAD_BPS ?? 10);
  const INTERVAL = Number(process.env.INTERVAL ?? 30);
  const markets = JSON.parse(readFileSync(new URL("../config/inverse-markets.json", import.meta.url), "utf8")).testnet;
  const dexes = [...new Set(markets.map((m) => m.coin.split(":")[0]))];
  if (!DRY && !process.env.QUOTER_KEY) {
    console.error("QUOTER_KEY is not set (or pass --dry-run)");
    process.exit(1);
  }
  const account = DRY ? null : privateKeyToAccount(process.env.QUOTER_KEY);
  const exchange = async (action) => {
    const res = await post("/exchange", await signL1Action({ account, action, nonce: Date.now(), source: "b" }));
    if (res.status !== "ok") throw new Error(`exchange: ${JSON.stringify(res).slice(0, 300)}`);
    return res;
  };
  console.log(`testnet quoter ${account?.address ?? "(dry run)"}: ${markets.length} markets, $${sizeUsd} a side at ±${halfSpreadBps} bp`);
  for (;;) {
    try {
      for (const dex of dexes) {
        const ms = markets.filter((m) => m.coin.startsWith(`${dex}:`));
        const orders = quotesFrom(await post("/info", { type: "metaAndAssetCtxs", dex }), ms, { sizeUsd, halfSpreadBps });
        if (DRY) {
          for (const o of orders) console.log(`  ${o.b ? "bid" : "ask"} asset ${o.a} ${o.s} @ ${o.p}`);
          continue;
        }
        const open = await post("/info", { type: "openOrders", user: account.address, dex });
        const ids = new Map(ms.map((m) => [m.coin, m.perpAssetId]));
        const cancels = open.filter((o) => ids.has(o.coin)).map((o) => ({ a: ids.get(o.coin), o: o.oid }));
        if (cancels.length) await exchange({ type: "cancel", cancels });
        if (orders.length) await exchange({ type: "order", orders, grouping: "na" });
        console.log(`${new Date().toISOString()} ${dex}: cancelled ${cancels.length}, placed ${orders.length}`);
      }
    } catch (e) {
      console.error(`quoter: ${e.message}`);
    }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, INTERVAL * 1000));
  }
}
