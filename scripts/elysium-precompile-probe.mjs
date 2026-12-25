// Read-only probe of Elysium's EL1Read precompiles (live in alpha on testnet since 24 Dec 2026),
// so anyone can check that what ElysiumL1Reader assumes still holds before trusting prices from it.
//
//   ELYSIUM_RPC_URL=<testnet or mainnet RPC> node scripts/elysium-precompile-probe.mjs [--perp 0] [--spot 0] [--builder 10000]
//
// It reads, with eth_call only (no key, no transaction):
//   - the clock at 0xE15 (status: LIVE/LAGGING/DOWN/HALTED, the pin's HyperCore time and age);
//   - perpAssetInfo, markPx and oraclePx for a main-dex perp, scaled at 6 - szDecimals;
//   - spotPx and the best bid and ask for a spot pair, scaled at 8 - szDecimals of its base;
//   - a builder-dex (HIP-3) read index (default 10000 = test:ABC on testnet, measured answering
//     25 Dec 2026; 10001/10002 do not exist there and revert);
//   - with a deployment file (deployments/elysium.json), every market's price at the adapter.
// Exit code 1 if the clock is not LIVE or a main-dex read fails.
import { existsSync, readFileSync } from "node:fs";
import { createPublicClient, http, encodeAbiParameters, decodeAbiParameters, encodeFunctionData, parseAbi } from "viem";

const ROOT = new URL("../", import.meta.url);
const rpcUrl = process.env.ELYSIUM_RPC_URL;
if (!rpcUrl) {
  console.error("ELYSIUM_RPC_URL is not set (an Elysium testnet 99801 or mainnet 99901 RPC)");
  process.exit(1);
}
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const PERP = arg("perp", 0);
const SPOT = arg("spot", 0);
const BUILDER = arg("builder", 10000);
const pub = createPublicClient({ transport: http(rpcUrl) });
const at = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const call = async (addr, data) => {
  try {
    const r = await pub.call({ to: at(addr), data });
    return r.data ?? "0x";
  } catch (e) {
    return { error: (e.shortMessage ?? e.message ?? String(e)).split("\n")[0] };
  }
};
const u32 = (x) => encodeAbiParameters([{ type: "uint32" }], [x]);
let bad = false;

let chainId;
try {
  chainId = await pub.getChainId();
} catch (e) {
  console.error(`can't reach ${new URL(rpcUrl).host}: ${(e.shortMessage ?? e.message ?? String(e)).split("\n")[0]}`);
  process.exit(1);
}
console.log(`Elysium chain ${chainId} via ${new URL(rpcUrl).host}`);

// clock (0xE15)
const st = await call(0xe15, encodeFunctionData({ abi: parseAbi(["function status()"]), functionName: "status" }));
if (typeof st === "string" && st.length >= 2 + 64 * 8) {
  const [status, reason, , coreHeight, coreTimeMs, blocksSincePin, coreAgeMs, epoch] = decodeAbiParameters(
    ["uint8", "uint8", "uint64", "uint64", "uint64", "uint64", "uint64", "uint64"].map((type) => ({ type })),
    st,
  );
  const names = ["LIVE", "LAGGING", "DOWN", "HALTED"];
  console.log(`clock      ${names[status] ?? status} (reason ${reason}), core height ${coreHeight}, core time ${new Date(Number(coreTimeMs)).toISOString()}, age ${coreAgeMs} ms, ${blocksSincePin} blocks since pin, epoch ${epoch}`);
  if (status !== 0) bad = true;
} else {
  console.log(`clock      no answer ${JSON.stringify(st)}`);
  bad = true;
}

// main-dex perp
const info = await call(0x80a, u32(PERP));
let szPerp = null;
if (typeof info === "string" && info.length > 2) {
  const [[coin, , szDecimals]] = decodeAbiParameters(
    [{ type: "tuple", components: [{ type: "string" }, { type: "uint32" }, { type: "uint8" }, { type: "uint8" }, { type: "bool" }] }],
    info,
  );
  szPerp = szDecimals;
  console.log(`perp ${PERP}     ${coin}, szDecimals ${szDecimals}`);
} else {
  console.log(`perp ${PERP}     perpAssetInfo: no answer ${JSON.stringify(info)}`);
  bad = true;
}
for (const [name, addr] of [["markPx", 0x806], ["oraclePx", 0x807]]) {
  const r = await call(addr, u32(PERP));
  if (typeof r === "string" && r.length === 66) {
    const raw = BigInt(r);
    console.log(`  ${name.padEnd(9)} raw ${raw}${szPerp !== null ? ` = $${(Number(raw) / 10 ** (6 - szPerp)).toFixed(4)}` : ""}`);
  } else {
    console.log(`  ${name.padEnd(9)} no answer ${JSON.stringify(r)}`);
    bad = true;
  }
}

