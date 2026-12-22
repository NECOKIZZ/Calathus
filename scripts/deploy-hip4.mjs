// Deploys HIP-4 outcome markets on HyperEVM (docs/HIP4.md): one HyperEvmOutcomeReader, one
// OutcomeFactory (which deploys the OutcomeVault implementation), an OutcomePriceAdapter, and one
// vault clone per side in config/hip4-markets.json or given on the command line.
//
//   Testnet:   DEPLOYER_KEY=0x… [TREASURY=0x…] node scripts/deploy-hip4.mjs
//   One side:  DEPLOYER_KEY=0x… node scripts/deploy-hip4.mjs --list <outcome> <side> <settleTime> <capUsd> "<name>" <SYMBOL> ["about"]
//   A market:  DEPLOYER_KEY=0x… node scripts/deploy-hip4.mjs --market <outcome> <capUsd> ["about"]
//              lists both sides, named from Hyperliquid's outcomeMeta by web/src/outcomeNames.ts
//              (yNVDA135-25DEC and nNVDA135-25DEC), settleTime from the market's own description.
//              Stock markets only (xyz:NVDA, not BTC, an index, a commodity or sports): --any overrides
//   Mainnet:   add --mainnet (only after the legal check in the spec's build order)
//   Rehearsal: --rehearse against a local fork (`npx hardhat node --fork <rpc>`): no HyperCore
//              precompiles there, so listing is skipped and only the contracts deploy.
//
// Factory deploy needs big blocks (~5.2M gas): switch the deployer with evmUserModify before, and back after.
// The factory's owner (the deployer, or OWNER=0x… at the end) lists sides and can pause buys on a
// side; it can never stop sales, settlement or the settled payout. Re-running reuses the factory in
// deployments/hip4[.testnet].json and lists only sides that aren't listed yet.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { getAddress } from "viem";
import { ROOT, artifact, connect } from "./lib/deployer.mjs";
import { outcomeKind, outcomeNames } from "../web/src/outcomeNames.ts";

const argv = process.argv.slice(2);
const MAINNET = argv.includes("--mainnet");
const REHEARSE = argv.includes("--rehearse");
if (!REHEARSE && !process.env.DEPLOYER_KEY) {
  console.error("DEPLOYER_KEY is not set (or pass --rehearse for a local fork)");
  process.exit(1);
}
const net = MAINNET ? "mainnet" : "testnet";
const OUT = new URL(`deployments/hip4${MAINNET ? "" : ".testnet"}${REHEARSE ? ".rehearsal" : ""}.json`, ROOT);
const addrs = JSON.parse(readFileSync(new URL("config/hypercore-addresses.json", ROOT), "utf8"));
let sides = JSON.parse(readFileSync(new URL("config/hip4-markets.json", ROOT), "utf8"))[net] ?? [];
const li = argv.indexOf("--list");
if (li >= 0) {
  const [outcome, side, settleTime, capUsd, name, symbol, about] = argv.slice(li + 1);
  sides = [{ outcome: Number(outcome), side: Number(side), settleTime: Number(settleTime), capUsd: Number(capUsd), name, symbol, about }];
}
const mi = argv.indexOf("--market");
if (mi >= 0) {
  const [outcome, capUsd, about] = argv.slice(mi + 1);
  const info = MAINNET ? "https://api.hyperliquid.xyz/info" : "https://api.hyperliquid-testnet.xyz/info";
  const meta = await (await fetch(info, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "outcomeMeta" }) })).json();
  const spec = meta.outcomes.find((o) => o.outcome === Number(outcome));
  if (!spec) throw new Error(`outcome ${outcome} isn't in outcomeMeta`);
  // the app shows stock markets only; --any lists another kind anyway (it stays hidden in the app)
  const kind = outcomeKind(spec);
  if (kind !== "stock" && !argv.includes("--any")) throw new Error(`outcome ${outcome} is a ${kind} market; Calathus lists stock markets only (--any to list it anyway)`);
  const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")).vaults.map((v) => v.symbol) : [];
  sides = spec.sideSpecs.map((_, side) => {
    const n = outcomeNames(spec, side, prev);
    if (!n.settleTime) throw new Error(`outcome ${outcome} has no settlement time in its description`);
    return { outcome: Number(outcome), side, settleTime: n.settleTime, capUsd: Number(capUsd), name: n.name, symbol: n.symbol, about, asset: n.asset, question: n.question, sideName: n.side, kind };
  });
  console.log(sides.map((x) => `  ${x.symbol}: ${x.name}`).join("\n"));
}

