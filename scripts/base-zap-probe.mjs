// Runs contracts/probe/BaseZapProbe.sol against Base MAINNET as one read-only eth_call (nothing is
// sent): the real factory, price adapter and ZapRouter, deployed inside the call, create a basket from
// USDC, buy more with USDC and sell it all, through the real Aerodrome USDC pools.
//
//   npm run build && node scripts/base-zap-probe.mjs [rpcUrl]
import { readFileSync } from "node:fs";
import { encodeFunctionData, decodeFunctionResult, keccak256, encodeAbiParameters, pad, toHex, getAddress } from "viem";

const RPC = process.argv[2] ?? "https://base-rpc.publicnode.com";
const art = JSON.parse(readFileSync(new URL("../artifacts/contracts/probe/BaseZapProbe.sol/BaseZapProbe.json", import.meta.url), "utf8"));
const base = JSON.parse(readFileSync(new URL("../markets/base.json", import.meta.url), "utf8"));
const pools = JSON.parse(readFileSync(new URL("../markets/base-pools.json", import.meta.url), "utf8"));
const HOST = "0x00000000000000000000000000000000ca1a7b05"; // a fresh address for the probe
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// three deep stocks, each through its deepest v3-style USDC pool
const pick = ["NVDAc", "GOOGLc", "AMZNc"];
const rows = pick
  .map((sym) => {
    const t = base.tokens.find((x) => x.symbol === sym);
    const r = pools.stocks.find((x) => x.symbol === sym).routes.find((c) => c.kind === "v3");
    return { sym, token: getAddress(t.token), feed: getAddress(t.feed), pool: getAddress(r.pool) };
  })
  .sort((a, b) => (BigInt(a.token) < BigInt(b.token) ? -1 : 1));

const createUsd = 100_000_000n; // $100
const buyUsd = 1_000_000_000n; //   $1,000
const data = encodeFunctionData({ abi: art.abi, functionName: "run", args: [rows.map((r) => r.token), rows.map((r) => r.feed), rows.map((r) => r.pool), createUsd, buyUsd] });
// USDC (FiatToken v2.2) keeps balances in the mapping at slot 9
const balSlot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [HOST, 9n]));
const res = await fetch(RPC, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_call",
    params: [{ to: HOST, data, gas: "0x5f5e100" }, "latest", { [HOST]: { code: art.deployedBytecode }, [USDC]: { stateDiff: { [balSlot]: pad(toHex(10_000_000_000n)) } } }],
  }),
}).then((r) => r.json());
if (res.error) {
  console.error("probe reverted:", JSON.stringify(res.error).slice(0, 600));
  process.exit(1);
}
const out = decodeFunctionResult({ abi: art.abi, functionName: "run", data: res.result });
const usd = (x) => (Number(x) / 1e6).toFixed(2);
const sh = (x) => (Number(x) / 1e18).toFixed(6);
console.log(`Base mainnet, read-only eth_call (nothing sent). Stocks: ${rows.map((r) => r.sym).join(", ")}`);
console.log(`probe USDC: $${usd(out[0])}`);
console.log(`zap create: $${usd(createUsd)} of USDC made basket 0x${out[1].toString(16).padStart(40, "0")}; creator got ${sh(out[2])} shares (NAV $${(Number(out[3]) / 1e18).toFixed(4)})`);
const worth = (Number(out[4]) / 1e18) * (Number(out[3]) / 1e18);
console.log(`zap in:  $${usd(buyUsd)} bought ${sh(out[4])} shares, worth $${worth.toFixed(2)} at NAV (all-in cost ${((1 - worth / (Number(buyUsd) / 1e6)) * 100).toFixed(2)}%)`);
console.log(`zap out: sold them for $${usd(out[5])}; round trip $${usd(buyUsd)} -> $${usd(out[5])}`);
console.log(`router USDC after: ${out[6]} (must be 0); reached the end: ${out[7] === 1n}`);
const ok = out[7] === 1n && out[2] > 0n && out[4] > 0n && out[5] > 0n && out[5] < buyUsd && out[6] === 0n;
console.log(ok ? "\nPASS" : "\nFAIL");
process.exit(ok ? 0 : 1);
