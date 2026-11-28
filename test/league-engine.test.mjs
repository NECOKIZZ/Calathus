// node --test test/league-engine.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { score, eligibleBaskets } from "../scripts/league-engine.mjs";

// SPEC §4.5: $100,000 staked across four baskets, a $140 pot, $126 after the take
const WEEK = [
  { id: "AI Kings", stakedUsd: 40_000, ret: 4.0 },
  { id: "Chips", stakedUsd: 20_000, ret: 2.5 },
  { id: "Big Tech", stakedUsd: 30_000, ret: 1.0 },
  { id: "Value", stakedUsd: 10_000, ret: -1.5 },
];

test("the spec's worked week: AI Kings $120.70, Chips $5.30, Big Tech loses on the boundary", () => {
  const r = score({ baskets: WEEK, potUsd: 140 });
  assert.equal(r.k, 3);
  assert.equal(r.m, 3);
  assert.equal(r.take, 14);
  assert.equal(r.prizes["AI Kings"].toFixed(2), "120.70");
  assert.equal(r.prizes["Chips"].toFixed(2), "5.30");
  assert.equal(r.prizes["Big Tech"], undefined, "D = m loses");
  assert.equal(r.winners.find((w) => w.id === "Chips").accuracy.toFixed(3), "0.088");
});

test("integer pots (USDG units) conserve exactly", () => {
  const pot = 140_000_000n; // $140.000000
  const r = score({ baskets: WEEK, potUsd: pot });
  const sum = Object.values(r.prizes).reduce((s, x) => s + x, 0n);
  assert.equal(sum + r.take, pot, "prizes + take = pot, to the unit");
  assert.equal(r.prizes["AI Kings"] > 120_690_000n && r.prizes["AI Kings"] < 120_710_000n, true);
});

test("fewer than 4 eligible baskets voids the round", () => {
  const r = score({ baskets: WEEK.slice(0, 3), potUsd: 100 });
  assert.match(r.void, /only 3 eligible/);
});

test("small baskets don't count: max($500, 1% of all staked)", () => {
  const el = eligibleBaskets([...WEEK, { id: "Tiny", stakedUsd: 900, ret: 50 }]);
  assert.equal(el.find((b) => b.id === "Tiny"), undefined, "$900 < 1% of $100,900");
});

test("a wild small basket can't take the pot (spec §4.6)", () => {
  // twenty $1,000 two-stock baskets, one of them +30%: still under the 1% floor of a big League
  const wild = Array.from({ length: 20 }, (_, i) => ({ id: `wild${i}`, stakedUsd: 1_000, ret: i === 0 ? 30 : -5 }));
  const r = score({ baskets: [...WEEK.map((b) => ({ ...b, stakedUsd: b.stakedUsd * 10 })), ...wild], potUsd: 1400 });
  assert.equal(r.prizes.wild0, undefined, "a $1,000 basket is under 1% of a $1M League");
});

test("all equal returns void the round", () => {
  const r = score({ baskets: WEEK.map((b) => ({ ...b, ret: 1 })), potUsd: 100 });
  assert.ok(r.void);
});

test("only baskets a full round old count", () => {
  const r = score({ baskets: [...WEEK.slice(0, 3), { ...WEEK[3], roundsOld: 0 }], potUsd: 100 });
  assert.ok(r.void);
});
