// Runs contracts/probe/HyperEvmProbe.sol against HyperEVM MAINNET as a single read-only eth_call
// (nothing is sent). The probe's code is placed, by state override, at the Elysium bridge's standard
// gateway on HyperEVM, which holds real bridged stock tokens; inside the call it deploys our real
// HyperEvmL1Reader, HyperCorePriceAdapter and BasketFactory, prices the tokens from live HyperCore
// data, and creates, mints and redeems a basket.
//
//   npm run build && node scripts/hyperevm-probe.mjs [rpcUrl]
import { readFileSync } from "node:fs";

const RPC = process.argv[2] ?? "https://rpc.hyperliquid.xyz/evm";
const HOST = "0xd97B30dE0bA0C2eAeE942afce77530e06c5F122c"; // Elysium standard gateway on HyperEVM
const art = JSON.parse(
  readFileSync(new URL("../artifacts/contracts/probe/HyperEvmProbe.sol/HyperEvmProbe.json", import.meta.url), "utf8"),
);
const RUN = "0xc0406226"; // run()

const res = await fetch(RPC, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_call",
    params: [{ to: HOST, data: RUN, gas: "0x1c9c380" }, "latest", { [HOST]: { code: art.deployedBytecode } }],
  }),
}).then((r) => r.json());
if (res.error) {
  console.error("probe reverted:", JSON.stringify(res.error));
  process.exit(1);
}
const hex = res.result.slice(2);
const word = (i) => BigInt("0x" + hex.slice(i * 64, i * 64 + 64));
const n = Number(word(1));
const out = Array.from({ length: n }, (_, i) => word(2 + i));
const names = { [0xa8ddb5cd96b5222afe198316e9a57caa642850d5n]: "wNVDAx", [0xe7e553cd128f0011777323a0b44a7b96ea1cb540n]: "wSPYx", [0x4c1ae29c159838fc1b224636e28e086eb69101f7n]: "wQQQx" };
const usd = (x) => (Number(x) / 1e18).toFixed(2);
const px6 = (x) => (Number(x) / 1e6).toFixed(4);
const tok = (x) => (Number(x) / 1e18).toFixed(6);
console.log("HyperEVM mainnet, read-only eth_call (nothing sent)\n");
["wNVDAx", "wSPYx", "wQQQx"].forEach((nm, i) => {
  const spread = ((Number(out[9 + i]) - Number(out[6 + i])) / ((Number(out[9 + i]) + Number(out[6 + i])) / 2)) * 100;
  console.log(`${nm}: HyperCore spot $${usd(out[i])}  usable=${out[3 + i]}  bid $${px6(out[6 + i])} / ask $${px6(out[9 + i])} (spread ${spread.toFixed(3)}%)  gateway holds ${tok(out[12 + i])}`);
});
console.log(`\nbasket 0x${out[32].toString(16).padStart(40, "0")} created; supply after $100 seed: ${usd(out[15])} shares`);
for (let i = 0; i < 3; i++) {
  const nm = names[out[16 + i]] ?? "?";
  console.log(`${nm}: mint 5 shares paid ${tok(out[19 + i])}, redeem gave ${tok(out[22 + i])}, vault balance ${tok(out[25 + i])} = held ${tok(out[28 + i])}`);
}
console.log(`\nsupply after: ${usd(out[31])}; reached the end: ${out[33] === 1n}`);
const ok = out[33] === 1n && [0, 1, 2].every((i) => out[3 + i] === 1n && out[25 + i] >= out[28 + i] && out[22 + i] <= out[19 + i]);
console.log(ok ? "\nPASS" : "\nFAIL");
process.exit(ok ? 0 : 1);
