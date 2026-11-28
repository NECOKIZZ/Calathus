// Live registry of tokenized stocks on Calathus's target chains. Writes markets/<chain>.json.
//
//   node scripts/markets.mjs base | robinhood | hyperliquid | elysium | all
//
// A stock is "basketable" on-chain only if it has a fresh on-chain price (creating a basket checks the
// seed against it). Everything here is read-only and comes from public endpoints; the output is data,
// re-checked every run.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const OUT = new URL("../markets/", import.meta.url);
mkdirSync(OUT, { recursive: true });
const now = () => Math.floor(Date.now() / 1000);
const FOUR_DAYS = 4 * 86400;

async function getJson(url, init, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, init);
      if (r.status === 429 && i < tries) throw new Error("429");
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 800 * 2 ** i));
    }
  }
}

async function rpc(url, method, params) {
  const j = await getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

const call = (url, to, data) => rpc(url, "eth_call", [{ to, data }, "latest"]);
const word = (hex, i) => BigInt("0x" + hex.slice(2 + i * 64, 2 + i * 64 + 64));
const toSigned = (x) => (x >= 2n ** 255n ? x - 2n ** 256n : x);

/** latestRoundData() + decimals() of a Chainlink proxy: { price (number USD), updatedAt, ageSec } */
async function readFeed(url, feed) {
  try {
    const [r, d] = await Promise.all([call(url, feed, "0xfeaf968c"), call(url, feed, "0x313ce567")]);
    const answer = toSigned(word(r, 1));
    const updatedAt = Number(word(r, 3));
    const dec = Number(word(d, 0));
    return { price: Number(answer) / 10 ** dec, updatedAt, ageSec: now() - updatedAt, decimals: dec };
  } catch (e) {
    return { error: String(e.message ?? e) };
  }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

function save(name, data) {
  writeFileSync(new URL(`${name}.json`, OUT), JSON.stringify(data, null, 1) + "\n");
  console.log(`wrote markets/${name}.json`);
}


// ---------------------------------------------------------------- liquidity
// Calathus lists at most this many stocks per chain: the most liquid ones.
const MAX_LISTED = 20;

/** On-chain pool liquidity per token (DexScreener, every DEX pool the token is in), in USD. */
async function dexLiquidity(chain, addresses) {
  const out = new Map(addresses.map((a) => [a.toLowerCase(), { liquidityUsd: 0, volume24hUsd: 0, pools: 0 }]));
  const seen = new Set();
  for (let i = 0; i < addresses.length; i += 30) {
    const batch = addresses.slice(i, i + 30);
    const pairs = await getJson(`https://api.dexscreener.com/tokens/v1/${chain}/${batch.join(",")}`);
    for (const p of Array.isArray(pairs) ? pairs : []) {
      if (seen.has(p.pairAddress)) continue;
      seen.add(p.pairAddress);
      for (const side of [p.baseToken, p.quoteToken]) {
        const x = out.get(side?.address?.toLowerCase());
        if (!x) continue;
        x.liquidityUsd += p.liquidity?.usd ?? 0;
        x.volume24hUsd += p.volume?.h24 ?? 0;
        x.pools += 1;
      }
    }
  }
  for (const x of out.values()) {
    x.liquidityUsd = Math.round(x.liquidityUsd);
    x.volume24hUsd = Math.round(x.volume24hUsd);
  }
  return out;
}

/** Rank the basketable tokens by liquidity; the top MAX_LISTED with any liquidity are listed. */
function listTop(rows, liq, ok = (r) => r.basketable) {
  const ranked = rows.filter((r) => ok(r) && liq(r) > 0).sort((a, b) => liq(b) - liq(a));
  ranked.forEach((r, i) => (r.liquidityRank = i + 1));
  for (const r of rows) r.listed = !!r.liquidityRank && r.liquidityRank <= MAX_LISTED;
  return ranked.slice(0, MAX_LISTED);
}

// ---------------------------------------------------------------- Base (Coinbase B20)
async function base() {
  const RPC = process.env.BASE_RPC_URL ?? "https://base-rpc.publicnode.com";
  const tokens = [];
  let page;
  do {
    const j = await getJson(`https://api.coinbase.com/v1/tokenized-stocks${page ? `?page_token=${encodeURIComponent(page)}` : ""}`);
    tokens.push(...(j.tokens ?? []));
    page = j.next_page_token;
  } while (page);
  const feeds = new Map(
    ((await getJson("https://api.coinbase.com/v1/tokenized-stocks/nav-feeds")).nav_feeds ?? []).map((f) => [
      f.contract_address.toLowerCase(),
      f.nav_feed_address,
    ]),
  );
  const rows = await pool(tokens, 4, async (t) => {
    const feed = feeds.get(t.contract_address.toLowerCase());
    const live = feed ? await readFeed(RPC, feed) : null;
    const fresh = !!live && !live.error && live.price > 0 && live.ageSec <= FOUR_DAYS;
    return {
      symbol: t.symbol,
      name: t.name,
      token: t.contract_address,
      decimals: t.decimals,
      multiplier: t.multiplier,
      supply: t.total_supply,
      pausedFeatures: t.paused_features ?? [],
      feed: feed ?? null,
      price: live?.price ?? null,
      feedAgeSec: live?.ageSec ?? null,
      underlying: t.symbol.replace(/c$/, ""),
      // never pre-IPO companies (ANTc is Anthropic)
      basketable: fresh && !(t.paused_features ?? []).length && !PRE_IPO.has(t.symbol.replace(/c$/, "").toUpperCase()),
    };
  });
  const liq = await dexLiquidity("base", rows.map((r) => r.token));
  for (const r of rows) Object.assign(r, liq.get(r.token.toLowerCase()));
  const listed = listTop(rows, (r) => r.liquidityUsd);
  rows.sort((a, b) => b.liquidityUsd - a.liquidityUsd);
  const ok = rows.filter((r) => r.basketable);
  save("base", {
    chain: "Base",
    chainId: 8453,
    generatedAt: new Date().toISOString(),
    standard: "B20 (native precompile tokens, ERC-20 compatible, 8 decimals; multiplier for dividends/splits)",
    priceSource: "Chainlink tokenized-equity feeds (total return, 24/5, 8 decimals)",
    liquidity: `DexScreener pool liquidity (USD); listed = the top ${MAX_LISTED} basketable tokens by liquidity`,
    counts: { tokens: rows.length, withFeed: rows.filter((r) => r.feed).length, basketable: ok.length, listed: listed.length },
    tokens: rows,
  });
  console.log(`Base: ${rows.length} tokens, ${ok.length} basketable, ${listed.length} listed: ${listed.map((r) => r.symbol).join(", ")}`);
}

// ---------------------------------------------------------------- Robinhood Chain
async function robinhood() {
  const RPC = process.env.RH_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com";
  const assets = (await getJson("https://api.robinhood.com/rhj/assets")).assets ?? [];
  const seed = JSON.parse(readFileSync(new URL("robinhood-feeds.json", OUT), "utf8")).feeds;
  const feedOf = new Map(seed.map((s) => [s.token.toLowerCase(), s]));
  const onChain = assets
    .map((a) => ({ a, d: (a.deployments ?? []).find((d) => d.chainId === 4663) }))
    .filter((x) => x.d);
  const rows = await pool(onChain, 4, async ({ a, d }) => {
    const s = feedOf.get(d.contractAddress.toLowerCase());
    const live = s ? await readFeed(RPC, s.feed) : null;
    let oraclePaused = null;
    if (s) {
      try {
        oraclePaused = word(await call(RPC, d.contractAddress, "0x7706ba52"), 0) !== 0n; // oraclePaused()
      } catch {
        oraclePaused = null;
      }
    }
    const fresh = !!live && !live.error && live.price > 0 && live.ageSec <= FOUR_DAYS;
    return {
      symbol: a.tokenSymbol,
      name: a.tokenName,
      kind: s?.kind ?? null,
      token: d.contractAddress,
      status: a.status,
      multiplier: a.currentMultiplier,
      pendingMultiplier: a.pendingMultiplier || null,
      feed: s?.feed ?? null,
      price: live?.price ?? null,
      feedAgeSec: live?.ageSec ?? null,
      oraclePaused,
      basketable: fresh && a.status === "ASSET_STATUS_ACTIVE" && oraclePaused === false,
    };
  });
  const liq = await dexLiquidity("robinhood", rows.map((r) => r.token));
  for (const r of rows) Object.assign(r, liq.get(r.token.toLowerCase()));
  const listed = listTop(rows, (r) => r.liquidityUsd);
  rows.sort((a, b) => b.liquidityUsd - a.liquidityUsd);
  const ok = rows.filter((r) => r.basketable);
  save("robinhood", {
    chain: "Robinhood Chain",
    chainId: 4663,
    generatedAt: new Date().toISOString(),
    standard: "Robinhood Stock Tokens (beacon-proxy ERC-20, 18 decimals; multiplier, pause, adminBurn, access registry)",
    priceSource: "Chainlink tokenized-equity feeds (total return, 24/5, 8 decimals) + the token's oraclePaused()",
    dollar: { symbol: "USDG", token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", decimals: 6 },
    feedList: "markets/robinhood-feeds.json (Chainlink's Robinhood directory, via NECOKIZZ/kickoffstocks)",
    liquidity: `DexScreener pool liquidity (USD); listed = the top ${MAX_LISTED} basketable tokens by liquidity`,
    counts: { assets: rows.length, withFeed: rows.filter((r) => r.feed).length, basketable: ok.length, listed: listed.length },
    tokens: rows,
  });
  console.log(`Robinhood: ${rows.length} stock tokens, ${ok.length} basketable, ${listed.length} listed: ${listed.map((r) => r.symbol).join(", ")}`);
}

// ---------------------------------------------------------------- Hyperliquid spot (for Elysium)
const STOCKISH =
  /\b(xstock|tokenized|stock|shares?|inc\.?|corp\.?|corporation|etf|trust|nasdaq|s&p|sp500)\b/i;
const TICKERS = new Set(
  "AAPL TSLA NVDA MSFT GOOGL GOOG AMZN META SPY QQQ COIN HOOD MSTR AMD PLTR NFLX CRCL AVGO ORCL TSM MU GLD SLV SPCX SNDK SKHY INTC".split(" "),
);
// Who issues Hyperliquid's tokenized stocks (by the deployer of the HyperCore token).
const HL_ISSUERS = {
  "0xe2810af447c12c787ce02e60587c248529344b8a": "xStocks (Payward), wrapped",
  "0x00eee00eff6addf376a0b15c14c1c5c22963f69a": "EQX SPC Ltd",
  "0xc96fbe547f9cc728dc0a476378fb7bab58069af6": "SPCXD deployer (unverified)",
  "0xf036a5261406a394bd63eb4df49c464634a66155": "Unit (xStock bridged by Unit)",
  "0x9a93d976277bfda0b69b1625358cb257f4908106": "plain tickers: junk, never list",
};
// Basket buys lift asks, redemptions hit bids. Buys need the deeper side; $5k of bids carries small baskets.
const MIN_ASK_DEPTH = 10_000;
const MIN_BID_DEPTH = 5_000;
// Companies that are still private: tokens on them have no reliable price. Never listed.
const PRE_IPO = new Set(["ANT", "ANTH", "ANTHROPIC"]);
/** The stock a Hyperliquid token stands for: NVDAX, EQNVDA, USPYX -> NVDA, NVDA, SPY; EQGOOG -> GOOGL. */
const underlyingOf = (name, fullName) => {
  const n = name.toUpperCase();
  const fromName = n.startsWith("EQ") ? n.slice(2) : n.startsWith("U") && n.endsWith("X") ? n.slice(1, -1) : n.endsWith("X") || n.endsWith("D") ? n.slice(0, -1) : n;
  const fix = { GOOG: "GOOGL", SP500: "SPY" };
  if (/sp500/i.test(fullName ?? "")) return "SPY";
  return fix[fromName] ?? fromName;
};

async function hyperliquid() {
  const API = "https://api.hyperliquid.xyz/info";
  const post = (body) => getJson(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const [meta, ctxs] = await post({ type: "spotMetaAndAssetCtxs" });
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  // the stats array is not in universe order: match each pair to its stats by name
  const ctxOf = new Map(ctxs.map((c) => [c.coin, c]));
  const pairs = meta.universe
    .map((u) => ({ u, c: ctxOf.get(u.name) ?? {}, base: tokens.get(u.tokens[0]), quote: tokens.get(u.tokens[1]) }))
    .filter(({ base }) => {
      const bare = base.name.toUpperCase().replace(/^(EQ|U)/, "").replace(/X$/, "");
      // by full name ("Wrapped NVIDIA xStock", "EQX Tokenized NVDA") as well as by ticker
      return TICKERS.has(base.name.toUpperCase()) || TICKERS.has(bare) || STOCKISH.test(base.fullName ?? "") || /xstock|eqx/i.test(base.fullName ?? "");
    });
  const rows = await pool(pairs, 3, async ({ u, c, base, quote }) => {
    const [details, book] = await Promise.all([
      post({ type: "tokenDetails", tokenId: base.tokenId }).catch(() => ({})),
      post({ type: "l2Book", coin: u.name }).catch(() => ({ levels: [[], []] })),
    ]);
    const [bids, asks] = book.levels ?? [[], []];
    const bestBid = bids[0] ? Number(bids[0].px) : null;
    const bestAsk = asks[0] ? Number(asks[0].px) : null;
    const mid = bestBid && bestAsk ? (bestBid + bestAsk) / 2 : null;
    const near = (lv, side) =>
      mid
        ? lv
            .filter((x) => (side > 0 ? Number(x.px) <= mid * 1.02 : Number(x.px) >= mid * 0.98))
            .reduce((s, x) => s + Number(x.px) * Number(x.sz), 0)
        : 0;
    const spreadPct = mid ? ((bestAsk - bestBid) / mid) * 100 : null;
    const depthBid2 = Math.round(near(bids, -1));
    const depthAsk2 = Math.round(near(asks, 1));
    return {
      pair: u.name,
      token: base.name,
      quote: quote.name,
      fullName: base.fullName ?? null,
      deployer: details.deployer ?? null,
      circulatingSupply: details.circulatingSupply ?? null,
      hyperEvm: base.evmContract?.address ?? null,
      underlying: underlyingOf(base.name, base.fullName),
      issuer: HL_ISSUERS[(details.deployer ?? "").toLowerCase()] ?? "unknown",
      preIpo: PRE_IPO.has(underlyingOf(base.name, base.fullName)),
      spotIndex: u.index,
      szDecimals: base.szDecimals,
      dayVolumeUsd: Math.round(Number(c.dayNtlVlm ?? 0)),
      bestBid,
      bestAsk,
      spreadPct: spreadPct === null ? null : Number(spreadPct.toFixed(2)),
      depthWithin2PctUsd: { bid: depthBid2, ask: depthAsk2 },
      // solid enough to hold in a basket: a tight market with real depth on both sides
      solid:
        spreadPct !== null && spreadPct < 1 && depthAsk2 >= MIN_ASK_DEPTH && depthBid2 >= MIN_BID_DEPTH &&
        !PRE_IPO.has(underlyingOf(base.name, base.fullName)) &&
        (details.deployer ?? "").toLowerCase() !== "0x9a93d976277bfda0b69b1625358cb257f4908106",
    };
  });
  // liquidity on a book: the thinner side of the depth within 2% of the mid
  const depth = (r) => Math.min(r.depthWithin2PctUsd.bid, r.depthWithin2PctUsd.ask);
  // one token per stock: where a stock has several solid tokens, only the deepest is used
  const best = new Map();
  for (const r of rows.filter((r) => r.solid)) {
    const b = best.get(r.underlying);
    if (!b || depth(r) > depth(b)) best.set(r.underlying, r);
  }
  for (const r of rows) {
    r.primary = r.solid && best.get(r.underlying) === r;
    if (r.solid && !r.primary) r.supersededBy = best.get(r.underlying).token;
  }
  const listed = listTop(rows, depth, (r) => r.primary);
  rows.sort((a, b) => depth(b) - depth(a));
  const ok = rows.filter((r) => r.solid);
  save("hyperliquid-spot", {
    chain: "Hyperliquid spot (stock liquidity for Elysium)",
    generatedAt: new Date().toISOString(),
    rule: `solid = spread < 1%, at least $${MIN_ASK_DEPTH} of asks (to buy into) and $${MIN_BID_DEPTH} of bids (to sell into) within 2% of the mid; never pre-IPO companies or the junk plain-ticker issuer. primary = the deepest solid token of each stock`,
    liquidity: `listed = the top ${MAX_LISTED} primary pairs by the thinner side of the 2% depth`,
    counts: { stockLikePairs: rows.length, solid: ok.length, stocks: best.size, listed: listed.length },
    pairs: rows,
  });
  console.log(`Hyperliquid spot: ${rows.length} stock-like pairs, ${ok.length} solid, ${listed.length} listed: ${listed.map((r) => `${r.token}(${r.underlying})`).join(", ")}`);
}


// ---------------------------------------------------------------- Elysium (Kinetiq's L2 for Hyperliquid)
// A Hyperliquid spot stock reaches Elysium in two hops: HyperCore spot -> its linked HyperEVM ERC-20 ->
// the canonical bridge's 1:1 representation on Elysium (permissionless, deterministic address). This
// maps every solid Hyperliquid stock to its Elysium address and reports whether it has been bridged.
const HYPEREVM_RPC = process.env.HYPEREVM_RPC_URL ?? "https://rpc.hyperliquid.xyz/evm";
const ELYSIUM_RPC = process.env.ELYSIUM_RPC_URL ?? "https://rpc.elysium.kinetiq.xyz";
const HYPEREVM_ROUTER = "0x5D24f760DD7664b4214bDD4B04a3f62B9edd68c0"; // gateway router on HyperEVM (mainnet)
const pad = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const addrOf = (hex) => "0x" + hex.slice(-40);
const strOf = (hex) => {
  try {
    const b = Buffer.from(hex.slice(2), "hex");
    const len = Number(BigInt("0x" + b.subarray(32, 64).toString("hex")));
    return b.subarray(64, 64 + len).toString("utf8");
  } catch {
    return null;
  }
};

async function elysium() {
  const hl = JSON.parse(readFileSync(new URL("hyperliquid-spot.json", OUT), "utf8"));
  const solid = hl.pairs.filter((p) => p.listed && p.hyperEvm);
  const rows = await pool(solid, 3, async (p) => {
    const t = p.hyperEvm;
    const [rep, gateway, sym, dec, evmSupply] = await Promise.all([
      call(HYPEREVM_RPC, HYPEREVM_ROUTER, "0xa7e28d48" + pad(t)).then(addrOf), //  calculateL2TokenAddress(address)
      call(HYPEREVM_RPC, HYPEREVM_ROUTER, "0xbda009fe" + pad(t)).then(addrOf), //  getGateway(address)
      call(HYPEREVM_RPC, t, "0x95d89b41").then(strOf).catch(() => null), //            symbol()
      call(HYPEREVM_RPC, t, "0x313ce567").then((h) => Number(BigInt(h))).catch(() => null),
      call(HYPEREVM_RPC, t, "0x18160ddd").then((h) => BigInt(h)).catch(() => null),
    ]);
    const code = await rpc(ELYSIUM_RPC, "eth_getCode", [rep, "latest"]);
    const bridged = code && code !== "0x";
    const elySupply = bridged ? BigInt(await call(ELYSIUM_RPC, rep, "0x18160ddd")) : 0n;
    const lockedInGateway = BigInt(await call(HYPEREVM_RPC, t, "0x70a08231" + pad(gateway)).catch(() => "0x0"));
    const units = (x) => (x === null || dec === null ? null : Number(x) / 10 ** dec);
    return {
      token: p.token,
      underlying: p.underlying,
      issuerName: p.issuer,
      issuer: p.deployer,
      spotIndex: p.spotIndex,
      szDecimals: p.szDecimals,
      hyperEvm: t,
      hyperEvmSymbol: sym,
      decimals: dec,
      hyperEvmSupply: units(evmSupply),
      elysium: rep,
      gateway,
      bridged,
      elysiumSupply: units(elySupply),
      lockedInGateway: units(lockedInGateway), // must equal elysiumSupply (the bridge's invariant)
      liquidityRank: p.liquidityRank ?? null,
    };
  });
  const live = rows.filter((r) => r.bridged);
  save("elysium", {
    chain: "Elysium",
    chainId: 99901,
    generatedAt: new Date().toISOString(),
    standard: "Canonical bridge representations (Arbitrum Nitro standard gateway) of HyperEVM ERC-20s linked to Hyperliquid spot",
    priceSource: "none yet: the HyperCore market-data precompile ships in an ArbOS upgrade about four weeks after mainnet (Nov 9)",
    dollar: { symbol: "USDC", token: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65", decimals: 6 },
    routers: { hyperEvm: HYPEREVM_ROUTER, elysium: "0x61EbbC3A29f1970aF2Ce862bA9c5364832E14d17" },
    counts: { listedOnHyperliquid: rows.length, bridgedToElysium: live.length },
    tokens: rows,
  });
  console.log(`Elysium: ${rows.length} listed Hyperliquid stocks mapped, ${live.length} already bridged${live.length ? ": " + live.map((r) => r.token).join(", ") : ""}`);
}

// ---------------------------------------------------------------- Robinhood dollar pools (for the zap)
// For each listed Robinhood stock, the deepest USDG pool the ZapRouter can swap in directly: a Uniswap
// v3-style pool (Uniswap v3, Aerodrome Slipstream and other forks share its swap and callback). Uniswap
// v4 pools (one PoolManager) are used too when they have no hooks; up to two routes per stock.
// Per chain: its dollar, and Uniswap v4's PoolManager and PositionManager there (Uniswap's deployment
// lists). Every v4 pool key read from a PositionManager is checked by hashing it back to the pool id,
// so a wrong address here can only mean no v4 routes, never a wrong one.
const POOL_CHAINS = {
  robinhood: {
    name: "Robinhood Chain", chainId: 4663, ds: "robinhood", rpc: process.env.RH_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com",
    dollar: null, // from markets/robinhood.json (USDG)
    pm: "0x8366a39cc670b4001a1121b8f6a443a643e40951", posm: "0x58daec3116aae6d93017baaea7749052e8a04fa7",
  },
  base: {
    name: "Base", chainId: 8453, ds: "base", rpc: process.env.BASE_RPC_URL ?? "https://base-rpc.publicnode.com",
    dollar: { symbol: "USDC", token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    pm: "0x498581ff718922c3f8e6a244956af099b2652b2b", posm: "0x7c5f5a4bbd8fd63184577525326123b519429bdc",
  },
};

async function chainPools(key) {
  const C = POOL_CHAINS[key];
  const RPC = C.rpc;
  const rh = JSON.parse(readFileSync(new URL(`${key}.json`, OUT), "utf8"));
  const dollar = C.dollar ?? rh.dollar;
  const USDG = dollar.token.toLowerCase();
  const listed = rh.tokens.filter((t) => t.listed);
  const rows = [];
  for (const t of listed) {
    const pairs = await getJson(`https://api.dexscreener.com/token-pairs/v1/${C.ds}/${t.token}`).catch(() => []);
    const cands = [];
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const a = p.baseToken.address.toLowerCase(), b = p.quoteToken.address.toLowerCase();
      if (!((a === USDG && b === t.token.toLowerCase()) || (b === USDG && a === t.token.toLowerCase()))) continue;
      const c = { pool: p.pairAddress, dex: `${p.dexId}${(p.labels ?? []).length ? " " + p.labels.join("/") : ""}`, liquidityUsd: Math.round(p.liquidity?.usd ?? 0), volume24hUsd: Math.round(p.volume?.h24 ?? 0), kind: "other" };
      if (c.pool.length !== 42) c.kind = "v4";
      else {
        try {
          const t0 = addrOf(await call(RPC, c.pool, "0x0dfe1681")); //    token0()
          const t1 = addrOf(await call(RPC, c.pool, "0xd21220a7")); //    token1()
          await call(RPC, c.pool, "0x3850c7bd"); //                        slot0()
          c.factory = addrOf(await call(RPC, c.pool, "0xc45a0155")); //    factory()
          const pair = [t0, t1].map((x) => x.toLowerCase()).sort().join();
          if (pair === [USDG, t.token.toLowerCase()].sort().join()) c.kind = "v3";
        } catch {
          /* not a v3-style pool */
        }
      }
      cands.push(c);
    }
    cands.sort((x, y) => y.liquidityUsd - x.liquidityUsd);
    rows.push({ symbol: t.symbol, token: t.token, candidates: cands.slice(0, 8) });
  }

  // Uniswap v4: a pool id is the hash of its key (currencies, fee, tick spacing, hooks). Uniswap's v4
  // PositionManager stores the key of every pool it has positions in, by the id's first 25 bytes; each
  // key is checked by hashing it back to the id.
  const PM = C.pm;
  const POSM = C.posm;
  const { keccak256, encodeAbiParameters } = await import("viem");
  const ids = [...new Set(rows.flatMap((r) => r.candidates.slice(0, 4).filter((c) => c.kind === "v4").map((c) => c.pool.toLowerCase())))];
  const keys = new Map();
  await pool(ids, 4, async (id) => {
    const h = await call(RPC, POSM, "0x86b6be7d" + id.slice(2, 52) + "0".repeat(14)).catch(() => null); // poolKeys(bytes25)
    if (!h || h.length < 2 + 64 * 5) return;
    const w = (i) => h.slice(2 + 64 * i, 66 + 64 * i);
    const k = { currency0: "0x" + w(0).slice(24), currency1: "0x" + w(1).slice(24), fee: Number(BigInt("0x" + w(2))), tickSpacing: Number(BigInt.asIntN(24, BigInt("0x" + w(3)))), hooks: "0x" + w(4).slice(24) };
    const back = keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
    if (back.toLowerCase() === id) keys.set(id, k);
  });
  console.log(`v4: ${keys.size} of ${ids.length} pool keys found and checked`);
  for (const r of rows) {
    for (const c of r.candidates) {
      if (c.kind !== "v4") continue;
      const k = keys.get(c.pool.toLowerCase());
      if (k) Object.assign(c, { fee: k.fee, tickSpacing: k.tickSpacing, hooks: k.hooks, poolManager: PM });
      // only hookless v4 pools are used: a hook can run arbitrary code around a swap
      if (k && /^0x0{40}$/.test(k.hooks)) c.kind = "v4-plain";
    }
    // the router takes up to two routes per stock: the two deepest usable pools
    // (a second route only when it's deep enough to take real size: $20k)
    const usable = r.candidates.filter((c) => c.kind === "v3" || c.kind === "v4-plain");
    r.routes = usable.slice(0, 1).concat(usable.slice(1, 2).filter((c) => c.liquidityUsd >= 20_000));
  }
  save(`${key}-pools`, {
    chain: C.name,
    chainId: C.chainId,
    generatedAt: new Date().toISOString(),
    dollar,
    rule: "routes = the two deepest (DexScreener liquidity) pools of exactly (stock, USDG) the ZapRouter can use: Uniswap v3-style, or Uniswap v4 without hooks",
    poolManager: C.pm,
    counts: { listed: rows.length, zappable: rows.filter((r) => r.routes.length).length, twoRoutes: rows.filter((r) => r.routes.length === 2).length },
    stocks: rows,
  });
  console.log(`${C.name} pools: ${rows.filter((r) => r.routes.length).length} of ${rows.length} listed stocks zappable, ${rows.filter((r) => r.routes.length === 2).length} with two routes; none: ${rows.filter((r) => !r.routes.length).map((r) => r.symbol).join(", ") || "-"}`);
  for (const r of rows) console.log(`  ${r.symbol.padEnd(6)} ${r.routes.map((c) => `${c.dex} ${c.kind} $${c.liquidityUsd.toLocaleString()}`).join("  +  ") || "none"}`);
}

const which = process.argv[2] ?? "all";
const jobs = { base, robinhood, robinhoodPools: () => chainPools("robinhood"), basePools: () => chainPools("base"), hyperliquid, elysium };
for (const [name, fn] of Object.entries(jobs)) {
  if (which === "all" || which === name) await fn();
}
