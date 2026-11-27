# Calathus

*In Greek art the **kalathos** is the basket: Persephone's flower basket, the basket carried in Demeter's procession.*

On-chain baskets of tokenized stocks, and then two things built on them:
- a weekly Funding League;
- Hearth-only 2x leverage (the Asphodel layer).
The full plan is in [`docs/SPEC.md`](docs/SPEC.md).

> "ETF" and "basket" mean an on-chain basket of tokenized stocks, not a regulated fund. Capital is at risk.

## Status

| Step (spec §10) | What | State |
|---|---|---|
| 1 | `BasketFactory` + `BasketVault` (Rider), in-kind mint and redeem | ✅ built; 27 unit tests + 4 tests on real bStocks (BNB Chain fork) |
| 2 | `ZapRouter` (USDT in/out) | next |
| 3 | `FundingLeague` + settlement engine | to do |
| 4 | Price check, then Rebalancer | blocked on an on-chain price (spec §9.1) |
| 5 | `BoostMarket` (Hearth-only Classic 2x) | to do |
| 6 | Steady 2x, Ember | roadmap |

## What's built

**`contracts/BasketFactory.sol`:** anyone creates a basket. It enforces spec §3.1:
- **Size:** 3–10 tokens, sorted ascending with no duplicates, every one allowlisted, at least 3 stocks or funds.
- **Weights:** 5%–50% each, adding to 100%; crypto at most 20% together.
- **Near-clones:** a basket with the same tokens as an existing one must have weights at least 10% apart (half the sum of the differences).
- **Seed:** at least $10, and within 5 points of the declared weights.
- **Creator fee:** at most 1%.
- **Mode:** only Rider baskets until the Rebalancer is switched on.

A new basket's share starts at $10. The factory reads prices **only here, at creation**.

**`contracts/BasketVault.sol`:** the basket. Its ERC-20 share is the basket.
- **`mint(shares, receiver, maxAmounts)`:** put in each token in the current proportions, rounded up.
- **`redeem(shares, receiver, minAmounts)`:** get your share of every token, rounded down. It never needs a price.
- **A token that can't move** (paused, or the receiver blocked) is set aside at redemption and collected later with `claimOwed(token, to)`. It never blocks the other tokens.
- **Mints wait** while a token is delisted or paused. Fee-on-transfer tokens are refused.
- **Holdings are tracked internally,** so tokens sent straight to the vault (donations) change nothing.
- **1e15 dead shares** at creation mean the supply never returns to zero.

**Tested properties:**
- What one share holds never goes down, across random mints and redeems by three people, with a token sometimes paused (fuzzed).
- A mint followed by a redeem of the same shares never pays out more than went in (fuzzed).
- The vault always holds every token it owes: `balance ≥ held + set aside`.

## What the fork tests found on real bStocks (26 Nov 2026)

- bStocks are beacon proxies (beacon `0x156D6dce…93a3`), with 18 decimals.
- **Dividends and splits:** raw balances never change. They go through `uiMultiplier`: NVDA 1.000778, AVGO 1.001269, MSFT 1.002667, TSLA 1.0. So prices must be per raw token (share price × multiplier).
- **Pausing:** `PauseManager` `0x9fc74Be6…700a` can pause one token or all of them.
- **Blocking:** `Compliance` `0x53dBa7Aa…14F4` keeps sanctions and a per-token blocklist, checked on every transfer.
- Tested with the real pause manager and compliance contract:
  - Pausing NVDAB → a redemption pays the other three and sets NVDAB aside. After the unpause, it's claimed.
  - Blocking a holder on TSLAB → set aside, then claimed to another wallet.
  - **Blocking the vault itself** on AVGOB → that stock is frozen inside, the other three still redeem, and mints stop. That's a listing risk to raise with the issuer (spec §9.3).

## Run it

Needs Node 22+.

```bash
npm install
npm run build
npm test            # unit tests; the fork tests skip themselves
npm run test:fork   # the same contracts on real bStocks (forks BNB Chain mainnet via a public RPC)
```

Tests use Hardhat 3's Solidity test runner with forge-std (`lib/forge-std`).

## Not yet

- **No real price adapter.** Tests use `MockPriceAdapter`, with the fork test's prices from a 5 Oct snapshot × `uiMultiplier`. Which on-chain price to use on BNB Chain is spec §9.1.
- No zap, League or leverage yet.
- Not audited, not deployed.
