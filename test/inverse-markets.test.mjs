// Run with `node --test test/inverse-markets.test.mjs`. The fixture is a slice of the mainnet info
// API (perpDexs, meta for the xyz dex, spotMeta) saved on 20 Dec 2026.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { buildEntries } from "../scripts/inverse-markets.mjs";

const fx = JSON.parse(readFileSync(new URL("./fixtures-inverse-markets-mainnet.json", import.meta.url), "utf8"));
const config = JSON.parse(readFileSync(new URL("../config/inverse-markets.json", import.meta.url), "utf8"));

test("the info API answers rebuild the hand-checked mainnet iNVDA entry exactly", () => {
  const [e] = buildEntries({ ...fx, dex: "xyz", wanted: [{ stock: "NVDA", spot: "NVDAX" }] });
  assert.deepEqual(e, config.mainnet.find((x) => x.symbol === "iNVDA"));
});

test("a missing market, spot token or dex is an error, not a guess", () => {
  assert.throws(() => buildEntries({ ...fx, dex: "xyz", wanted: [{ stock: "ZZZZ", spot: "ZZZZX" }] }), /not listed/);
  assert.throws(() => buildEntries({ ...fx, dex: "xyz", wanted: [{ stock: "NVDA", spot: "NOPE" }] }), /no spot token/);
  assert.throws(() => buildEntries({ ...fx, dex: "abc", wanted: [{ stock: "NVDA", spot: "NVDAX" }] }), /no builder dex/);
});
