// Deploys Calathus on Elysium: the pushed HyperCore reader (until Kinetiq's precompile is live), the
// HyperCore price adapter, the basket factory, and every listed Hyperliquid stock that is bridged.
//
//   Mainnet:   DEPLOYER_KEY=0x… [KEEPER=0x…] [OWNER=0x…] node scripts/deploy-elysium.mjs
//   Rehearsal: npx hardhat node --fork https://rpc.elysium.kinetiq.xyz   (in another terminal)
//              node scripts/deploy-elysium.mjs --rehearse
//
// Markets come from markets/elysium.json (run `node scripts/markets.mjs hyperliquid && node
// scripts/markets.mjs elysium` first). Re-running with an existing deployments/elysium.json only
// (re)configures markets, so a stock bridged later (e.g. SPCXD) is added by running it again.
// KEEPER defaults to the deployer; OWNER, if set, receives ownership of every contract at the end.
//
// Paying in HYPE or USDC (FillDesk) and Balanced baskets (BasketRebalancer): set WHYPE=0x… (wrapped
// HYPE on Elysium) and USDC=0x… and the script also prices HYPE (its HyperCore spot pair, found from
// Hyperliquid's API), deploys the fill desk as the factory's zapper with FILLER (default: KEEPER) as
// its filler, and deploys the rebalancer with the same FILLER as its keeper (both trade from its stock). Balanced baskets stay off: the
// owner turns them on with factory.setRebalancer(<rebalancer>) once the rebalance keeper runs.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createPublicClient, createWalletClient, http, defineChain, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const REHEARSE = process.argv.includes("--rehearse");
const ROOT = new URL("../", import.meta.url);
const OUT = new URL(REHEARSE ? "deployments/elysium.rehearsal.json" : "deployments/elysium.json", ROOT);
const rpcUrl = REHEARSE ? "http://127.0.0.1:8545" : (process.env.ELYSIUM_RPC_URL ?? "https://rpc.elysium.kinetiq.xyz");
// Hardhat's first default account (public, well-known test key), only for the local rehearsal
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const key = REHEARSE ? TEST_KEY : process.env.DEPLOYER_KEY;
if (!key) {
  console.error("DEPLOYER_KEY is not set (or pass --rehearse for a local fork)");
  process.exit(1);
}

const art = (path, name) => JSON.parse(readFileSync(new URL(`artifacts/contracts/${path}/${name}.json`, ROOT), "utf8"));
const Reader = art("hypercore/PushedHyperCoreReader.sol", "PushedHyperCoreReader");
const Adapter = art("HyperCorePriceAdapter.sol", "HyperCorePriceAdapter");
const Factory = art("BasketFactory.sol", "BasketFactory");
const Desk = art("FillDesk.sol", "FillDesk");
const Rebalancer = art("BasketRebalancer.sol", "BasketRebalancer");

const transport = http(rpcUrl);
const pub = createPublicClient({ transport });
const chainId = await pub.getChainId();
if (!REHEARSE && chainId !== 99901) throw new Error(`expected Elysium mainnet (99901), got chain ${chainId}`);
const chain = defineChain({
  id: chainId,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});
const account = privateKeyToAccount(key);
const wallet = createWalletClient({ account, chain, transport });
const keeper = getAddress(process.env.KEEPER ?? account.address);
const finalOwner = process.env.OWNER ? getAddress(process.env.OWNER) : null;

console.log(`${REHEARSE ? "REHEARSAL on a local fork" : "Elysium MAINNET"} (chain ${chainId}), deployer ${account.address}`);
console.log(`balance ${Number(await pub.getBalance({ address: account.address })) / 1e18} HYPE\n`);

