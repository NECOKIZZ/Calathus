# What's open

Status on 27 Nov 2026. **Done:** baskets (create, mint, redeem in kind) on all three chains, from the contracts through the web app, rehearsed on local forks of each chain's mainnet. **Open:** everything below. Each item says what it blocks and who has to act.

## 1. Needs the owner (you)

| # | What | Blocks | How |
|---|---|---|---|
| 1.1 | **Deploy to Elysium** | Elysium going live | `DEPLOYER_KEY=0x… KEEPER=0x… OWNER=0x… npm run elysium:deploy`. The deployer needs HYPE for about 25 transactions. |
| 1.2 | **Run the Elysium price keeper** | Creating baskets on Elysium until Kinetiq's upgrade | `KEEPER_KEY=0x… npm run elysium:keeper`, on a machine that stays up, with a little HYPE. Prices expire after 5 minutes, so if the keeper stops, new baskets stop (existing ones keep minting and redeeming). |
| 1.3 | **Deploy to Robinhood Chain** | Robinhood going live | `DEPLOYER_KEY=0x… OWNER=0x… npm run robinhood:deploy`. About 42 transactions, ETH for gas. |
| 1.4 | **Deploy to Base** | Base going live | `DEPLOYER_KEY=0x… OWNER=0x… npm run base:deploy`. About 26 transactions, ETH for gas. |
| 1.5 | **Commit each `deployments/<chain>.json`** and rebuild the site | The site switching that chain from preview to live | The deploy writes the file. The web build reads it, and the chain's "preview" bar disappears. |
| 1.6 | **Seed the house baskets** | Something to mint on day one | Create them in the app with stocks from your wallet, at least $10 each. Elysium's: NVDA/SPY/QQQ/TSLA ("Core Four"), Big Tech, Big Seven, Memory. |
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
| 3.1 | **ZapRouter: buy and sell baskets with dollars** (Robinhood, Base) | Spec step 2; deprioritised earlier | USDG/USDC in → swaps to each stock → mint in kind with what was actually bought; and the reverse. Needs the swap routes (Uniswap v4 pools on Base, DEX pools on Robinhood) and a minimum-out from the user. Until then the app mints and redeems **in kind**: you need the stocks themselves. |
| 3.2 | **Buying on Elysium through ElysiumCoreWriter** | Its orders execute on the user's own Hyperliquid account, and the agent can't withdraw or transfer, so bought stocks can't flow into a basket in one step | Options in `docs/CHAINS.md` → Elysium → "Still to do". My pick is a guided buy: we buy on the user's account, the user signs one transfer to Elysium, and the basket mints when the stocks arrive. **Needs your decision.** |
| 3.3 | **Funding League contract** (`FundingLeague`) and its keeper engine | Spec step 3 | The League page, the pot and the standings are **demo data** on every chain. The funding rate, minimum stake and creator share are still open (SPEC §9.7). Legal review first (SPEC §9.6). |
| 3.4 | **Rebalancer baskets** | Needs an on-chain price trusted for trading, not just for the seed check (SPEC §9.1) | `factory.rebalancerLive` stays false; every basket is a Rider. |
| 3.5 | **Hearth (leverage)** and the roadmap after it | Spec steps 5–6 | Not started, by design: stocks first. |
| 3.6 | **SPCXD issuer** | Its deployer (`0xc96f…`) isn't a known issuer | Verify who backs it before seeding baskets with it. It's the deepest SpaceX book on Hyperliquid. |
| 3.7 | **Exit liquidity on Elysium** | Redeeming gives Elysium tokens; selling them on Hyperliquid means bridging back through a ~24-hour challenge | An Elysium DEX pool per listed stock would let holders sell at once. |

## 4. In the app

| # | What | State |
|---|---|---|
| 4.1 | **Price history and the token-versus-NAV chart** | Demo series in preview. A live basket shows what one share holds right now, read from the chain, and says that history starts later. Real history needs an indexer (events → daily NAV) or a subgraph. |
| 4.2 | **24h change on stocks** | Demo numbers. Prices are real, from the latest market scan (`npm run markets`), and baked into the build. For live prices in the browser, read the adapter or an API on load. |
| 4.3 | **Holders, "in League", creator handles** | Need an indexer (holders) and the League (3.3). Live baskets hide them rather than show zeros. |
| 4.4 | **Wallets** | Browser wallets (EIP-6963: Rabby, MetaMask, Coinbase Wallet, …) and any `window.ethereum`. **WalletConnect (phone wallets) needs a WalletConnect project ID**, which is yours to create. |
| 4.5 | **US persons** | A line in the footer and the connect modal. No geoblock or attestation (SPEC §9.5, legal). |
| 4.6 | **Landing page, basket tokens and logo** | You said you'd design these. The current ones are placeholders. |

## 5. How it was checked (27 Nov)

- **Contracts:** `npm test`, 59 passing.
- **Elysium:** `npm run elysium:rehearse` on a fork of Elysium mainnet passes: deploy, a price push, then a real four-stock basket created, minted and redeemed.
- **Robinhood:** `npm run robinhood:rehearse` passes the same way. All 20 stocks priced.
- **Base:** the deploy rehearsal priced all 12 stocks; `npm run probe:base` passes live.
- **Web, end to end:** `web/e2e/fork.e2e.mjs` runs the built app against the Elysium fork with a test wallet announced over EIP-6963. It passes:
  1. Lists the basket read from the chain.
  2. Connects through the modal.
  3. Mints 1 share (with approvals), then redeems it.
  4. Creates a new basket in the builder.
- **Web, preview:** all three chains render with their own stocks and no page errors.
