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
// on chain and the reader constructor cross-checks asset id/dex arithmetic, but no precompile
// names the spot pair: spotPairIndex in the config is trusted as written, check it by eye.
// Then approve the runner's agent wallets with
// setAgent from the guardian, then seed the token.
//
// Price feed: the script also deploys an InversePriceAdapter (an i token's price is its own NAV per
// share) and registers every i token in it. Stocks and anything else go to a fallback adapter:
// FALLBACK_ADAPTER=0x… if set, otherwise a new HyperCorePriceAdapter on a HyperEvmL1Reader (with no
// stock markets yet; add them with setMarket). A basket factory or zap router on HyperEVM must use the
// InversePriceAdapter's address. The adapters go to ADAPTER_OWNER (default: the guardian) at the end.
//
// --fresh redeploys every i token in the config even if it is already deployed (needed whenever the
// InverseToken contract changes; tokens are not upgradeable). The old addresses move to `retired`
// and are switched off in the price adapter, so nothing prices against them.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const REHEARSE = process.argv.includes("--rehearse");
const FRESH = process.argv.includes("--fresh");
if (!REHEARSE && !process.env.DEPLOYER_KEY) {
  console.error("DEPLOYER_KEY is not set (or pass --rehearse for a local fork)");
  process.exit(1);
}
const net = MAINNET ? "mainnet" : "testnet";
const OUT = new URL(`deployments/hyperevm${MAINNET ? "" : ".testnet"}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT);
const addrs = JSON.parse(readFileSync(new URL("config/hypercore-addresses.json", ROOT), "utf8"));
const markets = JSON.parse(readFileSync(new URL("config/inverse-markets.json", ROOT), "utf8"))[net] ?? [];
if (markets.length === 0) {
  console.error(`config/inverse-markets.json has no ${net} markets yet`);
  process.exit(1);
}
const Reader = artifact("hypercore/HyperCoreAccountReader.sol", "HyperCoreAccountReader");
const Token = artifact("InverseToken.sol", "InverseToken");
const InvAdapter = artifact("InversePriceAdapter.sol", "InversePriceAdapter");
const CoreAdapter = artifact("HyperCorePriceAdapter.sol", "HyperCorePriceAdapter");
const L1Reader = artifact("hypercore/HyperEvmL1Reader.sol", "HyperEvmL1Reader");

const { c, id, pub, account, deploy, send } = await connect(MAINNET ? "hyperevm" : "hyperevmTestnet", { rehearse: REHEARSE, key: process.env.DEPLOYER_KEY });
const guardian = getAddress(process.env.GUARDIAN ?? account.address);
const treasury = getAddress(process.env.TREASURY ?? account.address);
const usdc = getAddress(addrs[net].usdc);
const coreWriter = getAddress(addrs.coreWriter);
const coreDepositWallet = getAddress(addrs[net].coreDepositWallet);

console.log(`${REHEARSE ? "REHEARSAL on a local fork of" : MAINNET ? "MAINNET:" : "TESTNET:"} ${c.name} (chain ${id}), deployer ${account.address}`);
console.log(`guardian ${guardian}, treasury ${treasury}`);
console.log(`balance ${Number(await pub.getBalance({ address: account.address })) / 1e18} ${c.gas}\n`);

let d = !REHEARSE && existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : null;
if (d && d.chainId !== id) d = null;
if (!d) d = { chain: c.name, chainId: id, deployedAt: new Date().toISOString(), deployer: account.address, guardian, treasury, usdc, inverse: {} };
mkdirSync(new URL("deployments/", ROOT), { recursive: true });
const save = () => writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");

if (FRESH) {
  d.retired ??= [];
  for (const [symbol, t] of Object.entries(d.inverse)) d.retired.push({ symbol, ...t, retiredAt: new Date().toISOString() });
  d.inverse = {};
  if (d.retired.length) console.log(`--fresh: ${d.retired.length} earlier i token(s) moved to retired`);
}

for (const m of markets) {
  if (d.inverse[m.symbol]) {
    console.log(`${m.symbol.padEnd(6)} already deployed at ${d.inverse[m.symbol].token}: skipped`);
    continue;
  }
  console.log(`${m.symbol} (${m.coin})`);
  const reader = await deploy("  HyperCoreAccountReader", Reader, [m.perpReadIndex, m.perpAssetId, m.perpDexIndex, m.perpSzDecimals, m.spotPairIndex, m.spotSzDecimals, m.coin]);
  if (REHEARSE) {
    console.log("  verifyMarket skipped: a local fork has no HyperCore read precompiles");
  } else {
    // Checks the coin name and size decimals against perpAssetInfo, so a wrong read index or asset id
    // never gets a token deployed on top of it.
    const okMarket = await pub.readContract({ address: reader, abi: Reader.abi, functionName: "verifyMarket" });
    if (!okMarket) throw new Error(`${m.symbol}: verifyMarket returned false; check the config`);
    console.log("  verifyMarket ok");
  }
  const token = await deploy("  InverseToken          ", Token, [m.name, m.symbol, usdc, treasury, reader, coreWriter, coreDepositWallet, m.perpAssetId, m.perpDexIndex, guardian]);
  d.inverse[m.symbol] = { token, stock: m.stock, reader, coin: m.coin, perpAssetId: m.perpAssetId, perpDexIndex: m.perpDexIndex };
  save();
}
save();

// ---------------------------------------------------------------- price feed
const adapterOwner = getAddress(process.env.ADAPTER_OWNER ?? guardian);
if (!d.priceAdapter) {
  console.log("\nprice feed");
  let fallback = process.env.FALLBACK_ADAPTER ? getAddress(process.env.FALLBACK_ADAPTER) : null;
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
const adapterOwnedByMe = getAddress(await pub.readContract({ ...A, functionName: "owner" })) === account.address;
const toSet = [];
for (const [symbol, t] of Object.entries(d.inverse)) {
  if (!(await pub.readContract({ ...A, functionName: "isInverse", args: [t.token] }))) toSet.push([symbol, t.token, true]);
}
for (const t of d.retired ?? []) {
  if (await pub.readContract({ ...A, functionName: "isInverse", args: [t.token] })) toSet.push([`${t.symbol} (retired)`, t.token, false]);
}
if (toSet.length && !adapterOwnedByMe) {
  console.log(`\nthe price adapter belongs to its owner now; ask them to call setInverse for:`);
  for (const [symbol, token, on] of toSet) console.log(`  setInverse(${token}, ${on})  ${symbol}`);
} else {
  for (const [symbol, token, on] of toSet) await send(`  setInverse ${symbol.padEnd(16)} ${on}`, { ...A, functionName: "setInverse", args: [token, on] });
}
if (adapterOwnedByMe && adapterOwner !== account.address) {
  await send(`  InversePriceAdapter transferOwnership -> ${adapterOwner}`, { ...A, functionName: "transferOwnership", args: [adapterOwner] });
  if (d.stockAdapter) {
    const S = { address: d.stockAdapter, abi: CoreAdapter.abi };
    if (getAddress(await pub.readContract({ ...S, functionName: "owner" })) === account.address)
      await send(`  HyperCorePriceAdapter transferOwnership -> ${adapterOwner}`, { ...S, functionName: "transferOwnership", args: [adapterOwner] });
  }
}
save();
console.log(`\ndone: ${Object.keys(d.inverse).length} i tokens, price adapter ${d.priceAdapter}; saved deployments/${OUT.pathname.split("/").pop()}`);
console.log("Next: approve the runner's agent wallets (setAgent, from the guardian), then seed each token ($200).");
