# Calathus core spec v0.1

**Version:** 0.1, 16 Dec 2026. **Spec 1 of 2.** What is built on the core is in [`PRIMITIVES.md`](PRIMITIVES.md).

The main core only: normal stock tokens (1x long), inverse tokens (1x short), baskets, seeding, pricing and rebalancing. There are no leveraged tokens in the core. The Funding League, Hearth, the yield basket and the rest are in [`PRIMITIVES.md`](PRIMITIVES.md). This file replaces the earlier Asphodel v1 draft of SPEC.md (commit 81e9c36), which covered baskets on Robinhood Chain and Base; that version stays in git history. Section references like “old §11” in either spec mean that version.

**Where it launches:** Elysium first, with each inverse token’s account on HyperEVM (§6). Robinhood Chain comes later, once the Elysium launch shows what works; the earlier Robinhood Chain and Base design is in git history (commit 81e9c36).

## Two reference designs

The core copies two teams already live on Hyperliquid, and nothing else.

|  | Bounce Tech | LiquidV |
| --- | --- | --- |
| What they run | Leveraged and inverse tokens on Hyperliquid perps, stocks included | Seeded tokens backed by a live position, with mint and redeem at NAV |
| What we take | Rebalancing on a leverage band only, checked all the time; one perp position per token; a trade-only key that can’t withdraw | Seeding (commit, seed, everyone in at one price, refund if it never fills); mint at NAV after seed; a redeem queue when cash is short; a breaker on leverage or tracking error |
| What we leave | The 2% yearly fee and the 0.3% exit fee | The 1% curve fee, the conviction reward and HYPE as the seed asset |

**Leverage later.** Leverage stays out of the core. If Calathus wants it later, Bounce Tech already runs leveraged stock tokens on Hyperliquid (NVIDIA, Tesla, the S&P 500 and others), so a basket could hold theirs instead of us building our own. That would need its own review.

## 1. The core in plain words

Calathus lets people hold a basket of stocks as one token.

1. **Normal stock tokens** already exist on Hyperliquid (EQNVDA, NVDAX and so on). Calathus doesn’t make them. Holding one is holding the stock: 1x long, never rebalanced.
2. **Inverse tokens** are Calathus’s own. iNVDA goes up when NVIDIA goes down, by the same percentage each day. Behind it sit USDC and a short NVIDIA perp on Hyperliquid, in an account that belongs to iNVDA alone. Trade-only agent keys, approved by iNVDA’s contract, keep the short at −1x; they can trade but never withdraw (§6).
3. **Baskets** hold any mix of normal stock tokens and inverse tokens, for example 50% NVDA, 30% MSFT, 20% iTSLA. A basket is either a **Rider** (weights drift with prices, never trades) or a **Rebalancer** (trades back to its weights when they drift).
4. **Seeding:** every new inverse token and every new basket starts empty. People commit money until it reaches its seed target. Then it buys what it needs and everyone gets tokens at the same price. If it never fills, everyone is refunded.
5. **Pricing:** every price and every NAV is read from Hyperliquid through Elysium’s precompile.

So inverse tokens are tokenized first, on their own, and only then can a basket hold them.

## 2. What can go in

### 2.1 Normal stock tokens

Allowlisted spot stock tokens with real bids: today NVIDIA, Micron, SK hynix, Alphabet, Meta, Tesla, Apple, Amazon, Microsoft, the S&P 500 fund and the Nasdaq-100 fund (SpaceX needs a pre-IPO decision). Pre-IPO tokens, leveraged ETFs and tokens that don’t trade stay banned.

### 2.2 Which stocks get an inverse token

A stock gets one only if its perp:

- is on an active dex (xyz, io or para today);
- is readable through the precompile;
- has enough depth: proposed open interest of at least $5M and daily volume of at least $1M;
- isn’t pre-IPO, a leveraged ETF or a commodity.

At today’s numbers that covers NVIDIA, Micron, SK hynix, Alphabet, Meta, Tesla, Apple, Amazon and Microsoft at least, plus the SP500 and XYZ100 index perps. One inverse token per stock, never two.

## 3. Inverse tokens

### 3.1 What it holds

- USDC margin and one short perp, sized so the short equals the token’s value (−1x).
- Its own Hyperliquid account, owned by the token’s contract on HyperEVM and used by nothing else (§6).
- **Cash on hand:** about 10% of the token’s value kept as plain USDC, not used as margin, so a seller can be paid at once. LiquidV calls this idle cash.

### 3.2 NAV

NAV per token = (USDC on HyperEVM + USDC bridging between the chains + HyperCore spot USDC + perp account value) ÷ supply. This is Bounce’s formula (`LeveragedToken.totalAssets` and `HyperliquidHandler`), except that Bounce counts a bridge to Core only in the L1 block it was sent, and Calathus counts a bridge either way until it lands (below).

USDC on HyperEVM is the contract’s real balance minus seed money still waiting for its seed. Perp account value (accountValue for the token’s perp dex) already nets unrealised PnL and settled funding, so funding is never subtracted again and position notional is never added; like Bounce, it is floored at zero. Every money move (bridge in, bridge out, spot to perp, perp to spot) freezes mint, instant sale and the queue for 5 seconds and 20 L1 blocks, Bounce’s `_freeze`, because reads can lag the move by a block. A bridge between the chains can take longer than that: Hyperliquid doesn’t promise when one lands, and the 19 Dec simulation (3% of bridges taking about two minutes) showed NAV reading up to 20% low once the fixed freeze ended, which let a buyer mint cheap. So a bridge also keeps the token frozen until the money shows up on the other side, and NAV counts it while it travels: to Core, what spot hasn’t received yet; to HyperEVM, what has left spot and not reached idle cash yet. One bridge at a time, and no money move while one is in flight, so the balances it is checked against move only because of it. A gift to either balance can only make NAV read low, at the gifter’s cost, and never lifts the freeze on its own: a bridge back to HyperEVM counts as landed only when idle cash has risen and spot has been debited, so a gift to idle cash before Core debits spot cannot price a mint off both. Asking to bridge back more than spot holds reverts on HyperEVM instead of failing silently on Core. A bridge back that Core dropped is noticed on its own after a two-minute wait (a slow bridge may not have debited spot before then): if spot still holds what it held before the send and idle cash has not risen by the full amount, nothing left, so the token unfreezes and stops counting it in transit (Core reports nothing when it drops an action, on Bounce and LiquidV alike). A bridge still not landed after an hour can be written off by the guardian, and the runner alerts at 30 minutes. Bounce has the same 5-second freeze and the same gap; this closes it. Checking arrival on balances is not the earlier design’s arrival proofs: nothing here proves a transfer, it only waits until the balances agree. Buyers are not turned away while it waits: `mintOrQueue` queues a buy during a transfer and fills it at the NAV after the money lands (forward pricing, `processMints`), and sales already queue through `redeemUpTo`. How often this happens, and the LiquidV way (no wait, living with the gap) as the alternative, are in `docs/TRANSIT.md`.

Read every block from the account through the precompile. Each reading carries HyperCore’s block time; a reading older than the limit is refused, and instant mints and sales pause until a fresh one arrives. Queuing a sale still works, frozen or stale.

