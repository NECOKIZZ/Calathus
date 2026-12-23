// The parts of scripts/testnet-helpers.mjs that decide things, kept free of processes, clocks and the
// network so they can be tested: when a helper starts again, and when an alert goes out.

/** A number from the environment, or the default when unset. Anything that isn't a number stops the
 *  start-up, so a typo can't quietly turn alerting off. */
export function envNumber(env, name, dflt, { min = 0 } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === "") return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) throw new Error(`${name} must be a number of at least ${min}, not "${raw}"`);
  return n;
}

/** Each helper in the list, checked before any starts, so one bad name can't leave the others running
 *  with nothing watching them. */
export function resolveHelpers(names, scripts, exists) {
  const out = [];
  for (const name of names) {
    const file = scripts[name] ?? name;
    if (!exists(file)) throw new Error(`no helper ${name} (${file})`);
    if (out.some((h) => h.name === name)) throw new Error(`helper ${name} is listed twice`);
    out.push({ name, file });
  }
  return out;
}

/** Runs helpers and starts any that exits again, after 10 s, then 20, 40 … up to 5 min (back to
 *  10 s once a helper has been up 10 min). Each helper has at most one copy running or one restart
 *  waiting, never both: `restart` cancels a waiting restart instead of starting a second copy. */
export function createSupervisor({ launch, log, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  const kids = new Map(); // name -> child
  const pending = new Map(); // name -> { timer, wait }
  let stopping = false;

  function start(h, wait = 5) {
    if (stopping || kids.has(h.name)) return;
    const waiting = pending.get(h.name);
    if (waiting) {
      clearTimer(waiting.timer);
      pending.delete(h.name);
    }
    const startedAt = now();
    const child = launch(h);
    kids.set(h.name, child);
    log("started", { helper: h.name, pid: child.pid });
    child.on("exit", (code, signal) => {
      if (kids.get(h.name) === child) kids.delete(h.name);
      if (stopping) return;
      const next = now() - startedAt > 10 * 60_000 ? 10 : Math.min(wait * 2, 300);
      log("exited", { helper: h.name, code, signal, restartInS: next });
      if (pending.has(h.name) || kids.has(h.name)) return;
      const timer = setTimer(() => {
        pending.delete(h.name);
        start(h, next);
      }, next * 1000);
      pending.set(h.name, { timer, wait: next });
    });
  }

  /** Start it again now: kill the running copy (its exit schedules the restart), or, while a restart
   *  is waiting, start it at once in place of that restart. */
  function restart(h) {
    const c = kids.get(h.name);
    if (c) return void c.kill("SIGTERM");
    start(h, pending.get(h.name)?.wait);
  }

  function stop() {
    stopping = true;
    for (const { timer } of pending.values()) clearTimer(timer);
    pending.clear();
    for (const c of kids.values()) c.kill("SIGTERM");
  }

  return { start, restart, stop, running: () => [...kids.keys()], waiting: () => [...pending.keys()] };
}

/** Decides alerts from one read of the prices a minute. Stale prices alert after `staleAlertMin`
 *  minutes and again every `repeatMin` minutes while they stay stale; so does a watchdog that can't
 *  read prices at all. An alert counts as sent only when the webhook took it; a failed one is tried
 *  again on the next read. */
export function createWatchdog({ staleAlertMin, repeatMin, now = Date.now }) {
  let staleSince = null;
  let failingSince = null;
  let lastSent = null; // when the last alert of this episode got through
  let inEpisode = false;
  let lastRestart = null; // the keeper is restarted at most once every repeatMin, even while alerts fail

  const due = (since) => (now() - since) / 60_000 >= staleAlertMin && (lastSent === null || (now() - lastSent) / 60_000 >= repeatMin);

  /** One read: `stale` is the list of stale stocks, or null when the read failed. Returns what to do. */
  function observe(stale, error) {
    if (stale === null) {
      failingSince ??= now();
      if (!due(failingSince)) return { action: "none" };
      inEpisode = true;
      const min = Math.round((now() - failingSince) / 60_000);
      return { action: "alert", restartKeeper: false, text: `Calathus testnet: the price watchdog hasn't been able to read prices for ${min} min (${String(error).slice(0, 120)}).` };
    }
    failingSince = null;
    if (!stale.length) {
      const wasAlerting = inEpisode;
      staleSince = null;
      lastSent = null;
      lastRestart = null;
      inEpisode = false;
      return wasAlerting ? { action: "alert", restartKeeper: false, recovered: true, text: "Calathus testnet: stock prices are fresh again." } : { action: "none" };
    }
    staleSince ??= now();
    if (!due(staleSince)) return { action: "none" };
    inEpisode = true;
    const min = Math.round((now() - staleSince) / 60_000);
    const restartKeeper = lastRestart === null || (now() - lastRestart) / 60_000 >= repeatMin;
    if (restartKeeper) lastRestart = now();
    return { action: "alert", restartKeeper, text: `Calathus testnet: prices for ${stale.join(", ")} have been stale for ${min} min, so creating and minting baskets fails.` };
  }

  /** Call when an alert went out: no repeat until `repeatMin` has passed. */
  function sent() {
    lastSent = now();
  }

  return { observe, sent };
}
