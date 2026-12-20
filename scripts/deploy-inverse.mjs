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
// With ZAP_ROUTER=0x… set, the script also exempts the zap router from the quick-resale charge
// on every i token (guardian only).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const MAINNET = process.argv.includes("--mainnet");
const REHEARSE = process.argv.includes("--rehearse");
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
if (!d) d = { chain: c.name, chainId: id, deployedAt: new Date().toISOString(), deployBlock: Number((await pub.getBlock()).number), deployer: account.address, guardian, treasury, usdc, inverse: {} };
mkdirSync(new URL("deployments/", ROOT), { recursive: true });
const save = () => writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");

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

// Quick-resale charge: the zap router (ZAP_ROUTER=0x…) is exempt on every i token, so basket exits
// neither pay it nor pass fresh shares on. Only the guardian can set it; when the guardian is not
// the deployer, the script prints the calls for the guardian instead.
if (process.env.ZAP_ROUTER) {
  const router = getAddress(process.env.ZAP_ROUTER);
  console.log(`\nquick-resale exemption for the zap router ${router}`);
  for (const [symbol, t] of Object.entries(d.inverse)) {
    const T = { address: t.token, abi: Token.abi };
    if (await pub.readContract({ ...T, functionName: "quickExempt", args: [router] })) continue;
    if (guardian === account.address) await send(`  ${symbol.padEnd(6)} setQuickExempt`, { ...T, functionName: "setQuickExempt", args: [router, true] });
    else console.log(`  guardian: ${t.token}.setQuickExempt(${router}, true)  ${symbol}`);
  }
}
console.log(`\ndone: ${Object.keys(d.inverse).length} i tokens; saved deployments/${OUT.pathname.split("/").pop()}`);
console.log("Next: approve the runner's agent wallets (setAgent, from the guardian), then seed each token ($200).");
