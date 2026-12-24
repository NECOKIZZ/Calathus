// Deploys Calathus inverse tokens (i tokens) on HyperEVM: one HyperCoreAccountReader and one
// InverseToken per entry in config/inverse-markets.json (SPEC sections 3 and 6). Each token is its
// own Hyperliquid account; its seed ($200) is then filled by anyone with commitSeed / executeSeed,
// and only after that can a basket hold it (owner's decision, 19 Dec 2026).
//
//   Testnet:   DEPLOYER_KEY=0x… [GUARDIAN=0x…] [TREASURY=0x…] node scripts/deploy-inverse.mjs
//   Mainnet:   DEPLOYER_KEY=0x… [GUARDIAN=0x…] [TREASURY=0x…] node scripts/deploy-inverse.mjs --mainnet
//   Rehearsal: npx hardhat node --fork <HyperEVM rpc>   (in another terminal)
//              node scripts/deploy-inverse.mjs --rehearse [--mainnet]   (--mainnet uses the mainnet markets)
//
// Testnet is the default; mainnet needs --mainnet. GUARDIAN (default: the deployer) approves the
// trade-only agent wallets and can pause mints; TREASURY (default: the deployer) gets the seed fee and
// the kept fees. Re-running skips i tokens already in deployments/hyperevm[.testnet].json, so a new
// market is added by adding it to the config and running again.
//
// Before go-live, check each reader with verifyMarket() (this script does, except on a local fork,
// where HyperCore's read precompiles don't exist). verifyMarket asserts coin and size decimals
// on chain, that the spot pair's quote token is USDC and its base token is the configured
// spotBaseToken with the configured size decimals, and the reader constructor cross-checks
// asset id/dex arithmetic. Then approve the runner's agent wallets with
// setAgent from the guardian, then seed the token.
//
// Price feed: the script also deploys an InversePriceAdapter (an i token's price is its own NAV per
// share) and registers every i token in it. Stocks and anything else go to a fallback adapter:
// FALLBACK_ADAPTER=0x… if set, otherwise a new HyperCorePriceAdapter on a HyperEvmL1Reader (with no
// stock markets yet; add them with setMarket). A basket factory or zap router on HyperEVM must use the
// InversePriceAdapter's address. The adapters go to ADAPTER_OWNER (default: the guardian) at the end.
//
// FALLBACK_ADAPTER is checked: it must be a contract that answers priceOf, and it can't be the
// InversePriceAdapter itself or an adapter that points back to it (stocks would then never price).
// Setting it again later points the existing InversePriceAdapter at it (setFallback). The deployment
// file always records the fallback the adapter points at on chain, so a call still pending for the
// owner doesn't change the record. Only adapters this script deployed are handed to ADAPTER_OWNER; a
// supplied fallback keeps its own owner, which is printed. An adapter of ours that ends the run with
// another owner than ADAPTER_OWNER is listed as pending (exit 2), not only warned about.
// FACTORY is checked the same way before anything is deployed: a contract answering tokenInfo and owner.
//
// Factory: FACTORY=0x… (the basket factory on this chain) registers each i token there
// (setToken(token, INVERSE, true)), so baskets and the zap router treat it as an i token, not a stock
// that needs a pool. Without FACTORY, or when the deployer doesn't own the factory, the calls are
// printed for the factory's owner, and the run ends with "pending", exit code 2.
//
// Quick-resale charge: ZAP_ROUTER=0x… (the zap router on this chain, remembered in the deployment
// file) is exempted on every live i token (setQuickExempt, guardian only), so basket exits neither pay
// the charge nor pass fresh shares on. Retired tokens are left alone. When the deployer isn't a
// token's guardian, the call is printed for the guardian and the run ends "pending" (exit 2). Without
// a router address the run prints a WARNING: basket sales of fresh shares would then pay the charge.
//
// --fresh redeploys every i token in the config even if it is already deployed (needed whenever the
// InverseToken contract changes; tokens are not upgradeable). The old addresses move to `retired`:
// switched off in the price adapter, closed to new basket mints in the factory (mintable false, so
// baskets that hold one can still be redeemed) and their own mints paused (guardian). On mainnet,
// --fresh also needs --confirm. --dry-run prints what a run would do and sends nothing.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const REHEARSE = process.argv.includes("--rehearse");
const FRESH = process.argv.includes("--fresh");
const DRY = process.argv.includes("--dry-run");
if (MAINNET && FRESH && !REHEARSE && !process.argv.includes("--confirm")) {
  console.error("--mainnet --fresh retires every live i token. Add --confirm to go ahead (try --dry-run first).");
  process.exit(1);
}
if (!REHEARSE && !DRY && !process.env.DEPLOYER_KEY) {
  console.error("DEPLOYER_KEY is not set (or pass --rehearse for a local fork)");
  process.exit(1);
}
const net = MAINNET ? "mainnet" : "testnet";
const OUT = new URL(`deployments/hyperevm${MAINNET ? "" : ".testnet"}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT);
const addrs = JSON.parse(readFileSync(new URL("config/hypercore-addresses.json", ROOT), "utf8"));
const markets = JSON.parse(readFileSync(new URL("config/inverse-markets.json", ROOT), "utf8"))[net] ?? [];
// On mainnet every i token needs a spot pair: the token's mint and sale price check (mark within 3% of
// spot) is skipped without one, and a pushed mark would price shares (CEO verification, 24 Dec).
if (MAINNET) {
  const bare = markets.filter((m) => m.spotPairIndex === 4294967295).map((m) => m.symbol);
  if (bare.length) {
    console.error(`no spot pair for ${bare.join(", ")}: on mainnet each i token needs one (config/inverse-markets.json)`);
    process.exit(1);
  }
}
if (markets.length === 0) {
  console.error(`config/inverse-markets.json has no ${net} markets yet`);
  process.exit(1);
}
const Reader = artifact("hypercore/HyperCoreAccountReader.sol", "HyperCoreAccountReader");
const Token = artifact("InverseToken.sol", "InverseToken");
const InvAdapter = artifact("InversePriceAdapter.sol", "InversePriceAdapter");
const CoreAdapter = artifact("HyperCorePriceAdapter.sol", "HyperCorePriceAdapter");
const L1Reader = artifact("hypercore/HyperEvmL1Reader.sol", "HyperEvmL1Reader");

// a dry run reads with a throwaway key (it never signs anything)
const { c, id, pub, account, deploy, send } = await connect(MAINNET ? "hyperevm" : "hyperevmTestnet", { rehearse: REHEARSE, key: process.env.DEPLOYER_KEY ?? (DRY ? "0x" + "11".repeat(32) : undefined) });
const guardian = getAddress(process.env.GUARDIAN ?? account.address);
const treasury = getAddress(process.env.TREASURY ?? account.address);
const usdc = getAddress(addrs[net].usdc);
const coreWriter = getAddress(addrs.coreWriter);
const coreDepositWallet = getAddress(addrs[net].coreDepositWallet);

console.log(`${REHEARSE ? "REHEARSAL on a local fork of" : MAINNET ? "MAINNET:" : "TESTNET:"} ${c.name} (chain ${id}), deployer ${account.address}`);
console.log(`guardian ${guardian}, treasury ${treasury}`);
console.log(`balance ${Number(await pub.getBalance({ address: account.address })) / 1e18} ${c.gas}\n`);

let d = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
if (d && d.chainId !== id) d = null;
// a rehearsal file outlives its local chain: reuse it only while its contracts still exist there,
// so re-runs and --fresh can be rehearsed too
if (d && REHEARSE) {
  const any = Object.values(d.inverse ?? {})[0]?.token ?? d.priceAdapter;
  if (!any || (await pub.getCode({ address: any })) === undefined) d = null;
}
if (!d) d = { chain: c.name, chainId: id, deployedAt: new Date().toISOString(), deployBlock: Number((await pub.getBlock()).number), deployer: account.address, guardian, treasury, usdc, inverse: {} };
mkdirSync(new URL("deployments/", ROOT), { recursive: true });
const save = () => !DRY && writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");

const factory = process.env.FACTORY ? getAddress(process.env.FACTORY) : (d.factory ?? null);
const zapRouter = process.env.ZAP_ROUTER ? getAddress(process.env.ZAP_ROUTER) : (d.zapRouter ?? null);
const NO_ROUTER_WARNING = "WARNING: no ZAP_ROUTER given or on record, so the zap router is not exempt from the quick-resale charge. Basket sales of fresh shares would pay it; rerun with ZAP_ROUTER=0x…";
const adapterOwner = getAddress(process.env.ADAPTER_OWNER ?? guardian);
const fallbackEnv = process.env.FALLBACK_ADAPTER ? getAddress(process.env.FALLBACK_ADAPTER) : null;
const ownableAbi = [{ type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] }];
const ownerOf = (address) => pub.readContract({ address, abi: ownableAbi, functionName: "owner" }).then(getAddress, () => null);

/** A fallback adapter must be a contract that answers priceOf (any answer, even "no price"). */
async function checkFallback(address) {
  const code = await pub.getCode({ address });
  if (!code || code === "0x") throw new Error(`FALLBACK_ADAPTER ${address} has no code: not a contract`);
  try {
    await pub.readContract({ address, abi: CoreAdapter.abi, functionName: "priceOf", args: [usdc] });
  } catch (e) {
    throw new Error(`FALLBACK_ADAPTER ${address} doesn't answer priceOf(address): ${e.shortMessage ?? e.message}`);
  }
}
/** The factory must be a basket factory: a contract answering tokenInfo(address) and owner(). */
async function checkFactory(address) {
  const code = await pub.getCode({ address });
  if (!code || code === "0x") throw new Error(`FACTORY ${address} has no code: not a contract`);
  const Factory = artifact("BasketFactory.sol", "BasketFactory");
  try {
    await pub.readContract({ address, abi: Factory.abi, functionName: "tokenInfo", args: [usdc] });
  } catch (e) {
    throw new Error(`FACTORY ${address} doesn't answer tokenInfo(address): not a basket factory (${e.shortMessage ?? e.message})`);
  }
  if ((await ownerOf(address)) === null) throw new Error(`FACTORY ${address} doesn't answer owner(): not a basket factory`);
}
try {
  if (fallbackEnv) {
    // an adapter can't fall back to itself, or to one that falls back to it: stocks would never price
    if (d.priceAdapter && fallbackEnv === getAddress(d.priceAdapter)) throw new Error(`FALLBACK_ADAPTER ${fallbackEnv} is the InversePriceAdapter itself`);
    await checkFallback(fallbackEnv);
    const back = await pub.readContract({ address: fallbackEnv, abi: InvAdapter.abi, functionName: "fallbackAdapter" }).then(getAddress, () => null);
    if (back && d.priceAdapter && back === getAddress(d.priceAdapter)) throw new Error(`FALLBACK_ADAPTER ${fallbackEnv} falls back to the InversePriceAdapter: a loop`);
  }
  if (factory) await checkFactory(factory);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

if (DRY) {
  console.log("DRY RUN: nothing is sent and the deployment file is not changed.\n");
  const todo = markets.filter((m) => FRESH || !d.inverse[m.symbol]).map((m) => m.symbol);
  if (FRESH && Object.keys(d.inverse).length) console.log(`retire: ${Object.keys(d.inverse).join(", ")} (adapter off, factory mintable false, mints paused)`);
  console.log(`deploy i tokens: ${todo.length ? todo.join(", ") : "none"}`);
  console.log(`price adapter: ${d.priceAdapter ?? `new InversePriceAdapter, fallback ${fallbackEnv ?? "a new HyperCorePriceAdapter (no stock markets yet)"}`}`);
  if (d.priceAdapter && fallbackEnv && fallbackEnv !== d.priceAdapterFallback) console.log(`  fallback changes ${d.priceAdapterFallback} -> ${fallbackEnv}`);
  console.log(`adapter owner after the run: ${adapterOwner}`);
  console.log(`factory: ${factory ?? "none given (set FACTORY to register the i tokens there)"}`);
  console.log(zapRouter ? `quick-resale exemption for the zap router ${zapRouter} on every live i token` : NO_ROUTER_WARNING);
  if (FRESH && guardian !== d.guardian) console.log(`guardian on record changes ${d.guardian} -> ${guardian}`);
  process.exit(0);
}

if (FRESH) {
  d.retired ??= [];
  for (const [symbol, t] of Object.entries(d.inverse)) d.retired.push({ symbol, ...t, guardian: d.guardian, retiredAt: new Date().toISOString() });
  d.inverse = {};
  if (d.retired.length) console.log(`--fresh: ${d.retired.length} earlier i token(s) moved to retired`);
  // the new tokens answer to this run's guardian and treasury
  d.guardian = guardian;
  d.treasury = treasury;
}

for (const m of markets) {
  if (d.inverse[m.symbol]) {
    console.log(`${m.symbol.padEnd(6)} already deployed at ${d.inverse[m.symbol].token}: skipped`);
    continue;
  }
  console.log(`${m.symbol} (${m.coin})`);
  // Recorded per token so the web app's seeding-alert event scan starts at this token's
  // deployment instead of genesis. Captured before deploying, so it can only be early.
  const deployBlock = Number((await pub.getBlock()).number);
  const reader = await deploy("  HyperCoreAccountReader", Reader, [m.perpReadIndex, m.perpAssetId, m.perpDexIndex, m.perpSzDecimals, m.spotPairIndex, m.spotSzDecimals, m.coin, m.spotBaseToken ?? ""]);
  if (REHEARSE) {
    console.log("  verifyMarket skipped: a local fork has no HyperCore read precompiles");
  } else {
    // Checks the coin name and size decimals against perpAssetInfo and the spot pair
    // against spotInfo/tokenInfo, so a wrong index never gets a token deployed on it.
    const okMarket = await pub.readContract({ address: reader, abi: Reader.abi, functionName: "verifyMarket" });
    if (!okMarket) throw new Error(`${m.symbol}: verifyMarket returned false; check the config`);
    console.log("  verifyMarket ok");
  }
  const token = await deploy("  InverseToken          ", Token, [m.name, m.symbol, usdc, treasury, reader, coreWriter, coreDepositWallet, m.perpReadIndex, m.perpDexIndex, guardian]); // token takes the read index, not the asset id
  d.inverse[m.symbol] = { token, stock: m.stock, reader, coin: m.coin, perpReadIndex: m.perpReadIndex, perpAssetId: m.perpAssetId, perpDexIndex: m.perpDexIndex, deployBlock };
  // Top-level deployBlock is the first token's, for readers that scan the whole file.
  // Only set it when this run deployed the file's first token, never backdate old ones.
  if (d.deployBlock === undefined && Object.keys(d.inverse).length === 1) d.deployBlock = deployBlock;
  save();
}
save();

// ---------------------------------------------------------------- price feed
const pending = []; // calls someone else has to make before the i tokens are usable
if (!d.priceAdapter) {
  console.log("\nprice feed");
  let fallback = fallbackEnv;
  if (!fallback) {
    const l1 = await deploy("  HyperEvmL1Reader       ", L1Reader, []);
    fallback = await deploy("  HyperCorePriceAdapter  ", CoreAdapter, [account.address, l1]);
    d.stockAdapter = fallback;
    d.l1Reader = l1;
  }
  d.priceAdapter = await deploy("  InversePriceAdapter    ", InvAdapter, [account.address, fallback]);
  d.priceAdapterFallback = fallback;
  save();
}
const A = { address: d.priceAdapter, abi: InvAdapter.abi };
const adapterOwnedByMe = (await ownerOf(d.priceAdapter)) === account.address;
const call = (target, text) => pending.push(`  ${target}  ${text}`);

// a changed FALLBACK_ADAPTER is applied to the existing adapter, not silently ignored
const currentFallback = getAddress(await pub.readContract({ ...A, functionName: "fallbackAdapter" }));
if (fallbackEnv && fallbackEnv !== currentFallback) {
  if (adapterOwnedByMe) await send(`  setFallback ${fallbackEnv}`, { ...A, functionName: "setFallback", args: [fallbackEnv] });
  else call(d.priceAdapter, `setFallback(${fallbackEnv})`);
}
// the record follows the chain: a setFallback still pending for the owner leaves it as it is
d.priceAdapterFallback = getAddress(await pub.readContract({ ...A, functionName: "fallbackAdapter" }));

const toSet = [];
for (const [symbol, t] of Object.entries(d.inverse)) {
  if (!(await pub.readContract({ ...A, functionName: "isInverse", args: [t.token] }))) toSet.push([symbol, t.token, true]);
}
for (const t of d.retired ?? []) {
  if (await pub.readContract({ ...A, functionName: "isInverse", args: [t.token] })) toSet.push([`${t.symbol} (retired)`, t.token, false]);
}
for (const [symbol, token, on] of toSet) {
  if (adapterOwnedByMe) await send(`  setInverse ${symbol.padEnd(16)} ${on}`, { ...A, functionName: "setInverse", args: [token, on] });
  else call(d.priceAdapter, `setInverse(${token}, ${on})  ${symbol}`);
}

// ---------------------------------------------------------------- factory
if (factory) {
  d.factory = factory;
  const Factory = artifact("BasketFactory.sol", "BasketFactory");
  const F = { address: factory, abi: Factory.abi };
  const INVERSE_KIND = 4; // BasketFactory.Kind.INVERSE
  const factoryOwnedByMe = (await ownerOf(factory)) === account.address;
  const want = [
    ...Object.entries(d.inverse).map(([symbol, t]) => [symbol, t.token, true]),
    // retired: still an i token (baskets holding one keep redeeming) but closed to new mints
    ...(d.retired ?? []).map((t) => [`${t.symbol} (retired)`, t.token, false]),
  ];
  for (const [symbol, token, mintable] of want) {
    const [kind, isMintable] = await pub.readContract({ ...F, functionName: "tokenInfo", args: [token] });
    if (Number(kind) === INVERSE_KIND && isMintable === mintable) continue;
    if (factoryOwnedByMe) await send(`  factory setToken ${symbol.padEnd(16)} mintable ${mintable}`, { ...F, functionName: "setToken", args: [token, INVERSE_KIND, mintable] });
    else call(factory, `setToken(${token}, 4 /* INVERSE */, ${mintable})  ${symbol}`);
  }
}

// retired tokens stop taking money directly too (the guardian of the old token)
for (const t of d.retired ?? []) {
  if (await pub.readContract({ address: t.token, abi: Token.abi, functionName: "mintsPaused" })) continue;
  const g = getAddress(await pub.readContract({ address: t.token, abi: Token.abi, functionName: "guardian" }));
  if (g === account.address) await send(`  ${t.symbol} (retired) setMintsPaused true`, { address: t.token, abi: Token.abi, functionName: "setMintsPaused", args: [true] });
  else call(t.token, `setMintsPaused(true)  ${t.symbol} (retired), from its guardian ${g}`);
}

// ---------------------------------------------------------------- quick-resale exemption
// Only live tokens (under --fresh, the new ones): a retired token's exemption doesn't matter. Each
// token's own guardian sets it; calls for another guardian join the pending list.
if (zapRouter) {
  d.zapRouter = zapRouter;
  for (const [symbol, t] of Object.entries(d.inverse)) {
    const T = { address: t.token, abi: Token.abi };
    if (await pub.readContract({ ...T, functionName: "quickExempt", args: [zapRouter] })) continue;
    const g = getAddress(await pub.readContract({ ...T, functionName: "guardian" }));
    if (g === account.address) await send(`  ${symbol.padEnd(6)} setQuickExempt ${zapRouter}`, { ...T, functionName: "setQuickExempt", args: [zapRouter, true] });
    else call(t.token, `setQuickExempt(${zapRouter}, true)  ${symbol}, from its guardian ${g}`);
  }
} else {
  console.log(`\n${NO_ROUTER_WARNING}`);
}

// ---------------------------------------------------------------- adapter handover
// Each adapter is handed over on its own, the stock adapter first: a run that stopped halfway can't
// leave one with the deployer just because the other already moved.
const handOver = async (label, address, abi) => {
  if (!address) return;
  if ((await ownerOf(address)) === account.address && adapterOwner !== account.address)
    await send(`  ${label} transferOwnership -> ${adapterOwner}`, { address, abi, functionName: "transferOwnership", args: [adapterOwner] });
};
await handOver("HyperCorePriceAdapter", d.stockAdapter, CoreAdapter.abi);
await handOver("InversePriceAdapter", d.priceAdapter, InvAdapter.abi);
save();

console.log("\nadapters:");
const owners = [
  ["InversePriceAdapter", d.priceAdapter, true],
  ["fallback adapter", d.priceAdapterFallback, !!d.stockAdapter && d.priceAdapterFallback?.toLowerCase() === d.stockAdapter.toLowerCase()],
];
for (const [label, address, ours] of owners) {
  const o = await ownerOf(address);
  const warn = ours && o !== adapterOwner ? `  WARNING: not ADAPTER_OWNER ${adapterOwner}` : !ours ? "  (supplied, not handed over by this script)" : "";
  console.log(`  ${label.padEnd(20)} ${address} owner ${o ?? "unknown"}${warn}`);
  // ours, owned by someone else than ADAPTER_OWNER (and not the deployer, who just handed it over):
  // only its current owner can move it, so the run ends pending
  if (ours && o !== adapterOwner) call(address, `transferOwnership(${adapterOwner})  ${label}, from its owner ${o ?? "unknown"}`);
}

const done = `${Object.keys(d.inverse).length} i tokens, price adapter ${d.priceAdapter}; saved deployments/${OUT.pathname.split("/").pop()}`;
console.log("\nNext:");
if (!zapRouter) console.log("  - WARNING: exempt the zap router from the quick-resale charge: rerun with ZAP_ROUTER=0x…");
if (!factory) console.log("  - register the i tokens in the basket factory: rerun with FACTORY=0x… (or its owner calls setToken(token, 4, true))");
if (d.stockAdapter) console.log(`  - add each stock market to the stock adapter ${d.stockAdapter} with setMarket (stocks price (0, false) until then)`);
console.log("  - approve the runner's agent wallets (setAgent, from the guardian), then seed each token ($200)");
if (pending.length) {
  console.log(`\nPENDING: these calls are for the contracts' owners (target  call):`);
  for (const p of pending) console.log(p);
  console.log(`\npending: ${done}`);
  process.exit(2);
}
console.log(`\ndone: ${done}`);
