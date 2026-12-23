# HIP-4 outcome markets

Calathus wraps each side of a Hyperliquid HIP-4 outcome as its own ERC-20 on HyperEVM, so a wallet or a basket can hold it. This follows the "Calathus HIP-4 spec v0.1" (Claude Doc). This page records what was built, what was measured on chain and what is still open.

> Prediction markets are event contracts in many places. Packaging them in a token people buy needs a lawyer's view before mainnet (spec, build order step 6). Testnet only until then.

## What was measured on HyperEVM testnet (22 Dec 2026)

Every read below was an `eth_call` on HyperEVM testnet compared with Hyperliquid's info API for the same account and book (`node scripts/hip4-probe.mjs read` repeats it).

| Question | Answer |
|---|---|
| Order and asset id of a side | `100_000_000 + 10 * outcome + side` (Hyperliquid docs, asset ids). |
| Balance of a side | `spotBalance` (0x801) with that asset id as the token. 1 share = 1e5 wei: an account holding 40 shares reads 4,000,000, and its entry notional reads in USDC's 8 decimals. |
| Best bid and ask | `bbo` (0x80e) with the asset id. 8 decimals (0.47 reads 47,000,000). An empty side reads 0. A settled outcome reverts. |
| Mid price | `spotPx` (0x808) with the asset id. |
| Live or settled | New precompile **0x814** with the outcome id returns `(status, 0, question)`: 1 trading, 2 just after settlement (outcome 29657 minutes after its 14:00 UTC settlement), 3 for older settled outcomes, 0 unknown id. `question` is 0xffffffff for a standalone outcome. |
| What it settled at | Not on chain. 0x814's second word stays 0 even for an outcome that settled at 0.5. A vault measures its payout from its own balances, which is why each side has its own HyperCore account. |
| After settlement | `spotBalance` reverts for the settled side's shares (they no longer exist), and so does `bbo`. The vault treats that as paid out. |
| Not answering | `tokenInfo` (0x80c) and `markPx` (0x806) revert for outcome ids. |
| Sizes and fees | Orders are whole shares. CoreWriter orders take `limitPx` and `sz` as 10^8 times the value. Fees are charged on close and settlement only (Chainstack's HIP-4 guide). |

**Proven with real transactions on testnet (22 Dec 2026, 18:46–19:00 UTC)**, outcome 29676 ("BTC above 44,800 at 17:30 UTC 23 Dec", a 0.49/0.51 book):

1. `OutcomeProbe` (a contract) bought 2 shares through CoreWriter action 1 at up to 0.5151: filled 2 @ 0.51, no fee on the buy. It sold them back @ 0.49 (Hyperliquid kept 0.14%, its fee doubled on a deployer market) and sent its USDC home to HyperEVM with a CoreWriter send. `node scripts/hip4-probe.mjs order 29676 0 2` repeats it.
2. The real `OutcomeVault` for the Yes side (`0x3FBa…f9f6`): a $5 mint request bought 9 shares @ 0.51 in one IOC, minted 9 tokens, and refunded the unspent $0.40. A redeem of the 9 tokens sold 9 @ 0.49, brought $4.40 to HyperEVM and paid it out. The vault ended with no tokens, no shares and no USDC.

Testnet only: the vault's first bridge-in through Circle's CoreDepositWallet never arrived (Circle's testnet bridge only credits accounts that exist on mainnet), so the same amount was sent to the vault's HyperCore account by hand and the vault went on from there. Mainnet credits new accounts. Sending USDC to an address that has no HyperCore account yet cost the sender $1 to open it.

## Contracts (`contracts/hip4/`)

- **`OutcomeVault`** is one side of one outcome, an ERC-20 with 6 decimals: 1 token is backed by 1 share in the vault's own HyperCore account. Vaults are EIP-1167 clones, so listing a side fits in a small HyperEVM block.
- **`OutcomeFactory`** lists sides (owner only, because the settlement time comes from `outcomeMeta` and can't be read on chain). It checks that the outcome is trading and that settlement is between 1 hour and 14 days away, and caps a side at $5,000. The owner can pause buys on a side, never sales, settlement or the settled payout.
- **`HyperEvmOutcomeReader`** is the production reader over the precompiles above (`IOutcomeReader`).
- **`OutcomePriceAdapter`** prices an outcome token at the best bid (the spec's "mark at bid"), or at its fixed payout after settlement. With no bid the price isn't usable, the same rule as the existing price feed.

### Mint and redeem

Minting and redeeming are requests, settled in batches that anyone can push on with `poke` (`scripts/hip4-keeper.mjs` does it every few seconds). A batch:

1. Buys and sales that both accept the mid price trade with each other at mid, on HyperEVM, with no HyperCore fee and no wait.
2. What's left goes to HyperCore as one immediate-or-cancel order within 1% of the best price just read and inside every included request's own limit. Buys first bring their USDC to the vault's HyperCore account (Circle's CoreDepositWallet).
3. At least 20 seconds and 10 L1 blocks later the fill is measured from the account's balances, never from what the order said. Only measured shares are minted.
4. What didn't fill comes back at once: USDC to buyers, tokens to sellers. The USDC comes home with a CoreWriter send to HyperEVM, which is sent again if Core drops it.

A request the price keeps out is retried and returned after 3 batches. An open request can be taken back with `cancel`.

### Hard limits (spec), and where they live

| Limit | Value | Where |
|---|---|---|
| Fixed settlement time | from outcomeMeta, at most 14 days away at listing | `OutcomeFactory.list` |
| A bid and an ask | required for every buy | `requestMint`, each batch |
| Price band | within 1% of the best price and inside each request's limit | `_sendOrder` |
| Request size | 1 to 250 USDC per buy | `requestMint` |
| Unfilled requests | returned after 3 batches | `_startBatch` |
| Per-side cap | at most $5,000 | factory, `requestMint` |
| Pricing | held tokens at the best bid | `priceChecked`, `OutcomePriceAdapter` |
| Buying cutoff | 30 minutes before settlement | `requestMint`, each batch |
| Sales cutoff | 5 minutes before settlement, so no order is in flight when Core settles | `requestRedeem`, each batch |

Fees: 0.30% of the USDC that changes hands on mints and redeems, to the treasury. HyperCore's own fee on sales (0.07% at the base tier, doubled to 0.14% on deployer markets, measured) comes out of the measured proceeds. Settlement payouts have no fee.

### Outcome baskets with dollars

An outcome token can't be bought or sold at once, so a dollar order on a basket that holds one goes through the outcome desk (`contracts/hip4/OutcomeZap.sol`), in two steps:

1. **Now:** each outcome leg's dollars (by its weight, or its share of the basket's value) go to its vault as a mint request, from an account of the order's own (a clone, so what a batch delivers is that order's alone). A sale sells the stocks at once through the router; the outcome tokens the basket paid out go to their vaults as redeem requests.
2. **A batch later:** anyone (the keeper, `scripts/hip4-keeper.mjs`) calls `fill`. The router finishes the order with the outcome tokens in kind (`zapInWith`, `zapCreateWith`): shares or a new basket go to the owner, change comes back; a sale pays the stocks' dollars and the outcome proceeds together. If a leg didn't fill or the router refuses (prices past the owner's minimum), everything comes back instead.

The owner can take an order back while its requests still wait for a batch. Basket and seed fees apply to the dollars the router spends; the outcome slice pays the vault's 0.3%. A plain `zapIn` on such a basket reverts (no pool), and `zapOut` pays outcome tokens in kind. A basket needing a 5% leg needs a seed of at least $240 ($12 over its smallest weight). Shared seeds can't hold outcome legs yet.

Deploying it needs a factory with `Kind.OUTCOME` and a router with `zapInWith`, so testnet's factory and router would be redeployed (`scripts/deploy-outcome-zap.mjs` adds the desk). Testnet has no stock outcome market open, so it is tested in `test/OutcomeZap.t.sol` with stand-in vaults.

## Settlement

Once 0x814 reads 2 or 3, the settlement time has passed and the vault's shares are gone (or no longer readable), anyone calls `finalizeSettlement`. Open requests are returned, the USDC HyperCore paid is measured and brought to HyperEVM, and every token then redeems for the same fixed amount with `redeemSettled`, with no deadline.

## What changed from the spec, and why

- **One HyperCore account per side, not per market.** HyperEVM can't read what an outcome settled at, and an account holding both sides receives one lump of USDC at settlement that can't be split between them. With one account per side the vault's own balance change is the payout. This is also Resolve's layout ("one account per market side").
- **No merge of complete sets yet.** Merging needs both sides in one account. The spec itself notes that on HIP-4's merged book a merge costs the same as a sale, so it adds no liquidity; the ladder is net at mid, sell to the bid, hold to settlement.
- **Rolling tokens are next.** Baskets hold outcome tokens: `Kind.OUTCOME`, 5% each, 10% together, never counted as a stock, in Wild and Balanced baskets alike (owner, 22 Dec 2026). The spec had Balanced only; there is no rebalancer yet.

## Settlement

- **In a basket:** anyone calls `BasketVault.settleOutcome(token)` once the outcome has settled. A winner is redeemed for USDC, which stays in the basket as `cash` at weight 0 until the next rebalance spreads it; a loser pays nothing and leaves the holdings. Either way mints and redeems stop carrying a token with no market left. Outcome tokens set aside for a holder at redemption stay theirs to claim.
- **In a wallet:** the side's page shows "Claim $X" (`redeemSettled`). Nothing is pushed to holders.

## Stock markets only

The app shows stock outcome markets only: price markets on one company's stock on Hyperliquid's xyz dex (`perp:xyz:NVDA`). Crypto (BTC), indexes (SP500, XYZ100), commodities (GOLD, CL) and sports stay out of Markets, Create, baskets and the landing page. `outcomeKind` in `web/src/outcomeNames.ts` decides; each listed side carries its `kind` in the deployment file, and `deploy-hip4.mjs --market` refuses anything but a stock market unless given `--any`. On 22 Dec 2026 testnet had no open stock markets (its xyz:AAPL and xyz:SKHX markets ended in August), so the testnet app shows none; the BTC pairs listed there for testing stay deployed but hidden. Mainnet had NVDA, MU, SNDK, SKHX, SPCX, RBLX, ANT and DRAM markets.

## Names

Resolve uses no tickers: a market is its question ("BTC above 44,784 at 06:00 UTC on 23 Dec?") and its sides are Yes and No, or team codes for games. Calathus tokens need a symbol, so `web/src/outcomeNames.ts` builds one from outcomeMeta, paired the way NVDA pairs with iNVDA:

- **Price:** `yBTC44.8K-23DEC` and `nBTC44.8K-23DEC`. Strikes under 10,000 stay whole (`yNVDA200-8JAN`).
- **Range:** `upBTC42-43K-23DEC` and `dnBTC42-43K-23DEC` (Long and Short; pays $0 to $1 by where it lands).
- **Game:** `BUFvDEN-25DEC` (Buffalo wins) and `DENvBUF-25DEC`; a draw is `DRAW-BUFvDEN`.
- **Clash:** the UTC hour is added only when the plain symbol is taken (`yBTC44.8K-23DEC17`).
- **Name:** the question and the side, Resolve's way: "BTC above 44,800 at 17:30 UTC on 23 Dec: Yes".

`scripts/deploy-hip4.mjs --market <outcome> <capUsd>` lists both sides under these names. The first testnet pair was listed as BTC448-Y and BTC448-N on chain, before this convention; the app shows it as yBTC44.8K-23DEC and nBTC44.8K-23DEC (`onchainSymbol` in the deployment file keeps the on-chain name, which wallets still show).

## Testnet caveats

- Circle's testnet bridge only credits HyperCore accounts that already exist on mainnet. A new vault's first deposit on testnet is lost unless its account is funded on HyperCore first (the probe and the iToken stand-in do this with a spotSend). Mainnet credits new accounts.
- Opening a HyperCore account can cost about $1. The first batch of a new vault shares that cost; after 2 minutes the vault trades with what landed.
- Deploying the factory needs HyperEVM's big blocks (about 5.2M gas). Switch the deployer back to small blocks afterwards: on big blocks every transaction waits about a minute.
- If a CoreWriter order were processed more than 20 seconds late, the vault would have measured it as no fill. Buys would then leave extra shares in the vault (more backing than tokens); a late sale would leave tokens with less backing. The 20-second wait is Resolve's; the probe measures how long Core really takes.

## App

Markets has an **Outcomes** tab (shown once `deployments/hip4[.testnet].json` exists) and each side has a page, `#/outcome/<SYMBOL>`, with the risk card (sell-now value of $100, spread, depth within 2 cents, how much of the vault the bids cover, settlement, worst case, fees, cap, and a red "thin market" label), Mint and Redeem with a limit price, the requests still waiting, and the settled payout. A mint needs the tick: "I may have to hold this until [settlement], and it can settle at $0."