### 3.3 Mint and redeem

Selling is copied from LiquidV’s Price and backing and Fees pages (read 16 Dec 2026).

- **Mint:** tokens are issued at NAV with a minimum-shares argument (Bounce and LiquidV both do this). A 0.05% trade-cost charge is kept inside the token on every mint to cover the hedge trade it causes; it is not revenue. The USDC lands as cash on HyperEVM and the agents bridge it and grow the short. To stop a large mint leaving holders under-hedged, a mint reverts if cash the short doesn’t cover yet would pass 50% of NAV or $2,500, whichever is larger. Mints also pause on their own if the agents haven’t recorded an at-1x checkpoint for 26 hours (§3.4); LiquidV pauses buys on a missed keeper heartbeat the same way.
- **Sell:** a sale is paid at once from cash on hand above what the queue is owed, at NAV with a minimum-payout argument, minus the exit fee and the same 0.05% trade-cost charge kept in the token. The agents then cut the short and refill cash toward the 10% target.
- **Exit fee:** 0.1% on every sale, to the treasury. On top, a low-cash fee from 0% to 1%: 0% while cash on hand after the sale is still at least half its target (5% of NAV), rising in a straight line to 1% as the sale takes it from there to empty. Until 20 Dec it started at the full target, and in the simulated weeks 78% to 82% of sales paid some fee for a cushion that was only ever topped up to 10%; LiquidV charges it only “when short of free cash”, and Bounce has no such fee (a flat exit fee to the treasury). The whole low-cash fee stays in the token for the holders who remain (owner’s choice, 20 Dec 2026; until then the part above 0.5% of the sale went to the treasury). The quote shows the fee before the seller signs.
- **Quick-resale charge:** a holder's recent shares are "fresh" until 15 minutes after the last fresh shares they received (bought, or sent to them while fresh). Selling fresh shares at once costs 0.25% more on those shares only, kept in the token for the holders who stay: a buy-and-sell that quick mostly profits from a price move the agents haven't hedged yet, and that profit comes out of the other holders. In the 20 Dec 2026 simulated week, a trader who knew the next minute's price made $61 on $1,000 once the low-cash fee became rare. The token counts each holder's fresh shares, not just a time: shares leaving an address count as fresh first, and fresh shares stay fresh when moved, so sending them to a new address doesn't skip the charge, while a transfer of zero or old shares passes nothing on, and shares a holder already had for 15 minutes never become fresh again (the 20 Dec review of the first version found a zero-value transfer could restart a holder's whole clock for free). Known limit, accepted by the owner on 20 Dec 2026: fresh shares arriving restart the receiver's 15 minutes for the fresh shares it already holds, so someone who sends a holder a tiny amount of fresh shares just before the window ends keeps the holder's recent shares fresh longer. Old shares are never caught, the most the holder pays is the 0.25% on those recent shares, and the sender gains nothing and pays a network fee each time. Tracking every buy on its own clock would close it but does not fit in the contract's remaining size. Fresh shares can't enter the sale queue (`FreshShares`), because the queue pays at once when cash is on hand and would skip the charge; a sale that pays part at once sells the fresh shares first, so only old shares queue. Seed shares are never fresh (minted at a fixed $1 before the first checkpoint). The guardian exempts the zap router (`setQuickExempt`, logged as `QuickExemptSet` and readable through `quickExempt`), so basket exits neither pay it nor pass fresh shares on; `scripts/deploy-inverse.mjs` sets it when given `ZAP_ROUTER`. `quickSharesOf` shows any holder's fresh shares. Neither Bounce nor LiquidV has a holding-period charge: Bounce charges a redemption fee on every sale (owner-set up to 2%, times leverage) and its queue costs more than an instant sale, not less; LiquidV's docs describe only the 0–1% low-cash fee. LiquidV does the same: 0% base, up to 1% when idle cash is low, kept in the vault.
- **Queue:** a sale bigger than cash on hand waits instead of forcing a rushed sale (LiquidV’s `requestRedeem` and `processRedemptions`; Bounce’s `prepareRedeem` and `executeRedemptions`). Entries have a $10 minimum so dust cannot clog it. The agents bring USDC back from HyperCore, and then anyone can call `processRedemptions`, which pays entries from the head at the NAV of that moment, strictly first in, first out, minus the 0.1% exit fee and a 0.05% closing fee kept in the token; no low-cash fee applies, since the seller waited. A seller can cancel until paid. Each call looks at no more than 256 entries, so cancelled entries cannot stall it.
- **Sell what cash covers, queue the rest:** `redeemUpTo` (and `redeemUpToFor`, used by the basket router) pays what cash covers now and queues the remainder. The queued claim belongs to the seller, not the router, so the seller can cancel it. It keeps half the cash target back for sellers who sell outright, so a big sale through `redeemUpTo` pays no low-cash fee: it takes the free cash now and waits in the queue for the rest, settling at what the agents get for it, as LiquidV settles large exits at what its positions close for. If the reading is stale or the token is frozen, the whole amount queues instead of reverting, so a basket sale always exits. A remainder of at least one share queues even under the $10 queue minimum (the seller chose to sell it all, so it is not dust spam); less than one share goes back to the seller. Until 20 Dec any remainder under $10 went back, which left 9 to 14 holders a week with up to a few dollars of tokens they had tried to sell; Bounce's `minTransactionSize` leaves the same kind of leftover.
- **Trades:** the agents trade on HyperCore with their own keys, the way Bounce and LiquidV do. Hyperliquid’s $10 minimum, tick sizes, IOC versus resting orders and netting buys against sales are their job, off chain; the contract checks the result through NAV, leverage and tracking, not order by order.

### 3.4 When it rebalances

How the main issuers do it:

| Issuer | Rule | For a 1x short |
| --- | --- | --- |
| **Bounce Tech** (Hyperliquid, our reference) | A band only, no schedule. Rebalances as soon as leverage touches either edge | HYPE1S: 0.89x to 1.13x, about a 6% move. Stock tokens get tighter bands than crypto |
| **FTX** (closed) | Daily at 00:02 UTC, plus intraday if leverage is 33% over target | HEDGE (−1x): intraday only after about a 30% move |

**Is daily plus a band right?** Daily alone is safe for a −1x token: liquidation takes about a 90% rise in one day. But it’s loose. After a 20% rise, everyone who buys that day gets a 1.5x short, not 1x. Bounce shows a tighter band is cheap and works on Hyperliquid today, so I’d follow it.

**The rule, proposed:**

