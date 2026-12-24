import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createSupervisor, createWatchdog, envNumber, resolveHelpers } from "../scripts/lib/supervise.mjs";

// A fake clock and fake children: nothing is spawned and nothing waits.
function harness() {
  let t = 0;
  let nextId = 1;
  const timers = new Map();
  const alive = new Set();
  const sup = createSupervisor({
    log: () => {},
    now: () => t,
    setTimer: (fn, ms) => (timers.set(nextId, { fn, at: t + ms }), nextId++),
    clearTimer: (id) => timers.delete(id),
    launch: (h) => {
      const c = new EventEmitter();
      c.pid = nextId++;
      c.name = h.name;
      c.kill = () => queueMicrotask(() => c.crash(null, "SIGTERM"));
      c.crash = (code = 1, signal = null) => (alive.delete(c), c.emit("exit", code, signal));
      alive.add(c);
      return c;
    },
  });
  const advance = async (ms) => {
    t += ms;
    for (const [id, { fn, at }] of [...timers]) if (at <= t) (timers.delete(id), fn());
    await new Promise((r) => setImmediate(r));
  };
  const copies = (name) => [...alive].filter((c) => c.name === name);
  return { sup, advance, copies, timers };
}
const keeper = { name: "keeper", file: "scripts/testnet-keeper.mjs" };

test("a crashed helper starts again after the pause, once", async () => {
  const { sup, advance, copies } = harness();
  sup.start(keeper);
  copies("keeper")[0].crash();
  assert.equal(copies("keeper").length, 0);
  await advance(9_000);
  assert.equal(copies("keeper").length, 0);
  await advance(1_000);
  assert.equal(copies("keeper").length, 1);
});

test("the watchdog's restart during the pause starts one copy, not two", async () => {
  const { sup, advance, copies } = harness();
  sup.start(keeper);
  copies("keeper")[0].crash(); // a restart is now waiting
  sup.restart(keeper); // the watchdog asks for it now
  assert.equal(copies("keeper").length, 1);
  await advance(600_000); // the waiting restart would have fired by now
  assert.equal(copies("keeper").length, 1);
});

test("restart of a running helper replaces it with one copy", async () => {
  const { sup, advance, copies } = harness();
  sup.start(keeper);
  sup.restart(keeper);
  await advance(0);
  assert.equal(copies("keeper").length, 0);
  await advance(10_000);
  assert.equal(copies("keeper").length, 1);
  sup.start(keeper); // a late staggered start does nothing either
  assert.equal(copies("keeper").length, 1);
});

test("stop kills every helper and cancels waiting restarts", async () => {
  const { sup, advance, copies, timers } = harness();
  const quoter = { name: "quoter", file: "q.mjs" };
  sup.start(keeper);
  sup.start(quoter);
  copies("quoter")[0].crash();
  sup.stop();
  await advance(600_000);
  assert.equal(copies("keeper").length + copies("quoter").length, 0);
  assert.equal(timers.size, 0);
});

test("a bad helper name stops the start-up before any helper runs", () => {
  const exists = (f) => f.startsWith("scripts/");
  assert.throws(() => resolveHelpers(["keeper", "keepr"], { keeper: "scripts/testnet-keeper.mjs" }, exists), /no helper keepr/);
  assert.throws(() => resolveHelpers(["keeper", "keeper"], { keeper: "scripts/testnet-keeper.mjs" }, exists), /listed twice/);
  assert.deepEqual(resolveHelpers(["keeper"], { keeper: "scripts/testnet-keeper.mjs" }, exists), [keeper]);
});

test("a setting that isn't a number stops the start-up", () => {
  assert.equal(envNumber({}, "STALE_ALERT_MIN", 5), 5);
  assert.equal(envNumber({ STALE_ALERT_MIN: "7" }, "STALE_ALERT_MIN", 5), 7);
  assert.throws(() => envNumber({ STALE_ALERT_MIN: "five" }, "STALE_ALERT_MIN", 5), /must be a number/);
  assert.throws(() => envNumber({ STALE_ALERT_MIN: "0" }, "STALE_ALERT_MIN", 5, { min: 1 }), /at least 1/);
});

test("stale prices alert after 5 min, retry a failed alert, and repeat every 30 min", () => {
  let t = 0;
  const dog = createWatchdog({ staleAlertMin: 5, repeatMin: 30, now: () => t });
  const min = (m) => (t = m * 60_000);
  for (const m of [0, 1, 2, 3, 4]) (min(m), assert.equal(dog.observe(["TSLA"]).action, "none"));
  min(5);
  let d = dog.observe(["TSLA"]);
  assert.equal(d.action, "alert");
  assert.equal(d.restartKeeper, true);
  // the webhook failed, so no sent(): the next read tries again, without restarting the keeper again
  min(6);
  d = dog.observe(["TSLA"]);
  assert.equal(d.action, "alert");
  assert.equal(d.restartKeeper, false);
  dog.sent();
  min(20);
  assert.equal(dog.observe(["TSLA"]).action, "none");
  min(36);
  d = dog.observe(["TSLA"]);
  assert.equal(d.action, "alert");
  assert.equal(d.restartKeeper, true);
  dog.sent();
  min(37);
  d = dog.observe([]);
  assert.equal(d.recovered, true);
  min(38);
  assert.equal(dog.observe([]).action, "none");
});

test("a watchdog that can't read prices alerts too", () => {
  let t = 0;
  const dog = createWatchdog({ staleAlertMin: 5, repeatMin: 30, now: () => t });
  assert.equal(dog.observe(null, "fetch failed").action, "none");
  t = 5 * 60_000;
  const d = dog.observe(null, "fetch failed");
  assert.equal(d.action, "alert");
  assert.equal(d.restartKeeper, false);
  assert.match(d.text, /able to read prices for 5 min/);
});
