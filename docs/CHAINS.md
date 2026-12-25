# Target chains: what's on each, and what changes

Calathus targets **Robinhood Chain, Base and Elysium**. All three are EVM chains, and **the contracts are the same on every chain**. What changes per chain is configuration:
- which stock tokens are allowlisted;
- which price feed each one uses;
- the dollar token;
- one chain-specific test method.

Live token lists come from `node scripts/markets.mjs all`, which writes `markets/*.json`. The numbers below are from 27 Nov 2026.

| | **Robinhood Chain** | **Base** | **Elysium** (Hyperliquid) |
|---|---|---|---|
| Chain ID | 4663 (Arbitrum Orbit L2) | 8453 | Kinetiq's L2 for Hyperliquid |
| Stock tokens | **205** Robinhood Stock Tokens | **435** Coinbase B20 tokens | Hyperliquid spot: wrapped xStocks, EQX tokens, SpaceX (SPCXD) |
| On-chain price | **Chainlink, 35 tokens** | **Chainlink, 14 tokens** (13 fresh today) | None yet. Order books via the Hyperliquid API now, precompiles later |
| **Usable in a basket today** | **35** | **13** | 0 on-chain (no price, no precompile yet) |
| Dollar | USDG (6 decimals) | USDC | USDC |
| Token decimals | 18 | **8** | per token |
| Dividends and splits | `uiMultiplier`; raw balances fixed | `multiplier` (ERC-8056); raw balances fixed | per issuer |
| Issuer controls | `pause()`, access registry, **`adminBurn`** (can take tokens from any address), `oraclePaused()` | Policy registry (allow/blocklists), per-function pauses, multiplier updates by the operator role, no on-chain timelock | per issuer |
| How our contracts were tested there | **Fork test** on real tokens and real feeds | **Read-only probe** against mainnet (forks can't run B20 precompiles) | Not yet |

---

## Robinhood Chain

- **Tokens:**
  - Robinhood's asset API (`api.robinhood.com/rhj/assets`) lists 205 Stock Tokens on chain 4663.
  - 35 of them have Chainlink feeds (list in `markets/robinhood-feeds.json`, from `NECOKIZZ/kickoffstocks`). All 35 are fresh and not paused today.
  - They include NVDA, TSLA, AAPL, MSFT, AMZN, GOOGL, META, AMD, PLTR, TSM, MU, ORCL, INTC, COIN, MSTR, SPCX, ASML and DELL, plus the funds SPY, QQQ, EWY, SGOV, SLV and USO.
- **Prices:**
  - Chainlink tokenized-equity feeds give total return (share price × multiplier), so they're per raw token and include dividends.
  - They update 24/5 (on a 0.5% move or a 24-hour heartbeat).
  - `ChainlinkPriceAdapter` reads them, with each token's own `oraclePaused()` as the pause flag.
- **Swaps:** 0x (RFQ market makers + Uniswap), with USDG as the main pair. That's in `NECOKIZZ/kickoffstocks/src/rh/zeroEx.ts`.
- **Issuer controls:** read from the deployed implementation (`0xb35490d6…`, behind beacon `0xe10b6f6b…`):
  - `pause`, `pauseOracle`, `updateMultiplier`, `mint`, `burn`;
  - **`adminBurn(address, amount)`**: the issuer can take tokens out of any address, including a basket.
  - **Why the vault is built for it:** `BasketVault` cuts its recorded holdings to what's really there before every mint and redemption. So a burn is shared pro rata by all holders, and redemptions keep working.
- **Tested** (`test/fork/RobinhoodStocks.fork.t.sol`, on a mainnet fork):
  - a basket of SPY/TSLA/AAPL/NVDA created at live Chainlink prices, giving $100 → 10 shares;
  - mint and redeem;
  - an oracle pause blocks only new baskets;
  - an issuer burn is shared by all holders.

## Base

- **Tokens:**
  - Coinbase's API (`api.coinbase.com/v1/tokenized-stocks`) lists 435 B20 tokens.
  - 14 have Chainlink NAV feeds (`/v1/tokenized-stocks/nav-feeds`). 13 are fresh today: NVDA, GOOGL, META, SPCX (SpaceX), AMZN, TSLA, SNDK, AAPL, MSTR, ANT (Anthropic), MSFT, CRCL and INTC.
  - Only these 13 can go into a basket, because creating one checks the seed against an on-chain price.
- **B20 tokens are native precompiles** (code is the single byte `0xef`).
  - **They behave like ERC-20s:** `transfer` returns `true`, and reverts use standard errors.
  - So our contracts work **unchanged**. OZ `SafeERC20` sees code, gets `true` back, and is happy.
  - **But a local fork can't run them.** Hardhat's EVM doesn't know the precompile.
- **How we tested on Base instead** (`scripts/base-probe.mjs` + `contracts/probe/BaseProbe.sol`):
  - **The setup:** one read-only `eth_call` against Base mainnet puts the probe's code (by state override) at Uniswap v4's PoolManager, which holds real B20 stocks.
  - **What ran inside that call:**
    - it deployed our real `ChainlinkPriceAdapter`, `BasketFactory` and `BasketVault`;
    - it made a GOOGL/NVDA/META/AAPL basket at the live Chainlink prices, giving $100 → 10.00 shares;
    - it minted and redeemed.
  - **The result:** PASS, with nothing set aside and the vault balance equal to its recorded holdings.
  - Nothing was sent on-chain.
- **Compliance:** holding and trading are permissionless. Policies can block addresses, including a basket contract (the same risk as bStocks). Mint and redeem of the underlying shares are restricted to Coinbase's authorised participants.
- **Not for US persons.**

## Elysium (Hyperliquid)

**Elysium** is Kinetiq's L2 for Hyperliquid: an Arbitrum Orbit chain (stock ArbOS 61), mainnet chain ID **99901** (testnet 99801), HYPE as gas, 100 ms blocks, settling to HyperEVM (chain 999). Mainnet went live on 9 Nov 2026. Public RPC `https://rpc.elysium.kinetiq.xyz`. Our `BasketFactory` and `HyperCorePriceAdapter` deploy on it unchanged (checked by simulating the deployment on Elysium mainnet).

### What arrives in the upgrade (about four weeks after mainnet, so around 7 Dec)

An ArbOS network upgrade adds the two pieces that matter to us. Kinetiq has **not yet published their addresses or ABIs**.

- **HyperCore market-data precompile (reads).** Order books from best bid and offer to full depth; oracle, mark and spot prices; balances and positions; depth within ±bps of the mid and expected slippage. Each response is stamped with the HyperCore block height and time (≈70 ms granularity, ≈150–350 ms fresh). It's attested by the sequencer, not proven by HyperCore.
- **ElysiumCoreWriter (writes).** A contract emits order intents; a keeper places them on the user's own HyperCore account through a trade-only agent, in about 100 ms. **There's no atomicity:** a contract can't assume an order filled. Results come back through an optional on-chain callback.

### How a Hyperliquid stock reaches Elysium

HyperCore spot token → its linked HyperEVM ERC-20 → the canonical bridge's 1:1 representation on Elysium. Bridging is permissionless, and the Elysium address is deterministic (`calculateL2TokenAddress` on the HyperEVM router `0x5D24…68c0`). Withdrawing back to HyperEVM takes the ~24-hour challenge period.

### Which stocks: the Elysium list (27 Nov)

A Hyperliquid stock is **solid** if its spot book has a spread under 1%, at least **$10,000 of asks** (what basket buys lift) and **$5,000 of bids** (what redemptions sell into) within 2% of the mid. Pre-IPO companies and the junk issuer are never listed. Where a stock has several solid tokens, only the deepest is used (**one token per stock**). `node scripts/markets.mjs hyperliquid` writes `markets/hyperliquid-spot.json`; `node scripts/markets.mjs elysium` maps the listed tokens to Elysium (`markets/elysium.json`).

17 tokens are solid; one per stock leaves **12 stocks**, 11 already bridged to Elysium:

| # | Token | Stock | Issuer | Spot index | On Elysium |
|---|---|---|---|---|---|
| 1 | SPCXD | SpaceX | unverified | 465 | not bridged yet |
| 2 | wMUx | Micron | xStocks | 706 | yes |
| 3 | wQQQx | QQQ (fund) | xStocks | 704 | yes |
| 4 | wSPYx | SPY (fund) | xStocks | 703 | yes |
| 5 | wNVDAx | NVIDIA | xStocks | 702 | yes |
| 6 | wSKHYx | SK hynix | xStocks | 705 | yes |
| 7 | EQMETA | Meta | EQX | 1159 | yes |
| 8 | EQGOOG | Alphabet | EQX | 1158 | yes |
| 9 | EQTSLA | Tesla | EQX | 1156 | yes |
| 10 | EQAAPL | Apple | EQX | 1157 | yes |
| 11 | EQAMZN | Amazon | EQX | 1161 | yes |
| 12 | EQMSFT | Microsoft | EQX | 1160 | yes |

Solid but superseded by a deeper token of the same stock: EQMU, EQNVDA, EQSPCX, EQSPY, EQQQQ. The EQX large caps carry about $28k of asks and $9.5–10k of bids (one market maker quoting a fixed size), which is why the bid bar is $5k. Empty books, not listed: xStocks' TSLAx, AAPLx, CRCLx, SNDKx, SPCXx and Unit's USPYx. Bridged xStocks keep 18 decimals on Elysium; EQ tokens keep 8.

The bridge never lets Elysium hold more than is locked on HyperEVM; more is locked where withdrawals are waiting out the challenge period.

### Who backs them

- **Wrapped xStocks** (wNVDAx, wSPYx, wQQQx, wMUx, wSKHYx; deployer `0xe2810af4…`): Payward's xStocks (Kraken's parent), live on HyperCore since 10 Aug. They reach HyperEVM through Chainlink CCIP and are wrapped there.
- **EQ tokens** (EQNVDA, EQSPCX, EQMU, EQGOOG, EQMETA, EQANT; deployer `0x00eee00e…`): issued by EQX SPC Ltd (BVI), a segregated portfolio per ticker, each token backed 1:1 by shares at DTC-member custodians. Legally an unsecured, limited-recourse debt instrument of the issuer, not direct share ownership. No issuer fees; not for US persons.
- **Plain tickers** from `0x9a93d976…` (QQQ, MU, SPCX, MSFT, AAPL, HOOD): junk books. Never list.

