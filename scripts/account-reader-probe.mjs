// Read-only live check of the HyperCoreAccountReader scaling against HyperEVM mainnet
// (or testnet with --testnet). Calls the L1Read precompiles directly with eth_call (raw
// ABI-encoded args as calldata, no selector; nothing is sent), decodes and scales exactly
// as contracts/hypercore/HyperCoreAccountReader.sol does, then cross-checks against the
// Hyperliquid info API (clearinghouseState dex "xyz", spotClearinghouseState).
//
//   node scripts/account-reader-probe.mjs [userAddress] [--testnet]
//
// Default user is the short xyz:NVDA account from the 19 Dec 2026 probe. Market config is
// the xyz:NVDA example from config/README.md. Price-dependent fields drift between the
// sequential reads, so tolerances are loose there and exact on static fields (szi, spot).
const args = process.argv.slice(2);
const testnet = args.includes("--testnet");
const user = (args.find((a) => a.startsWith("0x")) ?? "0x6b1c900000426111879c918ecbce6cfb42542b2b").toLowerCase();
if (!/^0x[0-9a-f]{40}$/.test(user)) {
  console.error(`bad address: ${user}`);
  process.exit(2);
}
const RPC = testnet ? "https://rpc.hyperliquid-testnet.xyz/evm" : "https://rpc.hyperliquid.xyz/evm";
const API = testnet ? "https://api.hyperliquid-testnet.xyz/info" : "https://api.hyperliquid.xyz/info";

// xyz:NVDA example market (config/README.md). Read index, not asset id: reads revert on 110002.
const READ_INDEX = 10002n, DEX_INDEX = 1n, PERP_SZ_DEC = 3, SPOT_PAIR = 702n, SPOT_SZ_DEC = 2, SPOT_BASE = "NVDAX";

const pad = (v) => v.toString(16).padStart(64, "0");
const encAddr = (a) => a.slice(2).padStart(64, "0");

async function ethCall(to, data) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
  }).then((r) => r.json());
  if (res.error) throw new Error(`eth_call ${to} failed: ${JSON.stringify(res.error)}`);
  return res.result.slice(2);
}
async function info(body) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`info ${body.type} HTTP ${res.status}`);
  return res.json();
}
const word = (hex, i) => BigInt("0x" + hex.slice(i * 64, i * 64 + 64));
const sword = (hex, i) => {
  const v = word(hex, i);
  return v >= 1n << 255n ? v - (1n << 256n) : v;
};
// Decimal string -> BigInt scaled by 10^dec, exact.
function scaled(str, dec) {
  const neg = str.startsWith("-");
  const [whole, frac = ""] = (neg ? str.slice(1) : str).split(".");
  const v = BigInt(whole) * 10n ** BigInt(dec) + BigInt((frac + "0".repeat(dec)).slice(0, dec) || "0");
  return neg ? -v : v;
}
const usd6 = (v) => `$${(Number(v) / 1e6).toFixed(6)}`;
const px18 = (v) => `$${(Number(v) / 1e18).toFixed(4)}`;