const Reader = artifact("hip4/HyperEvmOutcomeReader.sol", "HyperEvmOutcomeReader");
const Factory = artifact("hip4/OutcomeFactory.sol", "OutcomeFactory");
const Adapter = artifact("hip4/OutcomePriceAdapter.sol", "OutcomePriceAdapter");

const { id, account, deploy, send, pub } = await connect(MAINNET ? "hyperevm" : "hyperevmTestnet", { rehearse: REHEARSE, key: process.env.DEPLOYER_KEY });
const a = MAINNET ? addrs.mainnet : addrs.testnet;
const dep = existsSync(OUT)
  ? JSON.parse(readFileSync(OUT, "utf8"))
  : { chainId: id, usdc: a.usdc, coreDepositWallet: a.coreDepositWallet, vaults: [] };
const treasury = process.env.TREASURY ?? account.address;
console.log(`HIP-4 on ${MAINNET ? "HyperEVM" : "HyperEVM testnet"} (${id}), deployer ${account.address}`);

if (!dep.factory) {
  dep.reader = await deploy("HyperEvmOutcomeReader", Reader, []);
  dep.factory = await deploy("OutcomeFactory", Factory, [account.address, a.usdc, addrs.coreWriter, a.coreDepositWallet, dep.reader, treasury]);
  dep.implementation = await pub.readContract({ address: dep.factory, abi: Factory.abi, functionName: "implementation" });
  dep.adapter = await deploy("OutcomePriceAdapter", Adapter, [account.address, process.env.FALLBACK_ADAPTER ?? "0x0000000000000000000000000000000000000000"]);
  dep.deployedAt = new Date().toISOString();
  dep.deployBlock = Number(await pub.getBlockNumber());
}

for (const s of REHEARSE ? [] : sides) {
  if (dep.vaults.some((v) => v.outcome === s.outcome && v.side === s.side)) {
    console.log(`  #${s.outcome * 10 + s.side} already listed`);
    continue;
  }
  const rc = await send(`list #${s.outcome * 10 + s.side} ${s.symbol}`, {
    address: dep.factory,
    abi: Factory.abi,
    functionName: "list",
    args: [s.outcome, s.side, BigInt(s.settleTime), BigInt(Math.round(s.capUsd * 1e6)), s.name, s.symbol],
  });
  const vault = await pub.readContract({ address: dep.factory, abi: Factory.abi, functionName: "vaultOf", args: [s.outcome * 10 + s.side] });
  await send(`price ${s.symbol} at the bid`, { address: dep.adapter, abi: Adapter.abi, functionName: "setOutcome", args: [vault, true] });
  dep.vaults.push({ address: getAddress(vault), outcome: s.outcome, side: s.side, settleTime: s.settleTime, name: s.name, symbol: s.symbol, about: s.about ?? "", ...(s.asset ? { asset: s.asset, question: s.question, sideName: s.sideName, kind: s.kind } : {}), listBlock: Number(rc.blockNumber) });
}

if (process.env.OWNER && !REHEARSE) {
  await send("factory -> OWNER", { address: dep.factory, abi: Factory.abi, functionName: "transferOwnership", args: [process.env.OWNER] });
  await send("adapter -> OWNER", { address: dep.adapter, abi: Adapter.abi, functionName: "transferOwnership", args: [process.env.OWNER] });
}
writeFileSync(OUT, JSON.stringify(dep, null, 1) + "\n");
console.log(`wrote ${OUT.pathname.split("/").slice(-2).join("/")}`);