### Prices: `HyperCorePriceAdapter`

The factory needs a price only to check a new basket's $10 seed. The adapter reads HyperCore through `IHyperCoreReader`, an interface of our own, so moving from HyperEVM's precompiles to Elysium's is one `setReader` call. A price is usable only if:

1. every read is fresh (HyperCore time within `maxAge`);
2. the book is tight and two-sided (spread within `maxSpreadBps`, capped at 5%), and the price sits at the book (within `maxSpreadBps` of the mid);
3. where the stock has an independent reference (the oracle price of its stock perp, e.g. `xyz:NVDA`), spot is within `maxDeviationBps` of it (capped at 10%).

`HyperEvmL1Reader` implements the interface on HyperEVM's L1Read precompiles, live today. HyperEVM's `oraclePx` doesn't serve builder-deployed perps, so check 3 waits for Elysium's precompile. Stock perps exist for NVDA, MU, GOOGL, META, SPCX, SKHY and ANT (on `xyz`, and some on Kinetiq's own `km` and `mkts` dexes); SPY and QQQ have none, so they rely on checks 1 and 2.

**Tested:** `test/HyperCorePriceAdapter.t.sol` (10 tests, including a basket created on HyperCore prices). `npm run probe:hyperevm` runs our real reader, adapter and factory on HyperEVM mainnet in one read-only call, hosted at the Elysium gateway that holds real bridged xStocks. It prices wNVDAx, wSPYx and wQQQx live (spreads 0.02–0.05%) and creates, mints and redeems a real basket. **PASS** (27 Nov).

### Before the precompile: `PushedHyperCoreReader`

Elysium had no HyperCore market data until Kinetiq's upgrade, so nobody could create a basket. Until then a keeper (`scripts/elysium-keeper.mjs`) reads each listed market's price and best bid/ask from Hyperliquid's API every minute and posts them to `PushedHyperCoreReader`; the adapter applies its usual checks to them (`maxAge` 300 s, spread 1%, no perp reference). At the upgrade the adapter's owner calls `setReader` with the precompile reader and the keeper stops.

Update 25 Dec 2026: builder-dex reads do serve on testnet. Against the official EL1Read spec
(published 24 Dec), index 10000 is test:ABC (oracle raw 1,000,000, mark raw 1,005,128,
szDecimals 0), position2 and dex-1 margin answer, and 10001/10002 revert as nonexistent
markets, not as an unserved dex. The earlier "builder index 10002 reverts, so the refusal
stays" read the wrong index for this environment: xyz:NVDA is a mainnet market. The
`BuilderDexNotServed` guard is removed, nonexistent indices fail closed, and freshness uses
`requireLive(2000)` at 0xE15. Mainnet 99901 still returns empty for every read.

Update 24 Dec 2026, evening: Kinetiq announced EL1Read and EL1Write live in alpha on testnet (docs: elysium.kinetiq.xyz/docs/el1read, /el1write; helper library kinetiq-research/elysium-lib), unaudited. The published specs match `ElysiumL1Reader`'s addresses, raw encoding and scaling (perp 6 - szDecimals, spot 8 - szDecimals; HIP-3 read index dex * 10000 + index). They also publish a clock at `0xE15`: `status()` gives the pinned snapshot's HyperCore time and LIVE/LAGGING/DOWN/HALTED, so `ElysiumL1Reader` now returns that time as `coreTime` (0 while DOWN or HALTED, so every price reads stale) instead of the block's. `READER=el1 npm run elysium:deploy` points the adapter at it once `isLive()` is true, and `READER=pushed` points it back. `ELYSIUM_RPC_URL=… node scripts/elysium-precompile-probe.mjs` checks the reads live (eth_call only). Measured on testnet 99801 the same evening: clock LIVE with a 0.2 s old pin, and `ElysiumL1Reader` (run as an eth_call, nothing deployed) returned perp 0 (SOL) and spot books that match Hyperliquid testnet's own; builder-dex index 10002 reverts, so the builder-dex refusal stays. `npm run elysium:deploy:testnet` deploys on testnet with the EL1 reader and test tokens from `markets/elysium-testnet.json` (Hyperliquid testnet has no real stock markets); `--testnet --rehearse` runs it first against a local fork with `--chain-id 99801`.

Update 24 Dec 2026: the upgrade answers on testnet 99801. `ElysiumL1Reader` reads the precompiles directly (same addresses/encoding as HyperEVM L1Read, scaling assumed until Kinetiq publishes the ABI), mainnet 99901 still returns empty, and builder-dex reads (xyz stock perps) revert, so the perp reference check stays off and the pushed reader stays the deploy default until the deploy wiring is switched deliberately.

Trusting the keeper is bounded: prices are read **only when a basket is created**, to check the $10 seed and its weights. Minting and redeeming never read prices, so a bad or missing snapshot can let a mis-weighted basket be created or block creation, but it can never move or trap anyone's tokens.

### Launch

1. Rehearse on a local fork of Elysium mainnet: `npx hardhat node --fork https://rpc.elysium.kinetiq.xyz`, then `npm run elysium:rehearse`. It deploys, runs one keeper push, gives itself real bridged tokens (by impersonating the bridge gateway), creates a four-stock basket (NVDA 30, SPY 30, QQQ 20, TSLA 20) with a $100 seed at live prices, then mints and redeems. **PASS** (27 Nov).
2. Mainnet: `DEPLOYER_KEY=0x… KEEPER=0x… OWNER=0x… npm run elysium:deploy` (about 25 transactions, HYPE for gas). It writes `deployments/elysium.json`; re-running only reconfigures markets (e.g. once SPCXD is bridged).
3. Run the keeper: `KEEPER_KEY=0x… npm run elysium:keeper`, a small HYPE balance for gas.
4. Seed the house baskets in-kind with bridged tokens.

### Paying in HYPE or USDC: the fill desk

Elysium has no pools for the stocks, so a buy can't be one swap. `FillDesk` splits it in two: the buyer opens an order and pays (HYPE, wrapped on the way in, or USDC), and a filler the owner approves delivers the stocks in kind. The desk mints the basket to the buyer (a buy) or has the factory create it with the buyer as creator (a seed; the desk is one of the factory's zappers, beside any zap router). Every fill is checked at the price adapter: the stocks must be worth what the buyer paid, less fees (0.25% basket fee plus the creator's fee on buys, 1% on seeds) and at most a 1% discount (the filler's pay, set to 0.5%). Until a fill, the buyer can cancel and get back exactly what they paid, as HYPE if they paid in HYPE. An order can only be filled for a day; after that anyone can send its money back to the buyer (`refundExpired`). A basket's settled cash (USDC from a settled outcome) counts at $1. HYPE is priced like the stocks: its HyperCore spot pair, pushed by the price keeper. Because fills settle value at these prices, a second, separately held reference keeper posts a reference price per market, and the adapter refuses any price more than 2% from it (docs/KEEPERS.md).

