// Live registry of tokenized stocks on Calathus's target chains. Writes markets/<chain>.json.
//
//   node scripts/markets.mjs base | robinhood | hyperliquid | all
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
      basketable: fresh && !(t.paused_features ?? []).length,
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

async function hyperliquid() {
  const API = "https://api.hyperliquid.xyz/info";
  const post = (body) => getJson(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const [meta, ctxs] = await post({ type: "spotMetaAndAssetCtxs" });
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  const pairs = meta.universe
    .map((u, i) => ({ u, c: ctxs[i], base: tokens.get(u.tokens[0]), quote: tokens.get(u.tokens[1]) }))
    .filter(({ base }) => {
      const bare = base.name.toUpperCase().replace(/^(EQ|U)/, "").replace(/X$/, "");
      return TICKERS.has(base.name.toUpperCase()) || TICKERS.has(bare) || STOCKISH.test(base.fullName ?? "");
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
      dayVolumeUsd: Math.round(Number(c.dayNtlVlm ?? 0)),
      bestBid,
      bestAsk,
      spreadPct: spreadPct === null ? null : Number(spreadPct.toFixed(2)),
      depthWithin2PctUsd: { bid: depthBid2, ask: depthAsk2 },
      // solid enough to hold in a basket: a tight market with real depth on both sides
      solid: spreadPct !== null && spreadPct < 1 && depthBid2 >= 10_000 && depthAsk2 >= 10_000,
    };
  });
  // liquidity on a book: the thinner side of the depth within 2% of the mid
  const depth = (r) => Math.min(r.depthWithin2PctUsd.bid, r.depthWithin2PctUsd.ask);
  const listed = listTop(rows, depth, (r) => r.solid);
  rows.sort((a, b) => depth(b) - depth(a));
  const ok = rows.filter((r) => r.solid);
  save("hyperliquid-spot", {
    chain: "Hyperliquid spot (stock liquidity for Elysium)",
    generatedAt: new Date().toISOString(),
    rule: "solid = spread < 1% and at least $10,000 of bids and of asks within 2% of the mid",
    liquidity: `listed = the top ${MAX_LISTED} solid pairs by the thinner side of the 2% depth`,
    counts: { stockLikePairs: rows.length, solid: ok.length, listed: listed.length },
    pairs: rows,
  });
  console.log(`Hyperliquid spot: ${rows.length} stock-like pairs, ${ok.length} solid${ok.length ? ": " + ok.map((r) => r.token).join(", ") : ""}`);
}

const which = process.argv[2] ?? "all";
const jobs = { base, robinhood, hyperliquid };
for (const [name, fn] of Object.entries(jobs)) {
  if (which === "all" || which === name) await fn();
}
