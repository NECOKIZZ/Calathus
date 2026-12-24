// Rehearses both keepers end to end on a local test chain, with test tokens and no real money.
//
//   npx hardhat node                       (in another terminal: a fresh local chain, no fork)
//   npm run keepers:rehearse
//
// It deploys the factory, a test price feed, three test stocks, test WHYPE and USDC, the fill desk and
// the rebalancer; opens a HYPE buy and a USDC seed as a second account; runs the fill keeper once and
// checks both filled at the price feed; then doubles one stock's price in a Balanced basket, runs the
// rebalance keeper once and checks it traded the basket back toward its weights. Everything goes to
// deployments/keepers.rehearsal.json (git-ignored), so no real deployment file is touched.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createWalletClient, http, defineChain, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const OUT = new URL("deployments/keepers.rehearsal.json", ROOT);
const BUYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // Hardhat's public test account #1
const { pub, send, deploy, account, id } = await connect("elysium", { rehearse: true });
if (id !== 31337) throw new Error(`expected a fresh local Hardhat chain (31337), got ${id}; run \`npx hardhat node\` without --fork`);
const chain = defineChain({ id, name: "local", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } } });
const buyer = privateKeyToAccount(BUYER_KEY);
const bw = createWalletClient({ account: buyer, chain, transport: http("http://127.0.0.1:8545") });
const asBuyer = async (label, req) => {
  const hash = await bw.writeContract({ ...req, account: buyer, chain });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`${label} reverted`);
  console.log(`  ${label}  ${hash}`);
  return rc;
};

const Adapter = artifact("mocks/MockPriceAdapter.sol", "MockPriceAdapter");
const Factory = artifact("BasketFactory.sol", "BasketFactory");
const Vault = artifact("BasketVault.sol", "BasketVault");
const Stock = artifact("mocks/MockStock.sol", "MockStock");
const Wrapped = artifact("mocks/MockWrappedNative.sol", "MockWrappedNative");
const Desk = artifact("FillDesk.sol", "FillDesk");
const Rebalancer = artifact("BasketRebalancer.sol", "BasketRebalancer");
const e18 = 10n ** 18n;
const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });

console.log("deploying test contracts");
const adapter = await deploy("price feed (test)", Adapter, []);
const factory = await deploy("BasketFactory", Factory, [account.address, adapter]);
const whype = await deploy("WHYPE (test)", Wrapped, []);
const usdc = await deploy("USDC (test)", Stock, ["USD Coin", "USDC", 6]);
const stocks = {};
for (const [sym, dec, px] of [["NVDA", 18, 200n], ["MSFT", 8, 500n], ["AMD", 18, 150n]]) {
  const t = await deploy(`${sym} (test)`, Stock, [sym, sym, dec]);
  stocks[sym] = { token: t, decimals: dec };
  await send(`price ${sym}`, { address: adapter, abi: Adapter.abi, functionName: "set", args: [t, px * e18] });
  await send(`list ${sym}`, { address: factory, abi: Factory.abi, functionName: "setToken", args: [t, 1, true] });
  await send(`stock for the keeper`, { address: t, abi: Stock.abi, functionName: "mint", args: [account.address, 1000n * 10n ** BigInt(dec)] });
}
await send("price HYPE $25", { address: adapter, abi: Adapter.abi, functionName: "set", args: [whype, 25n * e18] });
await send("factory HYPE price", { address: factory, abi: Factory.abi, functionName: "setHypePriceUsd18", args: [25n * e18] });
const desk = await deploy("FillDesk", Desk, [account.address, factory, whype, account.address]);
await send("desk takes USDC", { address: desk, abi: Desk.abi, functionName: "setPayToken", args: [usdc, 1] });
await send("desk filler", { address: desk, abi: Desk.abi, functionName: "setFiller", args: [account.address, true] });
await send("desk discount 0.5%", { address: desk, abi: Desk.abi, functionName: "setFillDiscountBps", args: [50] });
await send("factory zapper = desk", { address: factory, abi: Factory.abi, functionName: "setZapper", args: [desk, true] });
const rebalancer = await deploy("BasketRebalancer", Rebalancer, [account.address, factory, 50]);
await send("rebalancer keeper", { address: rebalancer, abi: Rebalancer.abi, functionName: "setKeeper", args: [account.address, true] });
// local only: Balanced on, so the rehearsal can make and trade one
await send("Balanced on (local only)", { address: factory, abi: Factory.abi, functionName: "setRebalancer", args: [rebalancer] });
await send("USDC for the buyer", { address: usdc, abi: Stock.abi, functionName: "mint", args: [buyer.address, 1000n * 10n ** 6n] });