// spot pair
const si = await call(0x80b, u32(SPOT));
let szSpot = null;
if (typeof si === "string" && si.length > 2) {
  const [[name, tokens]] = decodeAbiParameters([{ type: "tuple", components: [{ type: "string" }, { type: "uint64[2]" }] }], si);
  const ti = await call(0x80c, u32(Number(tokens[0])));
  if (typeof ti === "string" && ti.length > 2) {
    const [[base, , , , , sz]] = decodeAbiParameters(
      [{ type: "tuple", components: [{ type: "string" }, { type: "uint64[]" }, { type: "uint64" }, { type: "address" }, { type: "address" }, { type: "uint8" }, { type: "uint8" }, { type: "int8" }] }],
      ti,
    );
    szSpot = sz;
    console.log(`spot ${SPOT}     ${name} (${base}/token ${tokens[1]}), base szDecimals ${sz}`);
  }
} else {
  console.log(`spot ${SPOT}     spotInfo: no answer ${JSON.stringify(si)}`);
}
const sp = await call(0x808, u32(SPOT));
const bbo = await call(0x80e, u32(10000 + SPOT));
const scale = szSpot !== null ? 10 ** (8 - szSpot) : null;
if (typeof sp === "string" && sp.length === 66) console.log(`  spotPx    raw ${BigInt(sp)}${scale ? ` = $${(Number(BigInt(sp)) / scale).toFixed(6)}` : ""}`);
else console.log(`  spotPx    no answer ${JSON.stringify(sp)}`);
if (typeof bbo === "string" && bbo.length === 130) {
  const [bid, ask] = decodeAbiParameters([{ type: "uint64" }, { type: "uint64" }], bbo);
  console.log(`  bbo       ${bid} / ${ask}${scale ? ` = $${(Number(bid) / scale).toFixed(6)} / $${(Number(ask) / scale).toFixed(6)}` : ""}${bid === 0n ? "  (no bid: the adapter refuses this book)" : ""}`);
} else console.log(`  bbo       no answer ${JSON.stringify(bbo)}`);

// freshness guard at 0xE15: requireLive(2000), the bound ElysiumL1Reader enforces
const rl = await call(0xe15, encodeFunctionData({ abi: parseAbi(["function requireLive(uint64)"]), functionName: "requireLive", args: [2000n] }));
console.log(`requireLive(2000): ${typeof rl === "string" && rl.length === 130 ? "passes" : `fails ${JSON.stringify(rl)}`}`);
if (!(typeof rl === "string" && rl.length === 130)) bad = true;

// builder dex (HIP-3): read index for info/prices, unified asset id 100000 + index for bbo
const bi = await call(0x80a, u32(BUILDER));
if (typeof bi === "string" && bi.length > 2) {
  const [[coin, , szDecimals]] = decodeAbiParameters(
    [{ type: "tuple", components: [{ type: "string" }, { type: "uint32" }, { type: "uint8" }, { type: "uint8" }, { type: "bool" }] }],
    bi,
  );
  console.log(`builder ${BUILDER} ${coin}, szDecimals ${szDecimals}`);
} else console.log(`builder ${BUILDER} perpAssetInfo: no answer ${JSON.stringify(bi)}`);
const bo = await call(0x807, u32(BUILDER));
console.log(`builder ${BUILDER} oraclePx: ${typeof bo === "string" && bo.length === 66 ? `answers, raw ${BigInt(bo)}` : `no answer ${JSON.stringify(bo)}`}`);
const bm = await call(0x806, u32(BUILDER));
console.log(`builder ${BUILDER} markPx: ${typeof bm === "string" && bm.length === 66 ? `answers, raw ${BigInt(bm)}` : `no answer ${JSON.stringify(bm)} (nonexistent indices revert: the reader fails closed)`}`);

// a deployment's markets at the adapter
const file = new URL(chainId === 99801 ? "deployments/elysium.testnet.json" : "deployments/elysium.json", ROOT);
if (existsSync(file)) {
  const d = JSON.parse(readFileSync(file, "utf8"));
  const abi = parseAbi(["function priceOf(address) view returns (uint256, bool)", "function reader() view returns (address)"]);
  const reader = await pub.readContract({ address: d.adapter, abi, functionName: "reader" });
  console.log(`\nadapter ${d.adapter} reads from ${reader}${d.el1Reader && reader.toLowerCase() === d.el1Reader.toLowerCase() ? " (ElysiumL1Reader)" : " (pushed reader)"}`);
  for (const [sym, m] of Object.entries(d.markets ?? {})) {
    const [px, ok] = await pub.readContract({ address: d.adapter, abi, functionName: "priceOf", args: [m.token] });
    console.log(`  ${sym.padEnd(7)} $${(Number(px) / 1e18).toFixed(4)} ${ok ? "usable" : "NOT usable"}`);
  }
}
console.log(bad ? "\nNOT READY: the clock or a main-dex read failed" : "\nOK: clock live, main-dex reads answer");
process.exit(bad ? 1 : 0);
