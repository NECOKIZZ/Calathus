// Deploys HypeMinter on HyperEVM: buy an iToken with HYPE in one transaction (HYPE → USDC in one
// WHYPE/USDC pool, then a mint at NAV). Lists every iToken in deployments/hyperevm[.testnet].json.
//
//   DEPLOYER_KEY=0x… POOL=0x… node scripts/deploy-hype-minter.mjs [hyperevm|hyperevmTestnet] [--rehearse]
//
// POOL: a Uniswap v3-style WHYPE/USDC pool on HyperEVM (HyperSwap v3, Project X and the like). Pick the
// deepest; the minter refuses a pool that isn't WHYPE against the iTokens' USDC. WHYPE defaults to
// HyperEVM's canonical 0x5555…5555; set WHYPE=0x… to override. OWNER=0x…, if set, gets the minter at
// the end. Re-running lists iTokens added since; POOL=0x… with an existing minter moves it to that pool.
import { readFileSync, writeFileSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";

const chainKey = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "hyperevm";
// HypeMinter mints HyperEVM iTokens through a HyperEVM pool: any other chain key is a mistake
if (!["hyperevm", "hyperevmTestnet"].includes(chainKey)) {
  console.error(`deploy-hype-minter: HyperEVM only (hyperevm or hyperevmTestnet), not "${chainKey}"`);
  process.exit(1);
}
const REHEARSE = process.argv.includes("--rehearse");
const file = `deployments/${chainKey === "hyperevmTestnet" ? "hyperevm.testnet" : "hyperevm"}${REHEARSE ? ".rehearsal" : ""}.json`;
const OUT = new URL(file, ROOT);
const d = JSON.parse(readFileSync(OUT, "utf8"));
const Minter = artifact("HypeMinter.sol", "HypeMinter");
const { send, deploy, account } = await connect(chainKey, { rehearse: REHEARSE, key: process.env.DEPLOYER_KEY });
const whype = getAddress(process.env.WHYPE ?? "0x5555555555555555555555555555555555555555");
const M = () => ({ address: d.hypeMinter, abi: Minter.abi });

if (!d.hypeMinter) {
  if (!process.env.POOL) throw new Error("POOL=0x… (a WHYPE/USDC v3 pool) is needed for a new minter");
  d.hypeMinter = await deploy("HypeMinter", Minter, [account.address, whype, d.usdc]);
}
if (process.env.POOL) {
  await send("setPool", { ...M(), functionName: "setPool", args: [getAddress(process.env.POOL)] });
  d.hypeMinterPool = getAddress(process.env.POOL);
}
for (const [symbol, t] of Object.entries(d.inverse ?? {})) {
  await send(`list ${symbol}`, { ...M(), functionName: "setListed", args: [t.token, true] });
}
if (process.env.OWNER) await send("transferOwnership", { ...M(), functionName: "transferOwnership", args: [getAddress(process.env.OWNER)] });
writeFileSync(OUT, JSON.stringify(d, null, 1) + "\n");
console.log(`done: HypeMinter ${d.hypeMinter}; saved ${file}`);
