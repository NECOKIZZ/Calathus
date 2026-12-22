// The naming convention for HIP-4 outcome tokens (src/outcomeNames.ts), on real outcomeMeta entries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compactStrike, outcomeNames } from "../src/outcomeNames.ts";

const btc = {
  outcome: 29676,
  name: "template:binaryPrice6",
  description: "perp:BTC|priceDescription:BTC-USDC perp mark|seconds:60|threshold:44800|time:20261223-1730",
  sideSpecs: [{ name: "template:Yes" }, { name: "template:No" }],
};

test("a price market: y/n, asset, strike, day", () => {
  const y = outcomeNames(btc, 0);
  assert.equal(y.symbol, "yBTC44.8K-23DEC");
  assert.equal(y.name, "BTC above 44,800 at 17:30 UTC on 23 Dec: Yes");
  assert.equal(y.settleTime, Date.UTC(2026, 11, 23, 17, 30) / 1000);
  assert.equal(outcomeNames(btc, 1).symbol, "nBTC44.8K-23DEC");
});

test("the hour is added only when the plain symbol is taken", () => {
  assert.equal(outcomeNames(btc, 0, ["yBTC44.8K-23DEC"]).symbol, "yBTC44.8K-23DEC17");
});

test("a range market, Long and Short as on testnet's outcomeMeta", () => {
  const s = { outcome: 29667, name: "template:scalarPrice3", description: "high:43000|low:42000|perp:BTC|time:20261223-0000", sideSpecs: [{ name: "template:Long" }, { name: "template:Short" }] };
  assert.equal(outcomeNames(s, 0).symbol, "upBTC42-43K-23DEC");
  assert.equal(outcomeNames(s, 1).symbol, "dnBTC42-43K-23DEC");
  assert.equal(outcomeNames(s, 0).question, "BTC between 42,000 and 43,000 at 00:00 UTC on 23 Dec?");
});

test("a stock on the xyz dex", () => {
  const s = { outcome: 1, name: "template:binaryPrice", description: "perp:xyz:NVDA|threshold:200|time:20270108-2000", sideSpecs: [{ name: "template:Yes" }, { name: "template:No" }] };
  assert.equal(outcomeNames(s, 0).symbol, "yNVDA200-8JAN");
});

test("a game: the side's team first", () => {
  const g = {
    outcome: 29491,
    name: "template:sportsContestWinner7",
    description: "competition:NFL|contestType:game|participantA:Buffalo Bills|participantB:Denver Broncos|scheduledStart:20261225-2130|shortNameA:BUF|shortNameB:DEN",
    sideSpecs: [{ name: "template:{shortNameA}" }, { name: "template:{shortNameB}" }],
  };
  assert.equal(outcomeNames(g, 0).symbol, "BUFvDEN-25DEC");
  assert.equal(outcomeNames(g, 1).symbol, "DENvBUF-25DEC");
  assert.equal(outcomeNames(g, 1).name, "Buffalo Bills v Denver Broncos: DEN wins");
});

test("strikes", () => {
  assert.equal(compactStrike(19000), "19K");
  assert.equal(compactStrike(100000), "100K");
  assert.equal(compactStrike(6050), "6050");
  assert.equal(compactStrike(1250000), "1.25M");
  assert.equal(compactStrike(0.041391), "0.0414");
});