let failures = 0;
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${detail}`);
  if (!ok) failures++;
}
const within = (a, b, tol) => (a > b ? a - b : b - a) <= tol;

console.log(`HyperCore account reader probe (${testnet ? "testnet" : "mainnet"}, read-only)`);
console.log(`user ${user}, market xyz:NVDA readIndex ${READ_INDEX} dex ${DEX_INDEX}\n`);

// --- precompile reads, scaled as HyperCoreAccountReader does ---
const spotHex = await ethCall("0x0000000000000000000000000000000000000801", "0x" + encAddr(user) + pad(0n));
const spotTotal = word(spotHex, 0);
const spotUsdcUsd = spotTotal / 100n;

const marginHex = await ethCall(
  "0x000000000000000000000000000000000000080f",
  "0x" + pad(DEX_INDEX) + encAddr(user),
);
const perpAccountValueUsd = sword(marginHex, 0);

const posHex = await ethCall(
  "0x0000000000000000000000000000000000000813",
  "0x" + encAddr(user) + pad(READ_INDEX),
);
const szi = sword(posHex, 0);

const markRaw = word(await ethCall("0x0000000000000000000000000000000000000806", "0x" + pad(READ_INDEX)), 0);
const markPx = markRaw * 10n ** BigInt(12 + PERP_SZ_DEC);
const signedNotionalUsd = szi * markRaw;

const spotRaw = word(await ethCall("0x0000000000000000000000000000000000000808", "0x" + pad(SPOT_PAIR)), 0);
const spotPx = spotRaw * 10n ** BigInt(10 + SPOT_SZ_DEC);

const l1Block = word(await ethCall("0x0000000000000000000000000000000000000809", "0x"), 0);
const exists = word(await ethCall("0x0000000000000000000000000000000000000810", "0x" + encAddr(user)), 0) === 1n;

const infoHex = await ethCall("0x000000000000000000000000000000000000080a", "0x" + pad(READ_INDEX));
// One dynamic struct: word0 = offset to struct, word1 = coin offset within struct,
// word2 marginTableId, word3 szDecimals, word4 maxLeverage, word5 onlyIsolated.
const structStart = Number(word(infoHex, 0));
const strAt = (structStart + Number(word(infoHex, 1))) * 2;
const strLen = Number(BigInt("0x" + infoHex.slice(strAt, strAt + 64)));
const coin = Buffer.from(infoHex.slice(strAt + 64, strAt + 64 + strLen * 2), "hex").toString();
const szDecimals = Number(word(infoHex, 3));

console.log("precompiles (scaled as the reader scales them):");
console.log(`  perpAssetInfo(${READ_INDEX}) coin=${coin} szDecimals=${szDecimals}`);
console.log(`  markPx ${px18(markPx)} (raw ${markRaw}), spotPx NVDAX ${px18(spotPx)} (raw ${spotRaw})`);
console.log(`  szi ${szi} (szDecimals ${PERP_SZ_DEC}), signedNotional ${usd6(signedNotionalUsd)}`);
console.log(`  perpAccountValue ${usd6(perpAccountValueUsd)}, spotUsdc ${usd6(spotUsdcUsd)} (total ${spotTotal})`);
console.log(`  l1Block ${l1Block}, coreUserExists ${exists}\n`);

check("verifyMarket coin/szDecimals", coin === "xyz:NVDA" && szDecimals === PERP_SZ_DEC, `${coin} sz${szDecimals}`);

// Spot pair metadata, as verifyMarket checks it: spotInfo(702) tokens [base, quote],
// quote must be USDC (token 0), tokenInfo(base) must name NVDAX with szDecimals 2.
// Both return one dynamic struct with a leading offset word, like perpAssetInfo.
const strField = (hex) => {
  const at = (Number(word(hex, 0)) + Number(word(hex, 1))) * 2;
  const len = Number(BigInt("0x" + hex.slice(at, at + 64)));
  return Buffer.from(hex.slice(at + 64, at + 64 + len * 2), "hex").toString();
};
const spotInfoHex = await ethCall("0x000000000000000000000000000000000000080b", "0x" + pad(SPOT_PAIR));
const spotName = strField(spotInfoHex);
const [baseToken, quoteToken] = [word(spotInfoHex, 2), word(spotInfoHex, 3)];
const baseInfoHex = await ethCall("0x000000000000000000000000000000000000080c", "0x" + pad(baseToken));
const baseName = strField(baseInfoHex);
const baseSzDecimals = Number(word(baseInfoHex, 6));
console.log(`  spotInfo(${SPOT_PAIR}) name=${spotName} tokens=[${baseToken}, ${quoteToken}], tokenInfo(${baseToken}) name=${baseName} szDecimals=${baseSzDecimals}`);
check("verifyMarket spot pair quote is USDC", quoteToken === 0n, `quote token ${quoteToken}`);
check("verifyMarket spot base name/szDecimals", baseName === SPOT_BASE && baseSzDecimals === SPOT_SZ_DEC, `${baseName} sz${baseSzDecimals}`);
check("coreUserExists", exists, String(exists));

// --- cross-check vs info API ---
const ch = await info({ type: "clearinghouseState", user, dex: "xyz" });
const pos = (ch.assetPositions ?? []).map((p) => p.position).find((p) => p.coin === "xyz:NVDA");
const apiAccountValue = scaled(ch.marginSummary.accountValue, 6);
console.log(`\ninfo API: xyz accountValue ${ch.marginSummary.accountValue}, NVDA szi ${pos?.szi ?? "(no position)"}`);

if (pos) {
  const apiSzi = scaled(pos.szi, PERP_SZ_DEC);
  check("szi exact vs API", szi === apiSzi, `precompile ${szi} vs api ${apiSzi}`);
  const apiNotional = scaled(pos.positionValue, 6) * (apiSzi < 0n ? -1n : 1n);
  // positionValue is unsigned in the API; tolerance 0.5% for tick drift between reads.
  const tol = (apiNotional < 0n ? -apiNotional : apiNotional) / 200n + 10_000n;
  check("signedNotional within 0.5% of API positionValue", within(signedNotionalUsd, apiNotional, tol),
    `${usd6(signedNotionalUsd)} vs ${usd6(apiNotional)}`);
} else {
  check("szi zero (no API position)", szi === 0n, `precompile ${szi}`);
}
// accountValue moves with every position's mark; 1% or $10, whichever is larger.
const avTol = (apiAccountValue < 0n ? -apiAccountValue : apiAccountValue) / 100n + 10_000_000n;
check("perpAccountValue within 1%/$10 of API", within(perpAccountValueUsd, apiAccountValue, avTol),
  `${usd6(perpAccountValueUsd)} vs ${usd6(apiAccountValue)}`);

const spot = await info({ type: "spotClearinghouseState", user });
const usdc = (spot.balances ?? []).find((b) => b.coin === "USDC");
const apiSpotTotal = usdc ? scaled(usdc.total, 8) : 0n;
check("spot USDC total exact vs API", spotTotal === apiSpotTotal, `precompile ${spotTotal} vs api ${apiSpotTotal}`);

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
