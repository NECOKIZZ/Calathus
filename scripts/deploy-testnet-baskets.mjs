// TESTNET ONLY. Puts the basket side of Calathus on HyperEVM testnet (chain 998), so the whole app can
// be tried end to end there. Hyperliquid's testnet has perps for most stocks but no spot stock tokens
// a basket could hold (TSLAX is the only one, and nobody trades it), so each stock gets a stand-in:
//
//   - TestStock: an 18-decimal ERC20 ("tTSLA") that only its pool can mint and burn;
//   - TestPool:  a USDC/TestStock pool with the Uniswap v3 swap interface the ZapRouter uses, trading at
//                the keeper's pushed price (Hyperliquid testnet's xyz perp oracle) less 0.3%;
//   - prices:    a PushedHyperCoreReader + HyperCorePriceAdapter, as on Elysium; the keeper
//                (scripts/testnet-keeper.mjs) pushes each stock's perp oracle price every minute.
//
// Then the same contracts as everywhere else: BasketFactory (priced by the InversePriceAdapter from
// deploy-inverse.mjs, so i token legs price at NAV and stocks fall back to the adapter above),
// ZapRouter (USDC in and out), BasketSeeder and FundingLeague. Testnet USDC is Circle's
// (config/hypercore-addresses.json).
//
//   DEPLOYER_KEY=0x… [KEEPER=0x…] [FEE_TO=0x…] node scripts/deploy-testnet-baskets.mjs [--dry-run]
//
// Run deploy-inverse.mjs first (it records the InversePriceAdapter), then again afterwards with
// FACTORY, ZAP_ROUTER and FALLBACK_ADAPTER from this script's output, which registers the i tokens in
// the factory, exempts the router from the quick-resale charge and points the InversePriceAdapter's
// stock fallback here. Re-running skips what deployments/hyperevmTestnet.json already records.
// The stocks are the testnet i token markets in config/inverse-markets.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";
import { snapshotsFrom, PX_DECIMALS } from "./testnet-keeper.mjs";

const DRY = process.argv.includes("--dry-run");
const OUT = new URL("deployments/hyperevmTestnet.json", ROOT);
const INV = JSON.parse(readFileSync(new URL("deployments/hyperevm.testnet.json", ROOT), "utf8"));
const addrs = JSON.parse(readFileSync(new URL("config/hypercore-addresses.json", ROOT), "utf8")).testnet;
const markets = JSON.parse(readFileSync(new URL("config/inverse-markets.json", ROOT), "utf8")).testnet;
const NAMES = { NVDA: "NVIDIA", TSLA: "Tesla", AAPL: "Apple", MSFT: "Microsoft", GOOGL: "Alphabet", AMZN: "Amazon", META: "Meta" };
const POOL_FEE_BPS = 30;
const MAX_AGE = 300;
const KIND_STOCK = 1;

