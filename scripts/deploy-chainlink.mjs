// Deploys Calathus on a chain priced by Chainlink tokenized-equity feeds: Robinhood Chain or Base.
// One ChainlinkPriceAdapter and one BasketFactory; every listed stock gets its feed and is allowlisted.
//
//   Mainnet:   DEPLOYER_KEY=0x… [OWNER=0x…] [FEE_TO=0x…] node scripts/deploy-chainlink.mjs robinhood|base
//   Rehearsal: npx hardhat node --fork <chain rpc>      (in another terminal)
//              node scripts/deploy-chainlink.mjs robinhood|base --rehearse
//
// Markets come from markets/<chain>.json (`node scripts/markets.mjs <chain>`): the listed stocks, i.e.
// basketable and among the chain's 20 most liquid. Re-running with an existing deployments/<chain>.json
// only reconfigures feeds and the allowlist. Robinhood Stock Tokens carry an oraclePaused() flag (raised
// during corporate actions), which the adapter checks; B20 tokens on Base have no on-chain flag.
// It also deploys the ZapRouter (buy, sell and create baskets with the chain's dollar: USDG on Robinhood,
// USDC on Base), the BasketSeeder for shared basket seeds, and gives the router each stock's routes from markets/<chain>-pools.json (`node scripts/markets.mjs
// robinhoodPools` / `basePools`). Zap fees go to FEE_TO (default: OWNER, else the deployer).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { getAddress, encodeFunctionData, parseAbi } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const chainKey = process.argv[2];
if (!["robinhood", "base"].includes(chainKey)) {
  console.error("usage: node scripts/deploy-chainlink.mjs robinhood|base [--rehearse]");
  process.exit(1);
}
const REHEARSE = process.argv.includes("--rehearse");
if (!REHEARSE && !process.env.DEPLOYER_KEY) {
  console.error("DEPLOYER_KEY is not set (or pass --rehearse for a local fork)");
  process.exit(1);
}
const OUT = new URL(`deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT);
const Adapter = artifact("ChainlinkPriceAdapter.sol", "ChainlinkPriceAdapter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Zap = artifact("ZapRouter.sol", "ZapRouter");
const League = artifact("FundingLeague.sol", "FundingLeague");
const Seeder = artifact("BasketSeeder.sol", "BasketSeeder");

/** The League's first round starts at the next Monday's US open, 13:30 UTC (spec §4.3). */
function nextMondayOpen(nowSec) {
  const d = new Date(nowSec * 1000);
  for (let k = 0; k <= 7; k++) {
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + k, 13, 30) / 1000;
    if (new Date(t * 1000).getUTCDay() === 1 && t > nowSec) return t;
  }
  throw new Error("no Monday in the next week?");
}
const { c, id, pub, account, send, deploy } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.DEPLOYER_KEY });
const finalOwner = process.env.OWNER ? getAddress(process.env.OWNER) : null;
const MAX_AGE = 4 * 24 * 3600; // the feeds run 24/5 and hold over weekends and holidays

console.log(`${REHEARSE ? "REHEARSAL on a local fork of" : "MAINNET:"} ${c.name} (chain ${id}), deployer ${account.address}`);
console.log(`balance ${Number(await pub.getBalance({ address: account.address })) / 1e18} ${c.gas}\n`);

let d = !REHEARSE && existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
if (d && d.chainId !== id) d = null;
if (!d) {
  console.log("deploying");
  const adapter = await deploy("ChainlinkPriceAdapter", Adapter, [account.address]);
  const factory = await deploy("BasketFactory        ", Factory, [account.address, adapter]);
  d = { chain: c.name, chainId: id, deployedAt: new Date().toISOString(), deployBlock: Number((await pub.getBlock()).number), deployer: account.address, adapter, factory, markets: {} };
  mkdirSync(new URL("deployments/", ROOT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
} else {
  console.log(`using the deployment in deployments/${chainKey}.json`);
}

const m = JSON.parse(readFileSync(new URL(`markets/${chainKey}.json`, ROOT), "utf8"));
const listed = m.tokens.filter((t) => t.listed && t.feed);
const PAUSED = encodeFunctionData({ abi: parseAbi(["function oraclePaused() view returns (bool)"]), functionName: "oraclePaused" });
const KIND = { STOCK: 1, FUND: 2 };
console.log(`\nmarkets (${listed.length} listed)`);
for (const t of listed) {
  const token = getAddress(t.token);
  const flag = chainKey === "robinhood" ? [token, PAUSED] : ["0x0000000000000000000000000000000000000000", "0x"];
  const kind = t.kind === "etf" ? KIND.FUND : KIND.STOCK;
  await send(`${t.symbol.padEnd(6)} setFeed`, { address: d.adapter, abi: Adapter.abi, functionName: "setFeed", args: [token, getAddress(t.feed), MAX_AGE, ...flag] });
  await send(`${t.symbol.padEnd(6)} setToken(${kind === KIND.FUND ? "FUND" : "STOCK"})`, { address: d.factory, abi: Factory.abi, functionName: "setToken", args: [token, kind, true] });
  const [px, ok] = await pub.readContract({ address: d.adapter, abi: Adapter.abi, functionName: "priceOf", args: [token] });
  d.markets[t.symbol] = { token, feed: getAddress(t.feed), kind: kind === KIND.FUND ? "FUND" : "STOCK", decimals: t.decimals ?? 18, lastPrice: Number(px) / 1e18, priced: ok };
}
writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
const priced = Object.values(d.markets).filter((x) => x.priced).length;
console.log(`\n${priced} of ${listed.length} priced right now (a stale or paused feed only blocks new baskets)`);

// ---------------------------------------------------------------- the zap (Robinhood: USDG pools; Base: USDC pools)
{
  const pools = JSON.parse(readFileSync(new URL(`markets/${chainKey}-pools.json`, ROOT), "utf8"));
  const feeTo = getAddress(process.env.FEE_TO ?? finalOwner ?? account.address);
  if (!d.zap) {
    console.log(`\nzap router (${pools.dollar.symbol})`);
    d.zap = await deploy("ZapRouter            ", Zap, [account.address, getAddress(pools.dollar.token), d.factory, getAddress(pools.poolManager), feeTo]);
    await send("factory setZapper (create with USDG)", { address: d.factory, abi: Factory.abi, functionName: "setZapper", args: [d.zap, true] });
    d.dollar = { symbol: pools.dollar.symbol, token: getAddress(pools.dollar.token), decimals: pools.dollar.decimals };
    d.feeTo = feeTo;
    writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
  }
  console.log("\nzap routes");
  for (const r of pools.stocks) {
    if (!d.markets[r.symbol]) continue;
    if (!r.routes?.length) {
      console.log(`  ${r.symbol.padEnd(6)} no usable USDG pool: in-kind only`);
      continue;
    }
    const routes = r.routes.map((c) =>
      c.kind === "v3"
        ? { v4: false, usdIsToken0: false, pool: getAddress(c.pool), fee: 0, tickSpacing: 0 }
        : { v4: true, usdIsToken0: false, pool: "0x0000000000000000000000000000000000000000", fee: c.fee, tickSpacing: c.tickSpacing },
    );
    await send(`${r.symbol.padEnd(6)} setRoutes ${r.routes.map((c) => c.dex).join(" + ")}`, { address: d.zap, abi: Zap.abi, functionName: "setRoutes", args: [getAddress(r.token), routes] });
    d.markets[r.symbol].routes = r.routes.map((c) => ({ dex: c.dex, kind: c.kind, pool: c.pool, liquidityUsd: c.liquidityUsd }));
  }
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}

// ---------------------------------------------------------------- shared basket seeding
// The BasketSeeder lets several people seed one basket together (SPEC section 5). It buys through the
// zap router, so it needs one; the router only accepts seed money from the seeder it was given.
if (d.zap && !d.seeder) {
  console.log("\nshared basket seeding");
  d.seeder = await deploy("BasketSeeder         ", Seeder, [d.dollar.token, d.factory, d.zap]);
  await send("zap     setSeeder", { address: d.zap, abi: Zap.abi, functionName: "setSeeder", args: [d.seeder] });
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}

// ---------------------------------------------------------------- the Funding League
if (d.zap && !d.league) {
  const now = Number((await pub.getBlock()).timestamp);
  const genesis = Number(process.env.LEAGUE_GENESIS ?? nextMondayOpen(now));
  const keeper = getAddress(process.env.KEEPER ?? account.address);
  const feeTo = getAddress(d.feeTo ?? account.address);
  const season = getAddress(process.env.SEASON ?? feeTo);
  console.log(`\nfunding league (round 1 starts ${new Date(genesis * 1000).toISOString()})`);
  d.league = await deploy("FundingLeague        ", League, [account.address, d.dollar.token, d.factory, d.zap, BigInt(genesis), 1400n, keeper, feeTo, season]);
  d.leagueGenesis = genesis;
  d.leagueKeeper = keeper;
  d.deployBlock = d.deployBlock ?? Number((await pub.getBlock()).number);
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}

if (finalOwner && finalOwner !== account.address) {
  console.log(`\nhanding ownership to ${finalOwner}`);
  await send("adapter transferOwnership", { address: d.adapter, abi: Adapter.abi, functionName: "transferOwnership", args: [finalOwner] });
  await send("factory transferOwnership", { address: d.factory, abi: Factory.abi, functionName: "transferOwnership", args: [finalOwner] });
  if (d.zap) await send("zap     transferOwnership", { address: d.zap, abi: Zap.abi, functionName: "transferOwnership", args: [finalOwner] });
  if (d.league) await send("league  transferOwnership", { address: d.league, abi: League.abi, functionName: "transferOwnership", args: [finalOwner] });
  d.owner = finalOwner;
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}
console.log(`done; saved deployments/${chainKey}${REHEARSE ? ".rehearsal" : ""}.json`);
