// Runs contracts/probe/BaseProbe.sol against Base MAINNET as a single read-only eth_call (nothing is
// sent). The probe's code is placed, by state override, at Uniswap v4's PoolManager, which holds real
// B20 stock tokens; inside the call it deploys our real contracts and makes, mints and redeems a basket.
//
//   npm run build && node scripts/base-probe.mjs [rpcUrl]
import { readFileSync } from "node:fs";

const RPC = process.argv[2] ?? "https://base-rpc.publicnode.com";
const HOST = "0x498581fF718922c3f8e6A244956aF099B2652b2b"; // Uniswap v4 PoolManager on Base
const art = JSON.parse(
  readFileSync(new URL("../artifacts/contracts/probe/BaseProbe.sol/BaseProbe.json", import.meta.url), "utf8"),
);
const code = art.deployedBytecode;
const RUN = "0xc0406226"; // run()

const res = await fetch(RPC, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_call",
    params: [{ to: HOST, data: RUN, gas: "0x2faf080" }, "latest", { [HOST]: { code } }],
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
const names = ["GOOGLc", "NVDAc", "METAc", "AAPLc"];
const usd = (x) => (Number(x) / 1e18).toFixed(2);
const tok = (x) => (Number(x) / 1e8).toFixed(8);
console.log("Base mainnet, read-only eth_call (nothing sent)\n");
for (let i = 0; i < 4; i++) {
  console.log(`${names[i]}: Chainlink $${usd(out[i])} usable=${out[4 + i]}  seed ${tok(out[8 + i])}  in vault ${tok(out[13 + i])}`);
}
console.log(`\nbasket 0x${out[38].toString(16).padStart(40, "0")} created; supply after $100 seed: ${usd(out[12])} shares`);
for (let i = 0; i < 4; i++) {
  console.log(
    `${names[i]}: mint 2 shares paid ${tok(out[17 + i])}, redeem gave ${tok(out[21 + i])}, set aside ${out[25 + i]}, vault balance ${tok(out[29 + i])} = held ${tok(out[33 + i])}`,
  );
}
console.log(`\nsupply after: ${usd(out[37])}; reached the end: ${out[39] === 1n}`);
const ok =
  out[39] === 1n &&
  [0, 1, 2, 3].every((i) => out[25 + i] === 0n && out[29 + i] >= out[33 + i] && out[21 + i] <= out[17 + i]);
console.log(ok ? "\nPASS" : "\nFAIL");
process.exit(ok ? 0 : 1);