const Reader = artifact("hypercore/PushedHyperCoreReader.sol", "PushedHyperCoreReader");
const Adapter = artifact("HyperCorePriceAdapter.sol", "HyperCorePriceAdapter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Zap = artifact("ZapRouter.sol", "ZapRouter");
const Seeder = artifact("BasketSeeder.sol", "BasketSeeder");
const League = artifact("FundingLeague.sol", "FundingLeague");
const Stock = artifact("testnet/TestStock.sol", "TestStock");
const Pool = artifact("testnet/TestPool.sol", "TestPool");

function nextMondayOpen(nowSec) {
  const d = new Date(nowSec * 1000);
  for (let k = 0; k <= 7; k++) {
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + k, 13, 30) / 1000;
    if (new Date(t * 1000).getUTCDay() === 1 && t > nowSec) return t;
  }
  throw new Error("no Monday in the next week?");
}
async function info(body) {
  const r = await fetch(addrs.infoApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${body.type}: HTTP ${r.status}`);
  return r.json();
}

if (!DRY && !process.env.DEPLOYER_KEY) {
  console.error("DEPLOYER_KEY is not set");
  process.exit(1);
}
const { id, pub, account, send, deploy } = await connect("hyperevmTestnet", { key: process.env.DEPLOYER_KEY ?? "0x" + "11".repeat(32) });
if (id !== 998) throw new Error(`expected HyperEVM testnet (998), got ${id}`);
const usdc = getAddress(INV.usdc ?? addrs.usdc);
const invAdapter = getAddress(INV.priceAdapter);
const keeper = getAddress(process.env.KEEPER ?? account.address);
const feeTo = getAddress(process.env.FEE_TO ?? INV.treasury ?? account.address);
console.log(`TESTNET: HyperEVM testnet (chain ${id}), deployer ${account.address}`);
console.log(`balance ${Number(await pub.getBalance({ address: account.address })) / 1e18} HYPE; keeper ${keeper}; fees to ${feeTo}`);
console.log(`stocks: ${markets.map((m) => m.stock).join(", ")}; factory priced by InversePriceAdapter ${invAdapter}`);
if (DRY) {
  console.log("\nDRY RUN: nothing sent.");
  process.exit(0);
}

let d = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
if (!d) d = { chain: "HyperEVM testnet", chainId: id, testnet: true, deployedAt: new Date().toISOString(), deployBlock: Number(await pub.getBlockNumber()), deployer: account.address, markets: {} };
const save = () => writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
d.dollar = { symbol: "USDC", token: usdc, decimals: 6 };
d.adapter = invAdapter;
d.inverse = Object.fromEntries(Object.entries(INV.inverse).map(([s, t]) => [s, { token: getAddress(t.token), stock: t.stock, deployBlock: t.deployBlock }]));

console.log("\ncontracts");
if (!d.reader) { d.reader = await deploy("PushedHyperCoreReader", Reader, [account.address, account.address]); save(); }
const pushNow = async () => {
  const s = { idx: [], px: [], bid: [], ask: [] };
  const all = Object.fromEntries(markets.map((m) => [m.stock, { coin: m.coin, spotIndex: m.perpReadIndex }]));
  const one = snapshotsFrom(await info({ type: "metaAndAssetCtxs", dex: "xyz" }), all);
  for (const k of Object.keys(s)) s[k].push(...one[k]);
  markets.forEach((m, i) => { if (d.markets[m.stock]) d.markets[m.stock].price = Number(one.px[i]) / 10 ** PX_DECIMALS; });
  d.prices = Object.fromEntries(markets.map((m, i) => [m.stock, Number(one.px[i]) / 10 ** PX_DECIMALS]));
  d.pricesAt = new Date().toISOString();
  await send(`push ${s.idx.length} prices`, { address: d.reader, abi: Reader.abi, functionName: "push", args: [s.idx, s.px, s.bid, s.ask, BigInt(Math.floor(Date.now() / 1000) - 2)] });
};
// Once the keeper owns the reader, it pushes prices itself: a rerun skips the push (SKIP_PUSH=1).
if (!process.env.SKIP_PUSH) await pushNow();
if (!d.stockAdapter) { d.stockAdapter = await deploy("HyperCorePriceAdapter", Adapter, [account.address, d.reader]); save(); }
if (!d.factory) { d.factory = await deploy("BasketFactory        ", Factory, [account.address, invAdapter]); save(); }
const hype = Number((await info({ type: "allMids" })).HYPE);
await send(`factory setHypePriceUsd18 $${hype}`, { address: d.factory, abi: Factory.abi, functionName: "setHypePriceUsd18", args: [BigInt(Math.round(hype * 1e6)) * 10n ** 12n] });
if (!d.zap) {
  d.zap = await deploy("ZapRouter            ", Zap, [account.address, usdc, d.factory, "0x0000000000000000000000000000000000000000", feeTo]);
  d.feeTo = feeTo;
  save();
  await send("factory setZapper", { address: d.factory, abi: Factory.abi, functionName: "setZapper", args: [d.zap, true] });
}
if (!d.seeder) {
  d.seeder = await deploy("BasketSeeder         ", Seeder, [usdc, d.factory, d.zap]);
  save();
  await send("zap setSeeder", { address: d.zap, abi: Zap.abi, functionName: "setSeeder", args: [d.seeder] });
}
if (!d.league) {
  const genesis = Number(process.env.LEAGUE_GENESIS ?? nextMondayOpen(Math.floor(Date.now() / 1000)));
  d.league = await deploy("FundingLeague        ", League, [account.address, usdc, d.factory, d.zap, BigInt(genesis), 1400n, keeper, feeTo, feeTo]);
  d.leagueGenesis = genesis;
  d.leagueKeeper = keeper;
  save();
}

console.log("\ntest stocks");
for (const m of markets) {
  const key = m.stock;
  const e = d.markets[key] ?? { underlying: key, coin: m.coin, spotIndex: m.perpReadIndex, pxDecimals: PX_DECIMALS, decimals: 18, kind: "STOCK", test: true };
  e.symbol = `t${key}`;
  e.price = d.prices[key];
  if (!e.token) { e.token = await deploy(`t${key}`.padEnd(7) + " TestStock", Stock, [`${NAMES[key] ?? key} (testnet)`, `t${key}`, account.address]); d.markets[key] = e; save(); }
  if (!e.pool) {
    e.pool = await deploy(`t${key}`.padEnd(7) + " TestPool ", Pool, [account.address, usdc, e.token, d.reader, m.perpReadIndex, PX_DECIMALS, POOL_FEE_BPS, MAX_AGE]);
    e.routes = [{ dex: "testpool", kind: "v3", pool: e.pool, liquidityUsd: 1_000_000 }];
    save();
    await send(`t${key} setMinter(pool)`, { address: e.token, abi: Stock.abi, functionName: "setMinter", args: [e.pool, true] });
  }
  // A redeploy brings a new factory and router, which know none of the stocks yet: set them up again.
  const target = `${d.factory}/${d.zap}`.toLowerCase();
  if (!e.configured || e.configuredFor !== target) {
    const market = { spotIndex: m.perpReadIndex, spotPxDecimals: PX_DECIMALS, maxSpreadBps: 100, maxAge: MAX_AGE, hasRef: false, refAsset: 0, refPxDecimals: 0, maxDeviationBps: 0, set: true };
    await send(`t${key} setMarket`, { address: d.stockAdapter, abi: Adapter.abi, functionName: "setMarket", args: [e.token, market] });
    await send(`t${key} setToken(STOCK)`, { address: d.factory, abi: Factory.abi, functionName: "setToken", args: [e.token, KIND_STOCK, true] });
    await send(`t${key} setRoutes`, { address: d.zap, abi: Zap.abi, functionName: "setRoutes", args: [e.token, [{ v4: false, usdIsToken0: BigInt(usdc) < BigInt(e.token), pool: e.pool, fee: 0, tickSpacing: 0 }]] });
    e.configured = true;
    e.configuredFor = target;
    save();
  }
}
if (keeper !== account.address) await send(`reader setKeeper(${keeper})`, { address: d.reader, abi: Reader.abi, functionName: "setKeeper", args: [keeper] });
d.keeper = keeper;
save();
console.log(`\ndone: ${Object.keys(d.markets).length} test stocks; saved deployments/hyperevmTestnet.json`);
console.log("Next:");
console.log(`  - FACTORY=${d.factory} ZAP_ROUTER=${d.zap} FALLBACK_ADAPTER=${d.stockAdapter} node scripts/deploy-inverse.mjs`);
console.log(`  - keep prices fresh: KEEPER_KEY=<keeper key> node scripts/testnet-keeper.mjs`);