- **Band (the only trigger):** 0.90x to 1.11x. Leverage leaves it after about a 5% move either way. Checked every block, weekends included, because stock perps trade around the clock.
- **Daily reset:** every day at 21:00 UTC (the US close), weekends included, back to exactly 1.00x. The agents trade, then call `checkpoint()`, which only succeeds with the short within 1% of NAV or within $12, whichever is wider (a $200 token can’t get within 1% with Hyperliquid’s $10 minimum order); after 21:00 UTC it marks the day’s reset done and restarts the tracking stretch. The runner works out when the band or the reset needs a trade from `state()`, `totalAssetsUsd()` and `lastResetDay` (the token dropped its `rebalanceDue`, `leverageBps` and `queuedGrossEstimateUsd` views on 20 Dec 2026 to stay under the 24 KB size limit). A checkpoint that finds a tracking gap past 0.5% trips the breaker and keeps the old checkpoint, so a gap can’t be wiped by checkpointing over it. It costs at most about 0.005% a day and means funding never builds up for more than a day, which keeps the tracking check in §3.5 clean.
- **Hard limit and breaker:** past 1.5x, a stale or reverting reader, a wrong-sign position, non-positive NAV or a tracking gap past 0.5% all trip the breaker; anyone can call the check and it does not revert on the failures it exists for. The breaker pauses mints and keeps sales and the queue open; the agents cut the position back toward 1.0x, and the guardian clears it once leverage is back in the band. The leverage check waits out a freeze, since NAV is mid-move then. 1.5x is reached by a rise of about 20% in one jump, before the band can act.

**What it costs:** after a 5% move the agents trade about 10% of the token’s value. At Hyperliquid’s base taker fee (0.045%) that is about 0.005% of the token’s value per rebalance. Choppy weeks cost more in compounding than in fees.

**What holders should see before buying:** the token tracks −1x of each day’s move, not of the move since they bought. In choppy markets it lags (a +10% day then a −10% day ends about −1%); in trends it gains a little.

### 3.5 Tracking check: does it really move opposite the stock?

An inverse token exists to move against its normal stock token, so every inverse token is checked against it all the time.

**Two ways to decide when to rebalance, and why only one is the trigger.**

- **Leverage band (the trigger):** rebalance when leverage leaves 0.90x to 1.11x (§3.4).
- **Percentage drift (the check):** compare the token’s move with the opposite of the stock’s move.

The second can’t work as a trigger. Between two rebalances the short’s size doesn’t change, so the token moves exactly opposite the stock, percent for percent, from the last rebalance: if NVIDIA rises 4% since then, iNVDA falls 4%, before funding and fees. That’s also why its leverage drifts. So measured from the last rebalance, a token that hasn’t rebalanced for a while still shows no drift, and only the leverage tells you it’s time. Measured over a longer window, the drift is the daily compounding from §3.4, which is expected. What percentage drift is good for is catching real faults, so it’s the monitor.

**What the monitor compares.** From the last rebalance to now:

- the inverse token’s NAV return, and
- minus the stock’s return, from the perp’s mark price (the same price that values the short), and separately from the normal stock token’s spot price (for example EQNVDA).

The tracking gap is the difference. If NVIDIA’s perp rises 4% and iNVDA falls 4%, the gap is 0. A real gap can only come from funding, fees, slippage at the last rebalance, or something wrong.

**How big a normal gap is.** Funding at today’s NVIDIA rate is about 0.05% a day, and a stretch lasts a day at most because of the daily reset. Fees and slippage on a rebalance trade of about 10% of the token’s value come to about 0.01%. The mark price can sit about 0.05% to 0.1% off the oracle. Together, under about 0.2%.

**Limits, proposed:**

| Check, from the last rebalance | Against | Warning | Breaker |
| --- | --- | --- | --- |
| Inverse token vs stock | Perp mark price | 0.25% | 0.5% |
| Inverse token vs stock | Normal spot token | 1.5% | None, warning only |

Why these numbers: 0.25% sits just above the roughly 0.2% that funding, fees and price noise can explain, so a warning means something unusual. 0.5% is double that, which only happens if a fill went badly, a price was stale, funding spiked or the account holds the wrong position. The spot-token check only warns, because a thin spot book can drift from the perp, more so at weekends, without anything being wrong with the inverse token.

**What happens.**

- After each rebalance, daily reset, queue funding or breaker cut fills (not when the order is placed, and not on ordinary mint/sale trade flushes) the contract records the mark price, the spot price and the NAV. That record is the new starting point for the check.
- Fees kept inside the token since the checkpoint are excluded from the token’s return, so the 0.05% trade-cost and closing charges and the kept low-cash fee cannot trip the tracking breaker. They are counted per share, not in dollars: holders who sell later take their part of them, and a dollar total overstated what was left, drove the gap negative as holders left and tripped the breaker 14 to 17 times a week in the 19 Dec 2026 week simulation with nothing wrong.
- Anyone can call `checkTracking()` at any time. Past the warning limit it emits a warning event. Past the breaker limit it trips the breaker (§3.4): the position is brought back, mints pause, redeems stay open.
- The spot-token check warns only, never trips the breaker, and runs on US trading days only.

**What the app shows, kept apart.**

- **Tracking gap since the last rebalance:** should sit near 0. This is the health number.
- **Since you bought, versus the opposite of the stock’s move:** this gap grows with daily compounding and is expected, not an error. The page explains it next to the number, for example: NVIDIA −10% then +10% over two days, iNVDA −1%, not 0%.
- **Since you bought, versus the chained −1x of each stretch:** should sit near 0 after funding and fees. This is the one to look at over weeks.

### 3.6 Buying late

Every buy after seed mints at the current NAV, exactly as LiquidV does after seed. So a late buyer gets the same exposure as everyone else from the moment they buy, and none of the gains or losses from before.

**An inverse token.**

|  | NVIDIA | iNVDA NAV | Early holder (bought at seed) | Late buyer |
| --- | --- | --- | --- | --- |
| Seed | $100 | $1.00 | Buys 100 for $100 | — |
| NVIDIA falls 10% | $90 | $1.10 | Worth $110, up 10% | Buys 100 for $110 |
| NVIDIA rises 5% | $94.50 | $1.045 | Worth $104.50, up 4.5% overall | Worth $104.50, down 5% |

When the late buyer’s $110 comes in, the agents add $110 to the short, so the token stays at −1x. The earlier 10% gain stays with the early holder. Both get the same −5% from the last move.

**A basket (Rider).**

|  | NVDA | MSFT | Basket holds | Shares | NAV per share |
| --- | --- | --- | --- | --- | --- |
| Seed | $100 | $400 | 5 NVDA + 1.25 MSFT ($500 + $500) | 1,000 | $1.00 |
| NVIDIA rises 50% | $150 | $400 | Same tokens, now $750 + $500, so 60/40 | 1,000 | $1.25 |
| Late buyer zaps $125 |  |  | Router buys 0.5 NVDA ($75) and 0.125 MSFT ($50), the basket’s current 60/40 mix | 1,100 | $1.25 |
| NVIDIA falls back to $100 | $100 | $400 | 5.5 NVDA + 1.375 MSFT ($550 + $550) | 1,100 | $1.00 |

The late buyer paid $1.25 a share and now holds $1.00 a share, down 20%, because 60% of what they bought was NVIDIA and it fell a third. The early holder is back where they started. Nobody’s earlier gain moved to anyone else.

In a Rebalancer, a late buyer’s money buys the target weights instead of the current mix; otherwise it’s the same.

## 4. Baskets

### 4.1 Creating one

