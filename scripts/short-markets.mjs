// Which stocks Hyperliquid can short: a live (not delisted) perp on the xyz dex with the stock's own
// ticker. An iToken needs one, so the app offers an iToken only for these. Index perps (xyz:SP500,
// xyz:XYZ100) are not the SPY and QQQ funds and don't count.
//
//   node scripts/short-markets.mjs      writes markets/short-perps.json
import { writeFileSync } from "node:fs";

const post = (body) => fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const meta = await post({ type: "meta", dex: "xyz" });
const live = meta.universe.filter((u) => !u.isDelisted).map((u) => u.name.replace(/^xyz:/, ""));
const out = { generatedAt: new Date().toISOString(), source: "Hyperliquid info API, meta for the xyz dex", perps: live.sort() };
writeFileSync(new URL("../markets/short-perps.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log(`${live.length} live xyz perps written to markets/short-perps.json`);