async function send(label, req) {
  const hash = await wallet.writeContract({ ...req, account, chain });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${label} reverted (${hash})`);
  console.log(`  ${label}  ${hash}`);
  return rc;
}
async function deploy(label, a, args) {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args, account, chain });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success" || !rc.contractAddress) throw new Error(`${label} deploy failed (${hash})`);
  console.log(`  ${label} ${rc.contractAddress}`);
  return rc.contractAddress;
}

// ---------------------------------------------------------------- contracts
// a rehearsal always starts from a fresh fork, so it always deploys
let d = !REHEARSE && existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
if (d && d.chainId !== chainId) d = null;
if (!d) {
  console.log("deploying");
  const reader = await deploy("PushedHyperCoreReader", Reader, [account.address, keeper]);
  const adapter = await deploy("HyperCorePriceAdapter", Adapter, [account.address, reader]);
  const factory = await deploy("BasketFactory        ", Factory, [account.address, adapter]);
  d = { chain: "Elysium", chainId, deployedAt: new Date().toISOString(), deployer: account.address, keeper, reader, adapter, factory, markets: {} };
  mkdirSync(new URL("deployments/", ROOT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
} else {
  console.log(`using the deployment in ${OUT.pathname.split("/").slice(-2).join("/")}`);
}

// ---------------------------------------------------------------- markets
const ely = JSON.parse(readFileSync(new URL("markets/elysium.json", ROOT), "utf8"));
const FUNDS = new Set(["SPY", "QQQ"]);
const KIND = { STOCK: 1, FUND: 2 };
console.log("\nmarkets");
for (const t of ely.tokens) {
  if (!t.bridged) {
    console.log(`  ${t.token.padEnd(7)} not bridged to Elysium yet: skipped`);
    continue;
  }
  const token = getAddress(t.elysium);
  const market = {
    spotIndex: t.spotIndex,
    spotPxDecimals: 8 - t.szDecimals,
    maxSpreadBps: 100, // 1%
    maxAge: 300, //       the keeper pushes every minute
    hasRef: false, //     no perp oracle on the pushed reader; turned on with the precompile
    refAsset: 0,
    refPxDecimals: 0,
    maxDeviationBps: 0,
    set: true,
  };
  const kind = FUNDS.has(t.underlying) ? KIND.FUND : KIND.STOCK;
  await send(`${t.token.padEnd(7)} setMarket(${t.spotIndex})`, { address: d.adapter, abi: Adapter.abi, functionName: "setMarket", args: [token, market] });
  await send(`${t.token.padEnd(7)} setToken(${kind === KIND.FUND ? "FUND" : "STOCK"})`, { address: d.factory, abi: Factory.abi, functionName: "setToken", args: [token, kind, true] });
  d.markets[t.token] = { token, underlying: t.underlying, spotIndex: t.spotIndex, szDecimals: t.szDecimals, decimals: t.decimals, kind: kind === KIND.FUND ? "FUND" : "STOCK" };
}
writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");

// ---------------------------------------------------------------- HYPE, fill desk, rebalancer
if (process.env.WHYPE && process.env.USDC) {
  const whype = getAddress(process.env.WHYPE);
  const usdc = getAddress(process.env.USDC);
  const filler = getAddress(process.env.FILLER ?? keeper);
  console.log("\nHYPE, fill desk and rebalancer");
  // HYPE's spot pair against USDC on HyperCore, from the API rather than a remembered index
  const meta = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "spotMeta" }) }).then((r) => r.json());
  const hypeTok = meta.tokens.find((t) => t.name === "HYPE");
  const usdcTok = meta.tokens.find((t) => t.name === "USDC");
  const pair = meta.universe.find((u) => u.tokens[0] === hypeTok.index && u.tokens[1] === usdcTok.index);
  if (!pair) throw new Error("no HYPE/USDC spot pair in Hyperliquid's spotMeta");
  const hypeMarket = { spotIndex: pair.index, spotPxDecimals: 8 - hypeTok.szDecimals, maxSpreadBps: 100, maxAge: 300, hasRef: false, refAsset: 0, refPxDecimals: 0, maxDeviationBps: 0, set: true };
  await send(`HYPE    setMarket(${pair.index})`, { address: d.adapter, abi: Adapter.abi, functionName: "setMarket", args: [whype, hypeMarket] });
  // the price keeper pushes every entry in d.markets; HYPE is priced but never allowlisted in baskets
  d.markets.HYPE = { token: whype, underlying: "HYPE", spotIndex: pair.index, szDecimals: hypeTok.szDecimals, decimals: 18, kind: "PAY" };
  if (!d.fillDesk) {
    d.fillDesk = await deploy("FillDesk", Desk, [account.address, d.factory, whype, process.env.FEE_TO ? getAddress(process.env.FEE_TO) : (finalOwner ?? account.address)]);
    await send("desk    setPayToken(USDC)", { address: d.fillDesk, abi: Desk.abi, functionName: "setPayToken", args: [usdc, 1] });
    await send("desk    setFiller", { address: d.fillDesk, abi: Desk.abi, functionName: "setFiller", args: [filler, true] });
    await send("desk    setFillDiscountBps(50)", { address: d.fillDesk, abi: Desk.abi, functionName: "setFillDiscountBps", args: [50] });
    // Elysium has no zap router: the desk is the one contract that creates baskets for a creator
    await send("factory setZapper(desk)", { address: d.factory, abi: Factory.abi, functionName: "setZapper", args: [d.fillDesk] });
  }
  if (!d.rebalancer) {
    d.rebalancer = await deploy("BasketRebalancer", Rebalancer, [account.address, d.factory, 50]);
    // the same wallet as the filler: both trade from its stock
    await send("rebalancer setKeeper", { address: d.rebalancer, abi: Rebalancer.abi, functionName: "setKeeper", args: [filler, true] });
  }
  Object.assign(d, { whype, usdc, filler });
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}

// ---------------------------------------------------------------- hand over
if (finalOwner && finalOwner !== account.address) {
  console.log(`\nhanding ownership to ${finalOwner}`);
  await send("reader  transferOwnership", { address: d.reader, abi: Reader.abi, functionName: "transferOwnership", args: [finalOwner] });
  await send("adapter transferOwnership", { address: d.adapter, abi: Adapter.abi, functionName: "transferOwnership", args: [finalOwner] });
  await send("factory transferOwnership", { address: d.factory, abi: Factory.abi, functionName: "transferOwnership", args: [finalOwner] });
  if (d.fillDesk) await send("desk    transferOwnership", { address: d.fillDesk, abi: Desk.abi, functionName: "transferOwnership", args: [finalOwner] });
  if (d.rebalancer) await send("rebalancer transferOwnership", { address: d.rebalancer, abi: Rebalancer.abi, functionName: "transferOwnership", args: [finalOwner] });
  d.owner = finalOwner;
  writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
}
console.log(`\ndone: ${Object.keys(d.markets).length} markets; saved ${OUT.pathname.split("/").slice(-2).join("/")}`);