As in the current spec: 2 to 10 tokens (2 since 22 Dec 2026, so a stock can sit beside its own iToken), each 5% to 50%, no near-clones, plus a short thesis. Tokens may be normal stock tokens or inverse tokens, but only inverse tokens that are already seeded and live (owner’s decision, 19 Dec 2026). The factory refuses any other (`InverseNotLive`), for every way of creating a basket, and the builder lists only live ones. A basket never seeds an inverse token from its own money: if it did, that slice would sit waiting on another seed, so the basket would hold money that isn’t trading yet. With live legs only, every leg trades from the moment the basket exists. So seeding i tokens comes first, and Calathus seeds most of them itself (§5).

### 4.2 Rider and Rebalancer

|  | Rider | Rebalancer |
| --- | --- | --- |
| After seed | Holds the same quantities forever; weights drift | Trades back to target weights past a threshold (2% to 25%) |
| When | Never trades | US market hours, at most every 6 hours, at most 5% of value per call |
| Price needed | No | Yes, from the precompile |

### 4.3 Two layers of rebalancing

- **Token level:** an inverse token keeps itself at −1x (§3.4), wherever it is held.
- **Basket level:** a Rebalancer keeps its weights. A Rider never does.

They never mix. A Rider basket holding iTSLA never trades, but iTSLA still rebalances its own short underneath, so its price is always a true −1x of Tesla. A Rebalancer holding NVDA and iNVDA trades between them when the weights drift, while iNVDA keeps its own leverage.

### 4.4 Mint and redeem

- **In kind (free):** put in every token in the basket’s proportions, get shares; redeem and get every token back. Free so that anyone can keep the basket’s price close to its value.
- **Zap (after seed):** money in through Relay, the router buys each token, then mints in kind with what it got (§7). It costs a 0.25% basket fee to Calathus plus the creator’s fee (0.25% by default, at most 0.5%) on the way in, and the 0.25% basket fee on the way out. The basket fee is fixed at 0.25% (owner’s decision, 19 Dec 2026): it can be cut at once, and raised again only back to 0.25%, after 72 hours on chain. So a round trip costs 0.75% in fees by default and at most 1%.
- **Inverse legs in a zap:** an inverse-token leg mints at NAV on the way in and redeems at NAV on the way out. No order is placed in either call: the token's trade-only agents adjust the short back to −1x afterwards (§3.2), so a zap never reverts on a busy inverse leg and there is no pending trade obligation. Any part cash cannot cover is queued for the seller. When cash covers the whole leg it redeems in full with no haircut; a remainder of at least one share queues for the seller, and less than that is handed back as inverse shares, never stranded in the router. The leg’s 0.05% trade-cost charge stays inside the inverse token, so the whole 0.25% basket fee goes to Calathus. The basket fee is taken once, on the instant proceeds; the queued remainder is the seller’s claim.
- **Basket buys when an inverse leg is closed:** an inverse leg can’t mint while its mints are paused, its breaker is tripped, it is wound down, or it is frozen for a money move, and `zapIn` reverts then (11% of basket buys in the worst-case 19 Dec simulated week). `zapInOrQueue` buys at once when every leg is open and otherwise holds the dollars in the router’s waiting line (`queuedZapUsd`, the only money the router keeps between transactions). Anyone may `fillQueuedZap` once the legs reopen (`legsOpen`), and `scripts/zap-queue-keeper.mjs` does it every 30 seconds; the fill pays the same fees as `zapIn` and keeps the buyer’s `minShares`, and a fill that would miss it reverts and the buy keeps waiting. The payer can take the dollars back with `cancelQueuedZap` after an hour. The waiting line is not first in, first out: any waiting buy can be filled in any order, a buy whose legs are open fills at once even while earlier buys wait, and the keeper skips buys it cannot fill. A waiting buy also never expires. If it can never fill (its `minShares` is never met, or a leg stays closed), it waits until the payer takes the dollars back with `cancelQueuedZap`; nobody else can refund it, and if the payer never does, the dollars stay in the router. Neither Bounce nor LiquidV has baskets; both block only buys while paused, as here, and `mintOrQueue` is the same idea for a single i token.

## 5. Seeding

For every new inverse token and every new basket, following LiquidV.

- **Open.** Anyone creates it. It starts in Seeding and holds nothing.
- **Commit.** Anyone commits, in one go or many, at least $1 per commitment and at most 256 committers per inverse token, so dust commitments cannot bloat the seed payout loop past the block gas limit and strand a filled seed. Commitments only go in until seed or expiry.
- **Target (basket).** The seed target is the larger of 1 HYPE and $12 ÷ the smallest weight. There is no inverse term, because every inverse leg is already live. It is fixed in USD at basket creation from the HYPE spot price then, so a later HYPE move does not change it. Until a precompile price read exists the owner sets that price on chain with a timestamp, and basket creation reverts while it is unset or older than a day, so the 1-HYPE leg is never silently ignored or priced from a stale number. At HYPE $66.47: five tokens at 20% need $66.47; ten tokens with a 5% smallest weight need $240. Variations of a basket also keep the doubling minimum, and the required seed is whichever is larger.
- **Target (inverse token).** $200, once per inverse token, not per basket (owner’s decision, 19 Dec 2026). Calathus seeds most i tokens itself, starting with iNVDA and iTSLA, and anyone can seed the rest the same way; seeders get no title and no fee, only the tokens. The seed is not spent: the seeder holds inverse tokens and can sell them back. Once an inverse token is live, baskets simply mint into it. A basket cannot hold an inverse token before then (§4.1).
- **When a token shrinks below its seed.** Nothing pauses, as on LiquidV and Bounce. Buys and sales stay open; a hedge change under Hyperliquid’s $10 minimum waits until it adds up (LiquidV: “a position under Hyperliquid’s $10 minimum waits until the vault is big enough to hold it”). What keeps a token from emptying is that its seeder stays in: LiquidV seeds every vault itself, and Bounce buys the first slice of every new token and sends those shares to a dead address. Calathus keeping its own seed in each i token does the same job. A buy floor was considered and dropped: it would block exactly the buys that grow a small token back.
- **Seed.** The seed fee is taken first, at fill. When the target is met, the first short opens once the target is met and shares are priced from the fresh NAV at fill, in proportion to each commitment. Everyone enters at the same price.
- **Seed alone.** A creator can commit the whole target at once; the page shows they hold most of the supply.
- **Expiry.** Proposed 7 days (LiquidV states no deadline), starting at the first commitment rather than at deployment, so a starter token need not be seeded within 7 days of deploying it. After that anyone can trigger refunds, paid in full. If an expiry leaves no commitments, the guardian may reopen the window once.
- **Seed fee.** 1% of each commitment, taken only when the seed fills. For a basket, half goes to its creator and half to the treasury; for an inverse token, all goes to the treasury. No zap fee on top. LiquidV charges 1% on every buy before seed and splits it between its early-backer pot, itself and the trader.
- **No early-backer reward in v1.** LiquidV pays one from a slice of that 1%. Calathus can add it later the same way, from the seed fee.

**Shared basket seeding (`BasketSeeder`).** A basket can be seeded by one person in one go (`createBasket`, or `zapCreate` with dollars) or by several people together:

