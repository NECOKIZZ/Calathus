# Calathus

*In Greek art the **kalathos** is the basket: Persephone's flower basket, the basket carried in Demeter's procession.*

On-chain baskets of tokenized stocks, and then two things built on them:
- a weekly Funding League;
- Hearth-only 2x leverage (the Asphodel layer).

**Target chains:** Elysium first (each inverse token's account sits on HyperEVM). Robinhood Chain comes later. See [`docs/CHAINS.md`](docs/CHAINS.md).

The plan is in two specs: [`docs/SPEC.md`](docs/SPEC.md) for the core (stock tokens, inverse tokens, baskets, seeding and rebalancing) and [`docs/PRIMITIVES.md`](docs/PRIMITIVES.md) for what is built on it.

> "ETF" and "basket" mean an on-chain basket of tokenized stocks, not a regulated fund. Capital is at risk.

## Status

| Step | What | State |
|---|---|---|
| 1 | Baskets: `BasketFactory`, `BasketVault` (Rider), in-kind mint and redeem, `ChainlinkPriceAdapter` | ✅ built and tested on real stock tokens on Robinhood Chain, Base and BNB Chain |
| 2 | `ZapRouter` (USDG/USDC in and out) | next |
| 3 | `FundingLeague` + settlement engine | to do |
| 4 | Rebalancer | to do (prices now exist on Robinhood and Base) |
| 5 | `BoostMarket` (Hearth-only Classic 2x) | to do, after the base layer is proven |
| 6 | Steady 2x, Ember | roadmap |

## Inverse tokens, reader and agent runner

Each inverse token (e.g. iNVDA, −1x of a stock) lives on HyperEVM and owns its own Hyperliquid account. Trade-only agent wallets hedge it; they can trade but never withdraw. `HyperCoreAccountReader` reads the account through HyperEVM's live precompiles, and `runner/` is the off-chain program that runs an agent key: cash near 10% of NAV, short at −1x inside its band, daily reset and checkpoint at 21:00 UTC. Dry-run and testnet are the defaults. Elysium baskets will read the same account through Kinetiq's precompile once it serves data; until then `ElysiumAccountReaderStub` stands behind that interface and reverts. Not audited, not deployed to mainnet, no real money. See SPEC §3, §6, §9 and `runner/README.md`.

## Stock tokens per chain (live, 27 Nov 2026)

| Chain | Stock tokens | With a fresh on-chain price (usable in a basket) | How we tested our contracts there |
|---|---|---|---|
| **Robinhood Chain** | 205 | **35** via Chainlink: NVDA, TSLA, AAPL, MSFT, AMZN, GOOGL, META, AMD, PLTR, TSM, MU, SPY, QQQ… | Fork of mainnet, real tokens and feeds |
| **Base** | 435 (Coinbase B20) | **13** via Chainlink: NVDA, GOOGL, META, SPCX, AMZN, TSLA, SNDK, AAPL, MSTR, ANT, MSFT, CRCL, INTC | Read-only probe against mainnet (B20s are precompiles a fork can't run) |
| **Elysium** | Hyperliquid spot: wrapped xStocks, EQX, SpaceX | 0 on-chain yet: waits for Hyperliquid's precompiles | Order books read through the Hyperliquid API |

Re-check any time with `npm run markets`, which writes `markets/*.json`.

## What's built

**`contracts/BasketFactory.sol`:** anyone creates a basket. It enforces spec §3.1:
- **Size:** 3–10 tokens, sorted ascending with no duplicates, every one allowlisted, at least 3 stocks or funds.
- **Weights:** 5%–50% each, adding to 100%; crypto at most 20% together.
- **Near-clones:** a basket with the same tokens as an existing one must have weights at least 10% apart.
- **Seed:** at least $10, and within 5 points of the declared weights at on-chain prices.
- **Creator fee:** at most 1%.
- **Mode:** only Rider baskets until the Rebalancer is switched on.

A share starts at $10. Prices are read **only at creation**.

**`contracts/BasketVault.sol`:** the basket. Its ERC-20 share is the basket.
- **Mint and redeem in kind:** current proportions, rounded in the basket's favour. **No price needed.**
- **A token that can't move** (paused, or the receiver blocked) is set aside at redemption and collected later with `claimOwed`. It never blocks the others.
- **Issuer burns:** if an issuer takes tokens out of the vault (Robinhood's `adminBurn`), holdings are cut to what's really there before every mint and redemption. The loss is shared pro rata, and redemptions keep working.
- **Donations** change nothing. **1e15 dead shares** keep the supply above zero.

**`contracts/ChainlinkPriceAdapter.sol`:** a stock's price from its Chainlink tokenized-equity feed (total return, so it's per raw token and includes dividends).
- Each feed has a maximum age (feeds hold their last value at weekends).
- It takes an optional pause flag, such as Robinhood's `oraclePaused()`.

**Tests:** 34 unit tests, plus 8 fork tests and a mainnet probe:

| Where | What |
|---|---|
| `test/Basket.t.sol` | Every creation rule, near-clones, mint and redeem, paused and blocked tokens, issuer burns, fee-on-transfer, donations. Fuzzed: a share never holds less, and a round trip never profits |
| `test/ChainlinkPriceAdapter.t.sol` | Scaling, staleness, broken or negative feeds, pause flags |
| `test/fork/RobinhoodStocks.fork.t.sol` | **Robinhood Chain mainnet fork:** SPY/TSLA/AAPL/NVDA basket at live Chainlink prices; mint and redeem; an oracle pause; an issuer burn |
| `scripts/base-probe.mjs` | **Base mainnet, read-only:** a GOOGL/NVDA/META/AAPL B20 basket at live Chainlink prices, minted and redeemed by our real contracts |
| `test/fork/RealBStocks.fork.t.sol` | **BNB Chain fork** (first test bed, not a target): real bStocks, with the issuer's real pause manager and blocklist |

## Run it

Needs Node 22+.

```bash
npm install
npm run build
npm test              # unit tests (fork tests skip themselves)
npm run test:fork     # Robinhood Chain + BNB Chain mainnet forks (public RPCs)
npm run probe:base    # Base mainnet read-only probe
npm run markets       # live stock lists for all three chains -> markets/*.json
```

Tests use Hardhat 3's Solidity test runner with forge-std (`lib/forge-std`).

## Not yet

- No zap, League or leverage.
- No deploy scripts or deployments. Each chain needs a deployer key, and the allowlist comes from `markets/*.json`.
- **Elysium:** a price adapter for Hyperliquid's precompile, and a check of who backs the wrapped xStocks and EQX tokens.
- Not audited.
