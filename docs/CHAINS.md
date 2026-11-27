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

`node scripts/markets.mjs elysium` maps every solid Hyperliquid stock to its Elysium address and checks Elysium for it (`markets/elysium.json`). On 27 Nov, **12 of the 13 are already bridged** (SPCXD isn't):

| Token | Issuer | On Elysium | Locked on HyperEVM |
|---|---|---|---|
| wNVDAx | xStocks | 265.69 | 275.29 |
| EQNVDA | EQX | 197.37 | 222.37 |
| EQSPCX | EQX | 152.93 | 152.93 |
| wQQQx | xStocks | 37.41 | 37.54 |
| wSPYx | xStocks | 33.66 | 34.78 |
| EQANT, EQMU, wMUx, wSKHYx, EQGOOG, EQMETA | | small | |

More is locked than exists on Elysium where withdrawals are waiting out the challenge period; the bridge never lets Elysium hold more than is locked.

### Who backs them

- **Wrapped xStocks** (wNVDAx, wSPYx, wQQQx, wMUx, wSKHYx; deployer `0xe2810af4…`): Payward's xStocks (Kraken's parent), live on HyperCore since 10 Aug. They reach HyperEVM through Chainlink CCIP and are wrapped there.
- **EQ tokens** (EQNVDA, EQSPCX, EQMU, EQGOOG, EQMETA, EQANT; deployer `0x00eee00e…`): issued by EQX SPC Ltd (BVI), a segregated portfolio per ticker, each token backed 1:1 by shares at DTC-member custodians. Legally an unsecured, limited-recourse debt instrument of the issuer, not direct share ownership. No issuer fees; not for US persons.
- **Plain tickers** from `0x9a93d976…` (QQQ, MU, SPCX, MSFT, AAPL, HOOD): junk books. Never list.

### Prices: `HyperCorePriceAdapter`

The factory needs a price only to check a new basket's $10 seed. The adapter reads HyperCore through `IHyperCoreReader`, an interface of our own, so moving from HyperEVM's precompiles to Elysium's is one `setReader` call. A price is usable only if:

1. every read is fresh (HyperCore time within `maxAge`);
2. the book is tight and two-sided (spread within `maxSpreadBps`, capped at 5%);
3. where the stock has an independent reference (the oracle price of its stock perp, e.g. `xyz:NVDA`), spot is within `maxDeviationBps` of it (capped at 10%).

`HyperEvmL1Reader` implements the interface on HyperEVM's L1Read precompiles, live today. HyperEVM's `oraclePx` doesn't serve builder-deployed perps, so check 3 waits for Elysium's precompile. Stock perps exist for NVDA, MU, GOOGL, META, SPCX, SKHY and ANT (on `xyz`, and some on Kinetiq's own `km` and `mkts` dexes); SPY and QQQ have none, so they rely on checks 1 and 2.

**Tested:** `test/HyperCorePriceAdapter.t.sol` (10 tests, including a basket created on HyperCore prices). `npm run probe:hyperevm` runs our real reader, adapter and factory on HyperEVM mainnet in one read-only call, hosted at the Elysium gateway that holds real bridged xStocks. It prices wNVDAx, wSPYx and wQQQx live (spreads 0.02–0.05%) and creates, mints and redeems a real basket. **PASS** (27 Nov).

### Still to do for Elysium

- **The Elysium reader:** a few lines, once Kinetiq publishes the precompile's ABI.
- **Buying with USDC (the Elysium zap):** through ElysiumCoreWriter. It can't be atomic, so it needs an escrow-and-callback design: hold the USDC, emit the orders, mint the basket when the fills come back, refund on failure.
- **Deploy:** factory, adapter and the 13 markets on Elysium mainnet. It needs a funded deployer key, which is the owner's call.

---

## Rules every chain shares

- Prices are always **per raw token** (share price × multiplier). Chainlink's tokenized-equity feeds already are.
- A stock goes on a chain's allowlist only with a fresh on-chain price, an active status and no pause flag (`basketable: true` in `markets/*.json`).
- **At most 20 stocks per chain: the 20 most liquid.** `scripts/markets.mjs` ranks the basketable stocks and marks the top 20 `listed: true`; only those get a price feed set at deploy, so only those can go in a basket.
  - Robinhood Chain and Base: total DEX pool liquidity in USD, from DexScreener. A stock with no pool liquidity isn't listed.
  - Elysium (Hyperliquid spot): the thinner side of the order book within 2% of the mid, among solid pairs.
  - At the last scan Robinhood Chain had 35 basketable and listed 20 (Apple ranked 24th, so it's out); Base and Hyperliquid have 13 each, so all of theirs are listed.
- **Never list:**
  - leveraged or inverse funds;
  - pre-IPO tokens without a reliable price;
  - plain-ticker tokens without a known issuer.
- Every issuer we've checked (bStocks, Robinhood, Coinbase) can pause and blocklist, and Robinhood can burn from any address. `BasketVault` handles all three:
  - **A paused token, or a token whose holder is blocked:** it's set aside at redemption and claimed later.
  - **The vault itself blocked:** only that one stock is frozen; the others still redeem.
  - **An issuer burn:** it's shared by all holders.