- **Open.** Whoever opens the seed is the basket’s creator. The basket is checked against every creation rule first (`factory.previewCreate`), and its target is fixed in dollars then. Preview checks the rules at open only; it cannot promise fill-time prices or route liquidity, which the fill’s 98% value check guards. The creator’s opening commitment must be at least 10% of the target, and only that 10% stays locked until the seed fills or is refunded (owner’s rule, 19 Dec 2026); anything the creator opens or adds above that can be taken back.
- **Commit and leave.** Anyone commits dollars, at least $1 each, up to 256 committers. Other committers can take their money back before the seed fills, which frees their place.
- **Fill.** Once the target is met anyone can fill it. The basket’s 1% seed fee is taken, half to the creator and half to the treasury, and the router buys every leg by weight, inverse legs at NAV. The factory prices inverse legs through `InversePriceAdapter`: NAV per share read live from the token (`navPerShareChecked`), usable only when the token is seeded, its Core read is fresh and no money move or bridge is in flight, the way Bounce exposes `exchangeRate` with `isFrozen`; stocks go to the adapter behind it. This works where the basket and the token share a chain (HyperEVM); an Elysium basket still needs the cross-chain read in open question 1. Everyone gets shares in proportion to what they put in. A fill reverts if the seed comes out worth less than 98% of the dollars spent at the factory’s prices, so nobody can fill it at a bad price; a shared seed must arrive worth at least 97% of its target (1% fee plus 2% for prices).
- **Refund.** Deadline means deadline. A fill after the 7 days reverts even if the target was met, and from then on refunds are the only path: everyone, the creator included, takes back exactly what they put in. The same rule binds an inverse token’s seed: `executeSeed` after its deadline reverts, refunds only.
- **In the app.** The basket builder’s Together option opens a shared seed: it reads the target from `previewCreate`, asks for at least 10% of it, and the seed then shows on the Seeding page for others to join. `deploy-chainlink.mjs` deploys the seeder wherever it deploys a zap router; Elysium has no zap router yet, so no shared seeding there until it does.

A shared seed, like every other way of creating a basket, needs every inverse leg live before it opens.

## 6. Accounts: one per inverse token

**Spot stock tokens need no Hyperliquid account.** A basket’s stock tokens sit in the basket’s own contract as ordinary tokens.

This is the design, not a fallback: each inverse token’s contract lives on HyperEVM and owns its own Hyperliquid account.

- **Why HyperEVM.** A HyperEVM contract acts as its own Hyperliquid user through CoreWriter: the contract’s address is the account. It holds its own USDC and moves it between HyperEVM, its spot balance and its perp balance, only ever to itself.
- **Who trades.** The contract approves up to three trade-only API wallets (`setAgent`, CoreWriter’s addApiWallet action, named AGENT_0 to AGENT_2), as Bounce’s `addAgent` does. Hyperliquid lets an API wallet place and cancel orders for the account but never withdraw or transfer out of it. The guardian revokes one in one call. The agents also call the contract’s money moves (`bridgeToCore`, `bridgeToEvm`, `moveToPerp`, `moveToSpot`), which can only move the token’s own USDC between its own balances, and `checkpoint()`.
- **Why not orders from the contract.** The first version placed IOC orders from the contract through CoreWriter and proved each fill on chain. Neither Bounce nor LiquidV does that: both trade through approved agent keys. Orders from a contract land a block later and can fail silently, so the contract had to prove fills, partial fills and transfers itself, and most of the review findings were in that layer. Agents with a trade-only key, plus on-chain NAV, leverage and tracking checks, give the same safety with much less code.
- **Elysium.** Kinetiq’s ElysiumCoreWriter is built for this model: an Elysium contract asks for an order, and a keeper signs it with a trade-only agent that a HyperEVM contract approved on its own account. Kinetiq’s founder described exactly that setup: custody on the HyperEVM contract, which authorizes the agent tied to the Elysium contract; withdrawals through HyperEVM; Elysium deposits come over the canonical bridge to HyperEVM first. So a Kinetiq keeper can take one of the three agent slots later without changing custody. Its callbacks are not atomic, which is fine here because the contract never waits on a fill.
- **Reading it.** On HyperEVM the token reads its own balances, position and prices through HyperEVM’s read precompiles, which are live; the fields follow Bounce’s `HyperliquidHandler` (§11). `HyperCoreAccountReader` is that production reader: one per inverse token, immutable market config with the read index, order asset ID and dex index stored separately, and it reverts if a caller passes the asset ID where the read index belongs. `verifyMarket()` asserts the coin name and size decimals against `perpAssetInfo` at deploy, and for a configured spot pair that `spotInfo` names USDC as the quote token and `tokenInfo` names the configured base token with the configured size decimals. The reader’s constructor cross-checks the asset ID and dex index arithmetically against the read index (on the main dex the asset ID is the read index itself; on a builder dex it is 100000 plus the read index). Baskets on Elysium would read it through Kinetiq’s market-data precompile or the canonical-bridge beacon (open question 1); until that precompile serves data, `ElysiumAccountReaderStub` stands behind the same interface shape and reverts `ElysiumPrecompileNotLive`, so go-live day swaps one adapter file.
- **What the agents can and can’t do.** They can’t take money out. They could trade badly, so the guardrails are on the result: the permissionless 1.5x breaker, the 0.5% tracking breaker, the 26-hour heartbeat that pauses mints, the cap on unhedged cash after a mint, and sales and the queue staying open throughout. An operator could also keep the token frozen by moving money over and over; the guardian revokes such an agent.
- **Moving USDC in and out.** USDC goes to HyperCore through Circle’s CoreDepositWallet (`deposit(amount, spot)`), never by sending it to CoreWriter, which would lose it. It comes back with CoreWriter’s sendAsset action (id 13) to USDC’s system address 0x2000…0000, and moves between spot and the perp dex with the same action sent to the token itself. HyperCore USDC has 8 decimals and HyperEVM USDC 6, so amounts are multiplied by 100. These encodings are hyper-evm-lib’s (MIT, Obsidian Audits) and the tests check the exact bytes.

Why one account per token, not one shared:

|  | One account per token | One shared account |
| --- | --- | --- |
| A bad move or bug on one stock | Can only hurt that token | Can eat the others’ margin under cross margin. Isolated margin limits a liquidation, but which USDC belongs to which token becomes our own bookkeeping |
| Cost to open | About $1 activation each (Hyperliquid’s fee for a new account) | One account |
| Trading fee tier | Each starts at the base tier | One tier for all, slightly cheaper at volume |
| Cash on hand | Each token keeps its own | One shared pot |
| Limit | None: each is its own contract | None |

At our size the costs of separate accounts are small, and they’re the only way to keep the golden rule: one token’s trouble never reaches another’s money.

## 7. Deposits and routing

Users don’t need USDC. Money comes in through **Relay** by default, from any asset on any chain Relay supports.

