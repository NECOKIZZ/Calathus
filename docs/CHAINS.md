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

- **Elysium** is Kinetiq's L2 for Hyperliquid. Its stock liquidity will come from Hyperliquid through precompiles, once they go live. Until then, `scripts/markets.mjs hyperliquid` reads Hyperliquid's spot API (`spotMetaAndAssetCtxs`, `tokenDetails`, `l2Book`).
- **What Hyperliquid spot has** (27 Nov):

| Kind | Examples | Issuer address | Market |
|---|---|---|---|
| Wrapped xStocks | NVDAX, SPYX, QQQX, MUX, SKHYX, ANTX | `0xe2810af4…` | Tight (0.01–0.24% spread), **$45k–90k each side within 2%**, prices match Chainlink (NVDAX $155.06 vs NVDA $154.48), **almost no trades**: market makers are quoting and nobody is taking |
| EQX tokenized | EQQQQ, EQSPY, EQNVDA, EQGOOG, EQMU, EQSPCX, EQANT | `0x00eee00e…` | Tight, $10k–90k each side; EQQQQ ~$4.25M a day |
| SpaceX | SPCXD | `0xc96fbe54…` | ~$530k each side |
| **Plain tickers** | QQQ, MU, SPCX, MSFT, AAPL, HOOD | `0x9a93d976…` | **Junk:** e.g. QQQ $100 bid / $1,200 ask with no depth. Its "$8.9M volume" isn't real. Never list |

  - Most of these tokens also have a HyperEVM ERC-20 address (`hyperEvm` in `markets/hyperliquid-spot.json`).
  - **Before any of them counts as solid,** we must confirm who backs each one (who issues the wrapped xStocks and EQX tokens, and how a holder redeems), and get a price that isn't the order book itself.
- **Not built yet for Elysium:**
  - a price adapter reading Hyperliquid's oracle or mark price through the precompile;
  - zaps through Hyperliquid's order book.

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