const markets = Object.fromEntries(Object.entries(stocks).map(([k, s]) => [k, { token: s.token, decimals: s.decimals, kind: "STOCK" }]));
markets.HYPE = { token: whype, decimals: 18, kind: "PAY" };
mkdirSync(new URL("deployments/", ROOT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ chain: "local", chainId: id, factory, adapter, fillDesk: desk, rebalancer, whype, usdc, markets }, null, 1) + "\n");

// a Balanced basket, NVDA 40 / MSFT 30 / AMD 30, made by the keeper account in kind ($1,000)
const sorted = Object.entries(stocks).sort((a, b) => (BigInt(a[1].token) < BigInt(b[1].token) ? -1 : 1));
const W = { NVDA: 4000, MSFT: 3000, AMD: 3000 };
const PX = { NVDA: 200n, MSFT: 500n, AMD: 150n };
const params = (usd, mode) => ({
  name: "Rehearsal", symbol: mode ? "REHB" : "REHW",
  tokens: sorted.map(([, s]) => s.token),
  weightsBps: sorted.map(([k]) => W[k]),
  seedAmounts: sorted.map(([k, s]) => (usd * e18 * BigInt(W[k])) / 10000n * 10n ** BigInt(s.decimals) / (PX[k] * e18)),
  creatorFeeBps: 25, mode, thesis: "A rehearsal basket: three test stocks, used to check the keepers end to end.",
});
for (const [, s] of sorted) await send("allow factory", { address: s.token, abi: Stock.abi, functionName: "approve", args: [factory, 2n ** 255n] });
const balanced = params(1000n, 1);
await send("create a Balanced basket", { address: factory, abi: Factory.abi, functionName: "createBasket", args: [balanced] });
const basket = await read(factory, Factory.abi, "baskets", [0n]);

// orders from the buyer: 4 HYPE ($100) for the basket, and a $100 USDC seed for a Wild basket
await asBuyer("buyer: buy with 4 HYPE", { address: desk, abi: Desk.abi, functionName: "openBuyWithHype", args: [basket, 0n], value: parseEther("4") });
await asBuyer("buyer: allow USDC", { address: usdc, abi: Stock.abi, functionName: "approve", args: [desk, 2n ** 255n] });
const wild = { ...params(0n, 0), weightsBps: sorted.map(([k]) => (k === "NVDA" ? 5000 : 2500)) }; // 10% apart from the first
await asBuyer("buyer: seed with $100 USDC", { address: desk, abi: Desk.abi, functionName: "openSeed", args: [wild, usdc, 100n * 10n ** 6n] });

const env = { ...process.env, DEPLOYMENT: OUT.pathname };
const runKeeper = (script, args) => console.log(execFileSync("node", [new URL(`scripts/${script}`, ROOT).pathname, ...args], { env, encoding: "utf8" }));

console.log("\nfill keeper, status only");
runKeeper("fill-keeper.mjs", ["elysium", "--rehearse", "--status"]);
console.log("fill keeper, once");
runKeeper("fill-keeper.mjs", ["elysium", "--rehearse", "--once"]);
const o0 = await read(desk, Desk.abi, "order", [0n]);
const o1 = await read(desk, Desk.abi, "order", [1n]);
const shares = await read(basket, Vault.abi, "balanceOf", [buyer.address]);
if (o0.status !== 2 || o1.status !== 2) throw new Error(`orders not filled: ${o0.status}, ${o1.status}`);
const seeded = o1.basket;
const seedShares = await read(seeded, Vault.abi, "balanceOf", [buyer.address]);
console.log(`  buy filled: ${Number(shares) / 1e18} shares of the Balanced basket (≈ $${(Number(shares) / 1e18) * 10})`);
console.log(`  seed filled: ${seeded}, creator ${await read(seeded, Vault.abi, "creator")}, ${Number(seedShares) / 1e18} shares`);
if (Number(shares) / 1e18 < 9.8) throw new Error("the buy filled under its value");

console.log("\nNVDA doubles; rebalance keeper, status then once");
await send("NVDA to $400", { address: adapter, abi: Adapter.abi, functionName: "set", args: [stocks.NVDA.token, 400n * e18] });
runKeeper("rebalance-keeper.mjs", ["elysium", "--rehearse", "--status"]);
const before = await read(basket, Vault.abi, "held", [stocks.NVDA.token]);
runKeeper("rebalance-keeper.mjs", ["elysium", "--rehearse", "--once"]);
const after = await read(basket, Vault.abi, "held", [stocks.NVDA.token]);
if (!(after < before)) throw new Error("the rebalance keeper didn't trade");
console.log(`  NVDA held by the basket: ${Number(before) / 1e18} → ${Number(after) / 1e18}`);
console.log("\nPASS: both keepers filled and traded on the local chain");