- **Inverse tokens:** the money arrives as USDC on HyperEVM, at the token’s contract, which moves it to its own Hyperliquid account in seconds.
- **Baskets:** Relay brings the money; the zap router buys the tokens.
- **Relay and Elysium:** Relay announced on X that it is live on Elysium and settles into HYPE, USDC or other Elysium assets, and it has an Elysium bridge page. Its chain list, as far as I could read it, shows HyperEVM and Hyperliquid; I couldn’t see the Elysium entry, and neither page gives a transfer time.
- **Relay’s fees (its docs, 16 Dec):** 0% to bridge the same token, 0.01% for a stablecoin swap, 0.06% for a major token, 0.15% for a minor one, plus $0.02 and gas, plus DEX costs when it swaps.
- **Kinetiq’s own bridge:** HyperEVM is the only source chain. HYPE moves 1:1 both ways; other HyperEVM tokens, such as an inverse token, are locked on HyperEVM and a 1:1 copy is minted on Elysium. Into Elysium is quick. Back to HyperEVM waits out a challenge period that Kinetiq hasn’t published for mainnet: 10 seconds on testnet, and one guide says about 5.5 days, which Kinetiq hasn’t confirmed. No fee is published (Titan Locker guide, 9 Nov 2026).
- **Hyperliquid:** $1 on a new account’s first deposit. HyperEVM to Hyperliquid and back takes seconds.
- Refunds after a failed seed are paid in the settled asset, not the one the user started with.

The deposit asset stays an open choice; Relay is the default route.

## 8. Pricing

- **Stock token:** spot mid from the precompile, checked against its perp’s oracle where one exists, refused if stale or the spread is over 1%.
- **Inverse token:** its NAV (§3.2).
- **Basket:** the sum of each holding’s units times its price.
- Moving from the current keeper-pushed prices to the precompile stays one `setReader` call.

## 9. Agents and the keeper

Each inverse token has up to three approved agents (§6) that keep its short at −1x, bring cash back for the queue and call `checkpoint()`. A separate keeper calls basket-level `rebalance()`, which anyone can call when the contract says it is due. Anyone can also trip an inverse token’s breaker, check its tracking and process its queue. A future agent for the economic side would sit above this keeper and tune its settings within on-chain limits. It isn’t specced here.

The agent-key runner is `runner/` in this repo. It trades through Hyperliquid’s API with a trade-only agent key and touches no precompiles: it keeps HyperEVM cash near 10% of NAV, nets buys against sales into one hedge trade inside the 0.90x–1.11x band, respects the $10 minimum and size steps, resets to 1.00x at 21:00 UTC and checkpoints, and never stacks a money move on a settling one. Dry-run is the default, testnet is the default network, and mainnet needs an explicit confirmation flag on top of turning dry-run off. The key comes from the environment or a secret file, never the repo, and the runner has no withdrawal or transfer-out code path: money moves only through the token contract, to the token itself.

## 10. Revenue

Every fee Calathus charges, adapted from LiquidV’s fee table (read 16 Dec 2026). Calathus has no trader, so the share LiquidV pays its trader goes to the basket’s creator or to the treasury. Fees are taken in USDC, never in a Calathus token.

| Fee | Rate | Who pays | Who gets it | When |
| --- | --- | --- | --- | --- |
| Seed fee | 1% of each commitment | Everyone who commits before seed | Basket: half its creator, half the treasury. Inverse token: the treasury | At seed. Nothing if the seed fails |
| Basket fee | 0.25% each way, fixed; can be cut at once and raised again only back to 0.25%, after a 72-hour on-chain queue | Anyone zapping into or out of a basket after seed | Calathus treasury | Each zap, in and out |
| Inverse trade-cost charge | 0.05% | Anyone minting or instantly selling an inverse token, including through a basket zap | Stays in the inverse token for its holders; not revenue | Each mint and instant sale. Queued sales pay the closing fee instead |
| Closing fee | 0.05%, fixed on chain | Anyone whose queued inverse sale is paid | Stays in the inverse token; not revenue | When the queue entry is paid |
| Creator fee | 0.25% by default, set by the creator anywhere from 0% to 0.5% | Anyone zapping into a basket | The basket’s creator | Each zap in (not on the way out) |
| Exit fee | 0.1% | Anyone selling an inverse token | Treasury | Each sale |
| Low-cash fee | 0% to 1%, rising as cash on hand runs low | Sellers paid at once while cash on hand is low | Stays in the token for the holders who remain, all of it | Sales paid at once |
| Quick-resale charge | 0.25% | Anyone selling at once their recent i token shares, fresh until 15 minutes after the last fresh shares they received (only those shares; seed shares and the zap router are exempt) | Stays in the token for the holders who remain | Instant sales; fresh shares can't be queued until the 15 minutes pass |
| Performance fee | 10% of new gains above the basket’s previous high, on Rebalancer baskets only | A Rebalancer basket, so every holder, through new shares. Rider baskets pay none | Half its creator, half the treasury, released over 30 days | Checked daily at 21:00 UTC |

- **Free:** minting and redeeming a basket in kind (so anyone can keep its price close to its value). Minting an inverse token carries the 0.05% trade-cost charge kept in the token, not a fee to Calathus.
- **No yearly fee.** LiquidV charges none; Bounce charges 2% a year.
- **Paid away, not revenue:** Relay, Hyperliquid’s trading fees (perp 0.045%, spot 0.07%), slippage, $1 activation per account, gas, and the 0.05% tip to whoever calls a basket rebalance that is due.

The performance fee is charged on Rebalancer baskets only (decided 16 Dec). LiquidV charges it because a trader earned the gain. A Rebalancer basket is managed: its weights are traded back on a schedule, so a share of new gains pays for that. A Rider basket has no trader and is never traded back, so its gain is just the stocks rising, and it pays no performance fee.

In the simulation, $10,500 went in and the fees over 26 days came to $44.50 for the treasury and $40.18 for creators (§12.7).

## 11. Open before building

Everything still open on the core. Settled since the last version: an inverse token’s account is owned by its HyperEVM contract (§6), fees are in §10, selling when cash is short follows LiquidV (§3.3), and questions 2 and 3 below were answered on chain on 19 Dec 2026.

1. **Reading the token from Elysium.** Kinetiq’s planned market-data precompile reads balances and positions, but it isn’t live, and nothing published says whether it can read any account or only one registered with an app. Can a basket on Elysium read a HyperEVM token’s account? If not, baskets that hold inverse tokens live on HyperEVM too.
2. **Builder-dex margin (answered on chain, 19 Dec 2026).** Yes: HyperEVM builder-dex positions and margin are readable and reconciled against the Hyperliquid API. Trap: the read index is not the asset ID; the two must not be confused.
3. **Funding (answered, 19 Dec 2026).** Funding owed has no precompile, and none is needed: accountValue already nets settled funding, so NAV must not subtract it again (§3.2). Only the current hour’s unsettled accrual is unreadable, about 0.000625% of notional per hour at the baseline rate.

