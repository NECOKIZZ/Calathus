# Calathus as it is (17 December 2026)

Facts from the repo `NECOKIZZ/Calathus` (main at merge commit `bb29b07`, 16 Dec 2026), its specs, and the builder's research docs. Re-check anything here against the repo before you post it: this file ages.

## The name

In Greek art the *kalathos* is a basket: Persephone's flower basket, carried in Demeter's procession. Calathus is "baskets of stocks". The name is good: short, ownable, with a story. Keep it.

## What it is, in one line each

- **Today's site line:** "The market, by the basket." (hero of the web app)
- **What it does:** lets people hold a basket of stocks as one token, on-chain, priced from Hyperliquid.
- **What's new in the core:** inverse stock tokens. iNVDA goes up when NVIDIA goes down, by the same percentage each day, backed by USDC and a short NVIDIA perp on Hyperliquid in an account that belongs to iNVDA alone.

## The core (docs/SPEC.md, v0.1, 16 Dec 2026)

1. **Normal stock tokens** already exist on Hyperliquid spot (EQNVDA, wNVDAx and so on). Calathus doesn't make them. Holding one is 1x long.
2. **Inverse tokens** are Calathus's own: −1x of one stock, one per stock, rebalanced on a leverage band of 0.90x to 1.11x (about a 5% move), reset daily at 21:00 UTC, with a breaker at 1.5x or a stale price. Each inverse token's contract lives on HyperEVM and owns its own Hyperliquid account; no trading key exists.
3. **Baskets** hold 3 to 10 tokens, any mix of normal and inverse tokens. A **Rider** never trades (weights drift); a **Rebalancer** trades back to its weights.
4. **Seeding:** every new inverse token and basket starts empty. People commit until the seed target ($100 minimum) fills, then everyone gets tokens at one price. If it never fills in 7 days, everyone is refunded.
5. **Pricing:** from Hyperliquid through Elysium's precompile.
6. **Fees, all in USDC:** seed fee 1%, zap fee 0.20%, creator fee 0% to 1%, exit fee 0.1% on inverse tokens plus a low-cash fee, 10% performance fee on Rebalancer baskets only. Mint and in-kind redeem are free.
7. **No leverage in the core.** Bounce Tech already runs leveraged stock tokens on Hyperliquid; a basket could hold theirs later.
8. **Launch:** Elysium first; Robinhood Chain later.

Reference designs the spec copies openly: **Bounce Tech** (rebalancing on a band) and **LiquidV** (seeding, mint and redeem at NAV, a redeem queue). Credit them when you explain the design. It reads as confident, not derivative.

## Built on it (docs/PRIMITIVES.md, v0.1)

Kept: the **yield basket** (half spot, half its own inverse tokens, earning funding), **templates** (pair, inverse basket, hedge, beat-the-market), the **Funding League** scored on chain, **managed baskets**, and a **price feed** for other apps. Later: Bounce tokens in baskets, Hearth leverage, a knockout cup and others. Dropped: Ember, prediction markets, points and more.

## What is actually built (README, OPEN.md)

| Built and tested | Not built yet |
|---|---|
| `BasketFactory`, `BasketVault` (Rider), in-kind mint and redeem; tested on real stock tokens via forks of Robinhood Chain and BNB Chain, and a read-only probe on Base | Inverse tokens (the new core) |
| `ChainlinkPriceAdapter`, `HyperCorePriceAdapter` with a pluggable reader (moving to Elysium's precompile is one `setReader` call) | The Elysium precompile reader (waits on Kinetiq's published interface) |
| `ZapRouter` (USDG/USDC in and out) | Rebalancer baskets, seeding, the keeper for inverse tokens |
| `FundingLeague` contract and scoring engine, rehearsed on a Robinhood fork | Deployments: nothing is deployed on any mainnet. Deploys need the builder's keys |
| A web app (Vite + React) with home, markets, stocks, league, portfolio, create and basket pages | CI: the repo has no GitHub Actions |
| Solidity tests in 7 unit files (79 test functions counted on 17 Dec; the README still says 34) plus 3 fork test files and a league engine test | An audit |

The README's status table and "Not yet" list predate the 16 Dec core spec in places. Treat the spec as the plan and the code as the truth.

## The landing page