`scripts/fill-keeper.mjs` fills from the stocks in its wallet. Keeping that inventory (buying on Hyperliquid, bridging to Elysium, selling the HYPE it's paid) is the operator's job for now. This answers 3.2 in OPEN.md without the guided two-signature buy; the guided buy is still the way to skip the filler later.

### Balanced baskets

A Balanced basket is traded back toward its weights through `BasketRebalancer`, the only address the factory lets call `BasketVault.rebalance`. Its keeper brings the underweight stock and takes the overweight one; the rebalancer checks every trade at the price adapter: both holdings more than 2 weight points off target, neither pushed past its target, and what comes in worth what goes out less at most 1% (0.5% at deploy). `scripts/rebalance-keeper.mjs` plans the trades (`scripts/lib/keeper-math.mjs`). Balanced baskets stay off until the owner calls `factory.setRebalancer(<rebalancer>)`, once that keeper runs.

### Still to do for Elysium

- **The Elysium reader:** built (`ElysiumL1Reader`, etch-tested) against the live testnet precompiles; remaining is deploy wiring (`setReader`, `isLive()` check), re-verification against the published ABI, and turning on the perp reference only once builder-dex oracle reads answer.
- **Buying with USDC through ElysiumCoreWriter: the open problem (documented, not built).** Kinetiq's docs say orders execute "on the user's **own HyperCore account**", through an agent that "can place and cancel orders but can never withdraw or transfer funds". So a CoreWriter buy leaves the stocks in the **user's** Hyperliquid account, not in a basket. To become basket shares they still have to move HyperCore → HyperEVM → Elysium, and only the user's own key can send them out of HyperCore. Getting out is slower: redeeming gives Elysium tokens, and selling them on Hyperliquid means bridging back through the ~24-hour challenge period. The options to weigh:
  1. **Guided buy:** CoreWriter buys the weights on the user's account, the app has the user sign the transfer to Elysium, and the basket mints in-kind when the tokens land. Non-custodial, a few minutes, two signatures.
  2. **Basket as a portfolio on HyperCore:** no token. The app keeps the user's own account at the basket's weights with CoreWriter orders. Instant, but nothing to transfer, compose or put in the League.
  3. **Ask Kinetiq** whether a contract-bound account can send spot tokens to Elysium, which would make a one-transaction zap possible.
- **Exit liquidity on Elysium:** an Elysium DEX pool for the listed tokens would let holders sell without waiting a day to bridge back.

---

## Rules every chain shares

- Prices are always **per raw token** (share price × multiplier). Chainlink's tokenized-equity feeds already are.
- A stock goes on a chain's allowlist only with a fresh on-chain price, an active status and no pause flag (`basketable: true` in `markets/*.json`).
- **At most 20 stocks per chain: the 20 most liquid.** `scripts/markets.mjs` ranks the basketable stocks and marks the top 20 `listed: true`; only those get a price feed set at deploy, so only those can go in a basket.
  - Robinhood Chain and Base: total DEX pool liquidity in USD, from DexScreener. A stock with no pool liquidity isn't listed.
  - Elysium (Hyperliquid spot): the thinner side of the order book within 2% of the mid, among solid pairs.
  - At the last scan Robinhood Chain had 35 basketable and listed 20 (Apple ranked 24th, so it's out); Base has 13, so all are listed; Hyperliquid has 12 stocks after one token per stock.
- **Never list:**
  - leveraged or inverse funds;
  - pre-IPO tokens without a reliable price;
  - plain-ticker tokens without a known issuer.
- Every issuer we've checked (bStocks, Robinhood, Coinbase) can pause and blocklist, and Robinhood can burn from any address. `BasketVault` handles all three:
  - **A paused token, or a token whose holder is blocked:** it's set aside at redemption and claimed later.
  - **The vault itself blocked:** only that one stock is frozen; the others still redeem.
  - **An issuer burn:** it's shared by all holders.