Built since, still to prove before production: the production reader (`HyperCoreAccountReader`, §6) is written and its scaling is probe-verified read-only against a real builder-dex account on HyperEVM mainnet, reconciled with the Hyperliquid info API (`scripts/account-reader-probe.mjs`); the CoreDepositWallet addresses are verified against hyper-evm-lib’s `HLConstants` for mainnet and testnet (`config/hypercore-addresses.json`); and the agent runner (`runner/`, §9) is written with unit tests, dry-run by default. What remains is a testnet deployment running the full loop with real agent wallets, and an outside security review before real money. `scripts/deploy-inverse.mjs` deploys the i tokens on HyperEVM (testnet by default) from `config/inverse-markets.json`, checking each reader with `verifyMarket()` first. A basket no longer fills a new inverse token itself: baskets hold only live ones (§4.1).
4. **Getting back from Elysium.** Kinetiq hasn’t published how long its bridge takes from Elysium back to HyperEVM on mainnet. If it’s days, someone holding an inverse token on Elysium waits days to cash it out, or sells it on Elysium. And does Relay’s Elysium route carry USDC, and how fast? One small test transfer each way answers both.
5. **Which price values a basket at night.** Spot stock tokens trade around the clock, but thinly (about $3,900 a day on EQNVDA on 16 Dec), and their issuers only create and redeem them in US hours. So outside those hours a spot token’s price can wander from the real stock while the perp stays close to it. Should a basket’s spot legs be valued from the spot book or the perp at night, and should zaps pause then?
6. **Zap fee level.** A zap in and out still costs about 1% before any price move, the biggest cost for every buyer who zaps. Is that the level we want? (The performance fee is settled: Rebalancer baskets only, §10.)
7. **A backup agent.** The band handles big moves because prices pass through every level: Tesla’s 18% hour meant three rebalances, never above 1.12x. The real risk is the agents being down. Then a 20% rise reaches the 1.5x breaker, and mints pause after 26 hours without a checkpoint. There are three agent slots: who runs the second and third?
8. **Spot depth.** Slippage on spot stock tokens was assumed at 0.10% for $1,000 orders. On 16 Dec the EQNVDA book was 0.23% wide with about $13,700 of bids within 0.5% of the price, so $1,000 orders fit, but bigger zaps and rebalances would cost more.
9. **SpaceX.** Listed stock or pre-IPO? Today §2.2 bans it; the simulation ran it anyway.
10. **The deposit asset,** with Relay as the route.

## 12. Simulation: launch with 10 buyers

A script runs this spec minute by minute for 26 days, from a Monday launch to a Friday close four weeks later. The script (sim.py) and its full output are kept outside this repo. Ten buyers each bring $1,000 and the team brings $500. The run predates the owner's 19 Dec 2026 decision that every inverse token seeds at $200 (§5): it seeds them at $100 each, and the figures below are that run's, not a rerun at $200. This is the third run: it charges every fee in §10, with the performance fee on Rebalancer baskets only, sells inverse tokens the LiquidV way (§3.3), and checks every minute that every dollar adds up (12.6). The prices are the same random draws as the second run.

### 12.1 What is assumed

- **Stocks:** NVIDIA, SpaceX, Microsoft, Alphabet and Tesla, each with an inverse token. SpaceX is pre-IPO and banned by §2.2 today; it runs here anyway as asked.
- **Starting prices:** NVIDIA $123.77, the xyz perp’s mark on 16 Dec. The rest are assumed round numbers: SpaceX $250, Microsoft $480, Alphabet $300, Tesla $420.
- **Moves:** random daily moves sized like each stock (assumed: NVIDIA 2.8% a day, SpaceX 4%, Microsoft 1.4%, Alphabet 1.8%, Tesla 3.5%), mostly in US market hours. Three planned shocks, each spread over one hour as real trading would: SpaceX −8% on a Saturday, NVIDIA −15% after the close on earnings, Tesla +18% in a trading hour.
- **Spot tokens trade around the clock,** close to the perp in US hours and looser outside them (EQNVDA traded after the US close and on Sunday, checked 16 Dec).
- **The band is checked every minute.** On chain it is every block, which is finer still.
- **Funding:** NVIDIA 0.0021% an hour, read live on 16 Dec; the others Hyperliquid’s 0.00125% baseline. Positive the whole time, so shorts earn it (assumed).
- **Fees:** all of §10, with the performance fee on the two Rebalancer baskets only and a 0.25% creator fee on every basket (assumed). Costs paid away: Relay 0.01% + $0.12 each way, perp trades 0.045%, spot buys 0.07% plus 0.10% slippage (assumed).
- **Selling inverse tokens:** 10% kept as cash on hand; a sale bigger than that queues and is paid 5 minutes later (assumed; LiquidV says the money moves in seconds).

### 12.2 Launch day (Monday)

- 15:00 The team seeds iNVDA, iSPCX, iMSFT, iGOOGL and iTSLA with $100 each, alone (the seed target then; it is $200 now, §5). Each pays a $1 seed fee to the treasury and Hyperliquid’s $1 activation.
- 16:00 b1 creates AI Core (Rider: 40% NVIDIA, 30% Microsoft, 30% Alphabet) and seeds it alone with $999.78 after Relay. The $10 seed fee goes half to b1 as creator, half to the treasury. b3 opens Space & Cars (Rider: 50% SpaceX, 50% Tesla) with $50; it sits at $50 of $100.
- 17:00 b2 zaps into AI Core at NAV. b5 opens Hedged NVIDIA (Rebalancer: 50% NVIDIA, 50% iNVDA) with $150 of a $200 target.
- 18:00 b4’s $1,000 fills Space & Cars; b3 and b4 get shares pro rata at $1.00. b6’s $1,000 fills Hedged NVIDIA the same way. b7 creates and seeds Big Tech vs Tesla (Rebalancer: 35% Microsoft, 35% Alphabet, 30% iTSLA).
- 19:00 b3 and b5 add the rest of their $1,000 at NAV. b8 seeds Bear basket (Rider: 40% iNVDA, 30% iTSLA, 30% iSPCX).
- 20:00 b9 mints iNVDA directly at $0.9958, with no mint fee.

### 12.3 The weeks after

- **Day 5, Saturday:** SpaceX falls 8% over an hour. 42 minutes in, iSPCX reaches 0.898x and rebalances once.
- **Day 8:** Hedged NVIDIA has drifted to 45/55 and trades back to 50/50, its first basket rebalance. Its iNVDA sale is paid from cash on hand with a small low-cash fee.
- **Day 9, Wednesday after the close:** NVIDIA falls 15% over an hour on earnings. iNVDA rebalances at 22:20 and 22:40, each time at about 0.90x. Hedged NVIDIA trades back to 50/50 when US hours open on Thursday.
- **Day 14, Monday:** b10 zaps $1,000 into AI Core late, at $0.9574 a share. Their money buys the basket’s current mix, so nothing moves between them and the earlier holders.
- **Day 16:** Tesla rises 18% over an hour. iTSLA rebalances three times on the way up (16:20, 16:36, 16:56), each time at about 1.11x.
- **Day 22:** b9 sells all their iNVDA, worth $1,037.89. That’s bigger than cash on hand, so it queues and is paid $1,038.46 five minutes later, when that part of the short is closed. b6 zaps out of Hedged NVIDIA; its iNVDA part queues the same way and is paid $476.14.

### 12.4 The inverse tokens

