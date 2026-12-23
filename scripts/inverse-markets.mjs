// Builds config/inverse-markets.json entries from the Hyperliquid info API, so the market ids are
// read, not typed by hand. Read-only: it only calls the public info endpoint.
//
//   node scripts/inverse-markets.mjs [--testnet] [--write] NVDA[:NVDAX] [TSLA[:TSLAX] …] [AAPL:-]
//
// Each argument is a stock and, after a colon, the spot token that prices it (default: the stock
// with an X, as on mainnet; "-" for none). The perp is the xyz builder dex's `xyz:<STOCK>` (DEX=… for another).
// Without --write it prints the entries and how they compare with the config; with --write it puts
// them in the network's list (replacing entries with the same symbol). deploy-inverse.mjs still
// checks every value on chain with verifyMarket() before it deploys a token.
//
// Ids, as config/README.md explains: on a builder dex, read index = dexIndex * 10000 + position in
// that dex's meta, and asset id = 100000 + read index. The spot pair is the one whose tokens are
// [spot token, USDC (token 0)].
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const TESTNET = args.includes("--testnet");
const WRITE = args.includes("--write");
const stocks = args.filter((a) => !a.startsWith("--"));
const DEX = process.env.DEX ?? "xyz";
const API = TESTNET ? "https://api.hyperliquid-testnet.xyz/info" : "https://api.hyperliquid.xyz/info";
const net = TESTNET ? "testnet" : "mainnet";
const CONFIG = new URL("../config/inverse-markets.json", import.meta.url);
const NAMES = { NVDA: "NVIDIA", TSLA: "Tesla", AAPL: "Apple", MSFT: "Microsoft", GOOGL: "Alphabet", AMZN: "Amazon", META: "Meta" };

async function info(body) {
  const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${API} ${body.type}: HTTP ${r.status}`);
  return r.json();
}

/** HyperCoreAccountReader.SPOT_UNCONFIGURED (type(uint32).max): no spot pair. */
export const SPOT_UNCONFIGURED = 4294967295;

/** Pure: turn the three info answers into config entries. Exported for the test. */
export function buildEntries({ perpDexs, meta, spotMeta, dex, wanted }) {
  const dexIndex = perpDexs.findIndex((d) => d && d.name === dex);
  if (dexIndex < 1) throw new Error(`no builder dex named ${dex} on this network`);
  const tokens = new Map(spotMeta.tokens.map((t) => [t.name, t]));
  const usdc = spotMeta.tokens.find((t) => t.name === "USDC");
  if (!usdc || usdc.index !== 0) throw new Error("USDC is not spot token 0 on this network");
  return wanted.map(({ stock, spot }) => {
    const coin = `${dex}:${stock}`;
    const pos = meta.universe.findIndex((u) => u.name === coin);
    if (pos < 0) throw new Error(`${coin} is not listed on the ${dex} dex here`);
    const perp = meta.universe[pos];
    if (perp.isDelisted) throw new Error(`${coin} is delisted`);
    const readIndex = dexIndex * 10000 + pos;
    // "-" = no spot pair: the reader is built with SPOT_UNCONFIGURED and the token's spot
    // tracking check is skipped (testnet, where most stocks have a perp but no spot token)
    if (spot === "-") {
      return {
        symbol: `i${stock}`, name: `Inverse ${NAMES[stock] ?? stock}`, stock, coin,
        perpReadIndex: readIndex, perpAssetId: 100000 + readIndex, perpDexIndex: dexIndex, perpSzDecimals: perp.szDecimals,
        spotPairIndex: SPOT_UNCONFIGURED, spotSzDecimals: 0, spotBaseToken: "",
      };
    }
    const base = tokens.get(spot);
    if (!base) throw new Error(`no spot token named ${spot} (for ${stock}); pass ${stock}:<token> or ${stock}:- for none`);
    const pair = spotMeta.universe.find((p) => p.tokens[0] === base.index && p.tokens[1] === 0);
    if (!pair) throw new Error(`no ${spot}/USDC spot pair`);
    return {
      symbol: `i${stock}`,
      name: `Inverse ${NAMES[stock] ?? stock}`,
      stock,
      coin,
      perpReadIndex: readIndex,
      perpAssetId: 100000 + readIndex,
      perpDexIndex: dexIndex,
      perpSzDecimals: perp.szDecimals,
      spotPairIndex: pair.index,
      spotSzDecimals: base.szDecimals,
      spotBaseToken: spot,
    };
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (stocks.length === 0) {
    console.error("usage: node scripts/inverse-markets.mjs [--testnet] [--write] NVDA[:NVDAX] …");
    process.exit(1);
  }
  const wanted = stocks.map((a) => {
    const [stock, spot] = a.split(":");
    return { stock: stock.toUpperCase(), spot: spot === "-" ? "-" : (spot ?? `${stock}X`).toUpperCase() };
  });
  const [perpDexs, meta, spotMeta] = await Promise.all([info({ type: "perpDexs" }), info({ type: "meta", dex: DEX }), info({ type: "spotMeta" })]);
  const entries = buildEntries({ perpDexs, meta, spotMeta, dex: DEX, wanted });
  const cfg = JSON.parse(readFileSync(CONFIG, "utf8"));
  const list = cfg[net] ?? [];
  for (const e of entries) {
    const had = list.find((x) => x.symbol === e.symbol);
    const same = had && JSON.stringify(had) === JSON.stringify(e);
    console.log(`${e.symbol}: ${JSON.stringify(e)}${had ? (same ? "  (matches the config)" : "  (DIFFERS from the config)") : "  (not in the config yet)"}`);
  }
  if (WRITE) {
    cfg[net] = [...list.filter((x) => !entries.some((e) => e.symbol === x.symbol)), ...entries];
    writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n");
    console.log(`wrote ${entries.length} ${net} entr${entries.length === 1 ? "y" : "ies"} to config/inverse-markets.json`);
  }
}
