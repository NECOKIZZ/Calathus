# What's open

Status on 28 Nov 2026. **Done:** baskets (create, mint, redeem in kind) on all three chains, from the contracts through the web app, rehearsed on local forks of each chain's mainnet. **Open:** everything below. Each item says what it blocks and who has to act.

## 1. Needs the owner (you)

| # | What | Blocks | How |
|---|---|---|---|
| 1.1 | **Deploy to Elysium** | Elysium going live | `DEPLOYER_KEY=0x… KEEPER=0x… OWNER=0x… npm run elysium:deploy`. The deployer needs HYPE for about 25 transactions. |
| 1.2 | **Run the Elysium price keeper** | Creating baskets on Elysium until Kinetiq's upgrade | `KEEPER_KEY=0x… npm run elysium:keeper`, on a machine that stays up, with a little HYPE. Prices expire after 5 minutes, so if the keeper stops, new baskets stop (existing ones keep minting and redeeming). |
| 1.3 | **Deploy to Robinhood Chain** (the priority: that's where the liquidity is) | Robinhood going live | `DEPLOYER_KEY=0x… OWNER=0x… FEE_TO=0x… npm run robinhood:deploy`. About 64 transactions, ETH for gas: the factory, the price adapter, 20 stocks, the ZapRouter, its routes for all 20 stocks, and naming the router in the factory, which lets people create baskets with USDG. `FEE_TO` receives the 0.20% zap fee (default: `OWNER`). Then do a **live $10 buy and sell** in the app before announcing. |
| 1.4 | **Deploy to Base** | Base going live | `DEPLOYER_KEY=0x… OWNER=0x… npm run base:deploy`. About 26 transactions, ETH for gas. |
| 1.5 | **Commit each `deployments/<chain>.json`** and rebuild the site | The site switching that chain from preview to live | The deploy writes the file. The web build reads it, and the chain's "preview" bar disappears. |
| 1.6 | **Seed the house baskets** | Something to buy on day one | Create them in the app with USDG (at least $11 each) or with stocks from your wallet. Elysium's: NVDA/SPY/QQQ/TSLA ("Core Four"), Big Tech, Big Seven, Memory. |
| 1.7 | **Owner key** | Safety | All contracts are `Ownable`. `OWNER=` hands them to a separate wallet (ideally a multisig) at the end of each deploy. The owner can change prices, the allowlist and the reader, but can never move anyone's tokens. |
| 1.8 | **Ask Kinetiq** (or send me a contact) | One-click buying on Elysium (3.2) | "Can a contract-bound HyperCore account send spot tokens to Elysium, or only place and cancel orders?" |
| 1.9 | **Delete the old HyperTrade build?** | Nothing; tidiness | Still waiting on your yes. |
| 1.10 | **Licence PP Editorial New** | Final type | Instrument Serif stands in until then. |

**Before each mainnet deploy**, rehearse it on a fork; nothing is spent. Start a fork in one terminal, then run the rehearsal in another:

```bash
npx hardhat node --fork <chain rpc>
```
```bash
npm run <chain>:rehearse
```

All three pass as of 27 Nov. Base's basket path runs live through `npm run probe:base`, because its B20 tokens are chain precompiles that a local fork can't run.

## 2. Waiting on others

| # | What | Waiting on | Then |
|---|---|---|---|
| 2.1 | **Elysium's HyperCore precompile** | Kinetiq's ArbOS upgrade, about 7 Dec. Its ABI and address aren't published. | Write the Elysium reader (a few lines on `IHyperCoreReader`), then `adapter.setReader(…)`. Turn on the perp-oracle check for stocks with a perp (NVDA, MU, GOOGL, META, SPCX, SKHY). Stop the keeper. |
| 2.2 | **SPCXD on Elysium** | Someone bridging it. Any amount creates the token on Elysium. | Re-run `node scripts/markets.mjs hyperliquid && node scripts/markets.mjs elysium`, then `npm run elysium:deploy`; re-running only adds the market. Note that SPCXD's issuer is unverified (3.6). |
| 2.3 | **Block explorers** for Robinhood Chain and Elysium | Confirming their URLs (they couldn't be reached from here) | Fill `explorer` in `web/src/chains.ts`. Until then the app shows transaction hashes without links. Base's (basescan.org) is set. |

## 3. Not built yet (product)

| # | What | Why it's open | Notes |
|---|---|---|---|
| 3.1 | **Zaps on Base and Elysium** | **Built for Robinhood (USDG), with all 20 stocks.** Base needs its USDC pools scanned (B20 tokens likely trade on Uniswap v4, which the router now supports). | On Robinhood the router buys and sells through each stock's two deepest USDG pools: Uniswap v3, Aerodrome, Ramses, and hookless Uniswap v4 (SPY, MSTR, COIN, PLTR, AMD and TSM go through v4). Measured on a fork: about **0.9% all-in to buy** and **0.7% to sell**, flat from $10 to $10,000. Above $5k the app also tries splitting across the two pools and keeps the better quote. |
| 3.1a | **v4 pools with hooks** | Hooks can run any code around a swap | Skipped on purpose. Only hookless v4 pools are used. |
| 3.2 | **Buying on Elysium** | **Built as the fill desk** (`FillDesk`, PR "Balanced baskets and HYPE"): pay in HYPE or USDC, a filler delivers the stocks in kind, checked at the price adapter, cancellable until filled. Needs a filler with stock inventory on Elysium. | Deploy with `WHYPE=0x… USDC=0x… npm run elysium:deploy`, then run `npm run fill:keeper`. The guided buy (`docs/CHAINS.md`) remains the way to drop the filler later. |
| 3.3 | **Funding League: built, waiting on your numbers and legal** | Spec step 3 is built: the `FundingLeague` contract, the scoring engine and the keeper. It deploys with the rest and is rehearsed end to end on a Robinhood fork, with the app wired to it (stake, claim, unstake, live table). | Defaults from the spec: **0.14% a week funding**, a 10% take (5% protocol, 5% season), 5% to creators, eligibility at max($500, 1% of all staked), at least 4 baskets. Still yours to decide (SPEC §9.6–9.7): the funding rate and the stake floor (both constructor values, so set them before deploying), season prizes, and legal advice on running a contest. The **keeper must run each Monday** after 14:00 UTC: `KEEPER_KEY=0x… npm run league:keeper robinhood`. If it doesn't run within 3 days, anyone can void the round, and void rounds cost stakers nothing. |
| 3.4 | **Rebalancer baskets** | Needs an on-chain price trusted for trading, not just for the seed check (SPEC §9.1) | `factory.rebalancerLive` stays false; every basket is a Rider. |
| 3.5 | **Hearth (leverage)** and the roadmap after it | Spec steps 5–6 | Not started, by design: stocks first. |
| 3.6 | **SPCXD issuer** | Its deployer (`0xc96f…`) isn't a known issuer | Verify who backs it before seeding baskets with it. It's the deepest SpaceX book on Hyperliquid. |
| 3.7 | **Exit liquidity on Elysium** | Redeeming gives Elysium tokens; selling them on Hyperliquid means bridging back through a ~24-hour challenge | An Elysium DEX pool per listed stock would let holders sell at once. |

## 3b. New rules not yet in SPEC.md (added 28 Nov, at your request)

- **A thesis per basket.** Every basket carries its creator's thesis (40–1,000 bytes), written into the basket's contract at creation and never editable. It replaces the short description. Basket pages show it as a pull quote.
- **A fair cap on variations.** At most **5 live baskets per set of stocks**, each at least 10% apart in weights. Each extra one needs **double the seed**: $10, $20, $40, $80, $160, which makes squatting a popular set expensive. A basket emptied by its creator stops counting, so its slot and weights free up. The builder shows how many variations exist and the seed the next one needs.
- SPEC §3.1 still says "no near-clones" without these numbers. I left the spec alone (your rule); say if you want it updated.

## 4. In the app

| # | What | State |
|---|---|---|
| 4.1 | **History of the token's own market price** (token vs NAV) | Needs the basket token to trade somewhere, plus an indexer or subgraph for its trades | **NAV history is real now on Robinhood and Base.** A Rider's holdings per share never change, so its NAV at each day's close is those holdings × the Chainlink feed's closing prices, read from the feed's own rounds (prices.ts, one batched read, about 1.5 s). Live baskets show it as a 30-day chart. Elysium has no feeds yet, so it keeps demo charts. |
| 4.2 | **24h change and stock charts** | **Real on Robinhood and Base:** live from the feeds, and "24h" compares with the last update a day or more before (across weekends and holidays) | Demo on Elysium until its precompile is live. Demo baskets in preview still use demo history. |
| 4.3 | **Holders and creator handles** | Need an indexer (holders) and a naming service (handles). Live baskets show the creator's address. |
| 4.4 | **Wallets** | Browser wallets (EIP-6963: Rabby, MetaMask, Coinbase Wallet, …) and any `window.ethereum`. **WalletConnect (phone wallets) needs a WalletConnect project ID**, which is yours to create. |
| 4.5 | **US persons** | A line in the footer and the connect modal. No geoblock or attestation (SPEC §9.5, legal). |
| 4.6 | **Landing page, basket tokens and logo** | You said you'd design these. The current ones are placeholders. |

## 5. How it was checked (27 Nov)

- **Contracts:** `npm test`, 59 passing.
- **Elysium:** `npm run elysium:rehearse` on a fork of Elysium mainnet passes: deploy, a price push, then a real four-stock basket created, minted and redeemed.
- **Robinhood:** `npm run robinhood:rehearse` passes the same way. All 20 stocks are priced and routed (17 with two pools, v3 and v4). Real USDG zaps of $10, $1,000 and $10,000 go in and out through the real pools, and a basket is created from $25 of USDG. `npm run test:fork` runs the same zaps, SPY through Uniswap v4, as a Solidity fork test.
- **Local forks:** Robinhood Chain is an Arbitrum chain, and Aerodrome's pools call the ArbSys precompile, which a local fork can't run. The rehearsals stand in `MockArbSys` at `0x…64`; the real chain has the real one.
- **Base:** the deploy rehearsal priced all 12 stocks; `npm run probe:base` passes live.
- **Web, end to end on Robinhood (28 Nov):** the same test on the Robinhood fork buys with $50 USDG, sells 2 shares for USDG, mints and redeems in kind, and creates a basket with a $12 USDG seed. It passes.
- **Web, end to end:** `web/e2e/fork.e2e.mjs` runs the built app against the Elysium fork with a test wallet announced over EIP-6963. It passes:
  1. Lists the basket read from the chain.
  2. Connects through the modal.
  3. Mints 1 share (with approvals), then redeems it.
  4. Creates a new basket in the builder.
- **Web, preview:** all three chains render with their own stocks and no page errors.

## 6. Added 28 Nov

- **Base zaps:** buy, sell and create with USDC through Aerodrome's concentrated pools (all 12 Base stocks). Checked live on Base mainnet in one read-only call (`npm run probe:base-zap`): a basket made from $100 of USDC; a $1,000 round trip costs 0.74%.
- **Portfolio page:** your baskets, their value now and over 24h, your dollar balance, and Claim for stocks set aside while paused.
- **Funding League:** see 3.3.
- **Deploy order on Robinhood:** `npm run robinhood:deploy` deploys the factory, the price adapter, the ZapRouter and the League, about 66 transactions in all. Set `KEEPER`, `SEASON` and `FEE_TO`, or they default to the deployer and owner.
- **Security pass (28 Nov):** two fixes to the new contracts. (1) Someone could fill the League's 200 slots with dust stakes in junk baskets: stakes now need at least 1 share (`minStake`, owner-set), and anyone can `prune` a basket that has nothing left to settle. (2) Creating and emptying baskets over and over could grow the factory's per-stock-set list without limit, making new baskets of that set ever costlier to create: emptied baskets now drop out of the list whenever it's checked. **An outside audit is still a must before real money**, especially for the ZapRouter, which handles user funds mid-transaction, and the FundingLeague's accounting.