|  | Stock move | Inverse token | Band rebalances | Highest leverage |
| --- | --- | --- | --- | --- |
| NVIDIA | −4.7% | iNVDA +3.2% | 6 | 1.111x |
| SpaceX | +36.2% | iSPCX −29.0% | 11 | 1.117x |
| Microsoft | −10.5% | iMSFT +12.2% | 0 | 1.098x |
| Alphabet | +6.8% | iGOOGL −6.5% | 0 | 1.082x |
| Tesla | +11.7% | iTSLA −11.8% | 5 | 1.113x |

- Each also did 26 daily resets. Hyperliquid trading fees came to $0.07 to $3.44 per token over the whole run.
- **Tracking:** against the perp, the biggest gap was 0.08% (iNVDA), under the 0.25% warning. Against the spot token, the biggest was 0.94% (iTSLA), under the 1.5% warning.
- **Compounding:** the inverse tokens track −1x of each day, not of the whole month. In a steady trend that helps (iMSFT +12.2% while Microsoft fell 10.5%); in a choppy month it costs a little.
- **Funding:** iNVDA earned $29.85 of funding, because longs paid shorts the whole time. That can flip.

### 12.5 Where each buyer ended

| Buyer | What they did | End value | Change |
| --- | --- | --- | --- |
| b1 | Created AI Core, seeded it alone | $966.27 | −3.4% |
| b2 | AI Core, an hour after seed | $972.18 | −2.8% |
| b3 | Space & Cars, $50 at seed and the rest after | $1,204.09 | +20.4% |
| b4 | Space & Cars, filled the seed | $1,201.27 | +20.1% |
| b5 | Hedged NVIDIA, $150 at seed and the rest after | $1,002.49 | +0.2% |
| b6 | Hedged NVIDIA, filled the seed, cashed out on day 22 | $990.84 | −0.9% |
| b7 | Created Big Tech vs Tesla, seeded it alone | $947.61 | −5.2% |
| b8 | Created Bear basket | $890.89 | −10.9% |
| b9 | iNVDA on its own, sold on day 22 | $1,038.24 | +3.8% |
| b10 | AI Core, late on day 14 | $1,013.22 | +1.3% |

Values are at the Friday close, after Relay in, and after Relay and fees out for b6 and b9. Creators’ performance-fee shares are included; their cash fees are not: b1 $10.00, b3 $7.62, b5 $10.36, b7 $5.00, b8 $5.00. The three Rider baskets (AI Core, Space & Cars, Bear basket) paid no performance fee, so their holders kept all of their gains. The prices are random, so these numbers show how the parts behave, not what anyone would earn.

### 12.6 The dollar check

Every minute the script adds up all the money two ways and stops if either is off by more than a millionth of a dollar.

- **Where the money is:** wallets, each inverse token’s account, the spot tokens in baskets, seeds not yet filled, the treasury, creators, and everything paid away (Relay, Hyperliquid fees, slippage, activation, tips). This must equal the $10,500 put in plus what the market added: −$99.04 on the shorts, +$39.14 of funding and +$353.79 on spot prices.
- **Who owns it:** each person’s tokens and shares at their value, plus the same treasury, creator and paid-away amounts. Inverse tokens held inside a basket are counted only once, through the basket’s shares. If they were counted directly as well, the money would be counted twice.
- **Tokens:** every inverse token and basket share must belong to someone, and the holdings must add up to the supply.

Result: it passed all 37,441 checks; the largest gap was a rounding error under a billionth of a dollar. I also planted two mistakes on purpose (counting basket-held inverse tokens twice, and losing the 0.1% exit fee), and the check stopped on each one. The second run had nowhere for fees to go (the zap fee simply vanished from the books), and a queued seller’s closing trade fee was paid by the holders who stayed; both are fixed.

### 12.7 Revenue in the run

| Fee | Treasury | Creators |
| --- | --- | --- |
| Seed fee | $30.99 | $25.99 |
| Zap fee | $9.59 | — |
| Creator fee | — | $11.99 |
| Performance fee (Rebalancers only) | $2.20 | $2.20 |
| Exit fee | $1.72 | — |
| Total | $44.50 | $40.18 |

The low-cash fee kept $0.73 inside iNVDA for its remaining holders. Paid away: $12.70 of spot trading costs and slippage, $4.78 of Hyperliquid perp fees, $5.00 of activation, $3.00 to Relay and $0.15 of rebalance tips.

### 12.8 What it shows

- The core works end to end with fees: seeding, minting at NAV, band rebalances, daily resets, basket rebalances, selling from cash on hand, the queue and late buyers all behaved as the spec says, and no dollar went missing or was counted twice.
- The band handles big moves. Because prices pass through every level on the way, an 18% rise just means three rebalances an hour. Leverage never went above 1.12x.
- The hedge does its job. Hedged NVIDIA ended within 1% of where it started through a 15% NVIDIA earnings drop.
- **The seed fee brings most of the revenue:** $30.99 of the treasury’s $44.50. With the performance fee on Rebalancers only, Space & Cars kept its gains, and b4 ended at +20.1% instead of +17.6%.
- A zap in and out still costs buyers about 1% before any price move, far more than rebalancing.

## Sources

- Bounce Tech docs, read 16 Dec 2026: Rebalancing, Hyperliquid, Fees.
- FTX: Leveraged Token Walkthrough (stored copy).
- Gate: 3x ETF rebalancing rules, March 2025.
- Binance: Your Essential Guide To Binance Leveraged Tokens.
- Relay docs, read 16 Dec 2026: Fees, Hyperliquid support; Relay’s chain list (stored copy); Relay’s Elysium bridge page; Relay’s post on X that it is live on Elysium (seen as a search result; X wouldn’t open).
- Hyperliquid docs: Sub-accounts.
- LiquidV docs, read 16 Dec 2026: Start here, How it works, Price and backing, Conviction reward, Mirror engine, Fees.
- Chainstack: Hyperliquid CoreWriter docs; Elysium tooling docs; Elysium and HyperCore article (note dated 27 Nov 2026).
- Bounce Tech smart contracts, github.com/bounce-tech/bounce-smart-contracts (MIT), read 19 Dec 2026: `LeveragedToken` (NAV, freeze, agents, redemption queue) and `HyperliquidHandler` (account reads).
- hyper-evm-lib, github.com/hyperliquid-dev/hyper-evm-lib (MIT, Obsidian Audits), read 19 Dec 2026: CoreWriter action encodings, `bridgeToCore`, `bridgeToEvm`, `sendAsset`, `addApiWallet`.
- LiquidV docs, liquidv.xyz/llms-full.txt, read 19 Dec 2026: vault, trade-only agent, keeper heartbeat, breaker, queue.
- Kinetiq: Trading on HyperCore from Elysium, elysium.kinetiq.xyz/docs/trading-on-hypercore-from-elysium, read 19 Dec 2026; Kinetiq founder’s note on the agent model, shared by the owner on 19 Dec 2026.
- Titan Locker: How to bridge HYPE to Elysium (updated 9 Nov 2026).
- Calathus repo at commit 81e9c36: SPEC.md §2.2, §3, §11.5, §12; CHAINS.md.