The web app's home page is the landing page (`web/src/pages/Home.tsx`). Hero: **"The market, by the basket."** then "Tokenized stock baskets. Build one, hold one, redeem it any time." with a fan of stock cards over a woven-basket photo. It doesn't mention inverse tokens or Elysium yet. A one-file preview can be built with `npm run build:single` in `web/` (the builder has one: `calathus-landing/calathus-preview.html` in the project files).

## Brand (approved 19 Dec 2026; full rules in `brand-identity`)

- Colours: forest `#123e2b` is the room, lime `#d2e39a` the one accent on night, paper `#f3efe4` carries the words, night `#07120c` for dark backgrounds, ink `#0b0c0e` on paper. Mark: one bowl in three bands, lime rim. Tagline: "The market, by the basket". Background: a warm forest-and-lime aurora. Inverse tokens keep the plain i prefix (iNVDA).
- A restyle of the web app to this brand was prepared on 19 Dec (local branch `brand/aurora`: colours, mark, wordmark; the landing hero keeps the basket photo and the stock cards); check the repo for whether it was pushed before you describe the site.
- Type: PP Editorial New for display (not licensed yet; Instrument Serif stands in), Inter for text, JetBrains Mono for labels and numbers. Archivo Black appears once.
- Feel: "arranged like Montra": sharp 2px corners, hairlines instead of boxes, metal buttons lit from the top edge, tiny mono labels, an editorial serif for big words.
- Stock cards are tinted with each company's own brand colour (Tesla red, NVIDIA green).

## Elysium and the hackathon

- **Elysium** is Kinetiq's chain for the Hyperliquid ecosystem ("Accelerating Hyperliquid by @Kinetiq_xyz"). Mainnet went live on 9 Nov 2026. Its precompiles let contracts read Hyperliquid's prices, books, balances and positions; a planned ElysiumCoreWriter turns a contract's request into an order on a user's own account.
- **The Elysium Precompiles Hackathon:** over $100,000 in prizes and over $500,000 in developer benefits. Registration closes 21 Jan 2027 and building starts then; submissions due 4 Feb 2027; winners 15 Feb 2027. Teams build, deploy and demo apps that talk to Hyperliquid through Elysium's precompiles. Supporters named include Kinetiq, Alchemy, Quicknode, Uniswap, CoinGecko, Zerion and Cantina; Quicknode and Codex (Gold) and Novora (Silver) were announced as sponsors on 16 and 17 Dec. Source: Lookonchain's summary and @Enter_Elysium's posts, read 17 Dec. Tracks and judging criteria weren't in what was read.
- An earlier hackathon plan (15 Dec, "dividend dollar, League and perp baskets") is superseded by the 16 Dec core spec. Use it only for background.

## Open questions that decide the build (SPEC §11)

1. Can a basket on Elysium read a HyperEVM inverse token's account through Kinetiq's market-data precompile? If not, baskets holding inverse tokens live on HyperEVM too.
2. Does HyperEVM's read precompile return positions and margin on the builder dexes (xyz, io, para) where stock perps trade?
3. Can the precompile read funding owed?
4. How long does Kinetiq's bridge take from Elysium back to HyperEVM on mainnet?
5. Which price values a basket at night, when spot stock tokens are thin?
6–10. Zap fee level, a backup keeper, spot depth, SpaceX, the deposit asset.

These are good public content too: "here's what we don't know yet and how we'll find out" is an honest builder post.

## Numbers you can quote (with their source)

- Simulation, 26 days, 10 buyers × $1,000: fees $44.50 to treasury, $40.18 to creators; Tesla's +18% hour caused three rebalances and leverage never went above 1.12x (SPEC §12; a simulation, say so).
- EQNVDA on 16 Dec: about $3,900 a day of volume, 0.23% spread, about $13,700 of bids within 0.5% (SPEC §11.8). Old by the time you read this; re-check.

## People and accounts

- The builder: GitHub `NECOKIZZ`. They also build Cloak (a privacy project on Elysium) and are stretched thin; that's why you exist.
- Related projects to watch and credit: Hyperliquid (@HyperliquidX), Elysium (@Enter_Elysium), Kinetiq (@Kinetiq_xyz), trade.xyz (@tradexyz, the biggest stock-perp dex on Hyperliquid), Bounce Tech, LiquidV, Ported, Hyperdash. Confirm each handle before you tag it.
