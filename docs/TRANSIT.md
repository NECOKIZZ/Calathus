# Money between the chains: what Calathus does, and the LiquidV way (19 Dec 2026)

An i token's buyers pay and sellers are paid on HyperEVM, but its short lives on HyperCore, so the agents keep moving USDC between the two. While a transfer is on its way, the money is on neither balance the token reads. If nothing accounts for that, NAV reads low (or high) for that moment, and a buy or sale in that moment gets the wrong price at the other holders' cost.

## How often it happens (19 Dec simulated week, 7 i tokens, 20 traders)

- About 12 money moves an hour across the 7 tokens, 8 of them between the chains: 1 or 2 an hour for a typical token. The busiest hour for one token had 33, on the day NVDA and TSLA swung. The runner can move at most once a round (30 seconds).
- What causes them: buyers' cash above the 10% cash target going to Core (560 in the week), refilling the cash target after sales (389), paying the sell queue (342), and moving margin between spot and perp.
- Each bridge carried about 10% of the fund (median; 90th percentile 18%). Small test funds make this share larger than it will be for big funds, but each refill is still a real share of the fund.
- A normal transfer lands within a second or two. With the 5-second freeze after each move, a typical token is frozen about 10 seconds an hour, and about 3 minutes in its busiest hour. About 1 buy in 300 lands in a freeze (1 in 20 in the busiest hour).

Data: the calathus-sim-v3 runs `week-I-seed1-moves.json` and `week-T-seed11-moves.json` (kept outside this repo).

## What Calathus does

1. **Count it until it lands.** Each bridge records its amount and the balance it will arrive on. NAV counts the money while it travels, and the token stays frozen until it shows up (not only for Bounce's 5 seconds and 20 L1 blocks). One bridge at a time, and no other money move while one is in flight, so the balances it is checked against only move because of it. A gift to either balance can only make NAV read low, at the gifter's cost. The guardian can write off a bridge that hasn't landed in an hour, and the runner alerts at 30 minutes.
2. **Nobody is turned away (forward pricing).** `mintOrQueue` buys at once when nothing is moving. If money is moving, or earlier buys are still waiting, the buy waits in the buy queue and is filled at the NAV after the money lands (`processMints`, which anyone can call and the runner calls every round). Its `minShares` still protects the buyer: if it would get fewer shares, it is refunded. Paused mints, the breaker or a missed heartbeat also refund it. The buyer can take it back after an hour. Sells already work this way: `redeemUpTo` queues the whole sale while frozen and prices it when it is paid. `mint` itself still reverts while frozen, because routers need shares in the same transaction.
3. The app's i tokens screen (`#/itokens`) buys a single i token with `mintOrQueue` and shows "Settling, a few seconds" while a buy waits; it sells with `redeemUpTo` and says how much waits in the sale queue.
4. Basket buys with an i token leg do the same through the router: `zapInOrQueue` buys at once when every leg is open and otherwise waits in the router's line until the keeper fills it (`fillQueuedZap`, every 30 seconds). This also covers a leg whose mints are paused, which before 20 Dec made the whole basket buy fail. The app does this for any basket holding an i token. It first asks the router whether every leg is open (`legsOpen`): if so the buy is simulated as usual and a failed simulation shows as an error; if not, the buy waits with a minimum worked out from the basket's NAV on chain, the i token legs at their own NAV. Whether a buy waited is read from the receipt's `ZapInQueued` event. The trade panel lists the buyer's waiting buys, read from the router, so they survive a reload, and offers "Take it back" (`cancelQueuedZap`) once an hour has passed.

In the simulated slow-transfer week (3 in 100 bridges taking about 2 minutes), this kept NAV from ever reading low, the bot that times transfers made nothing ($629 before), and tracking trips fell from 40 to 11. In a worst-case week where every trader acts right after the agents move money (so every buy lands inside a freeze), no buy was turned away (99 were refused without the queue), queued buys were filled in the next round, NAV never read wrong, and value added up on every action.

## The LiquidV way (kept here in case we revisit it)

LiquidV's vault code is private, so this is inferred from its public pages and from HyperTrade's fork test against its live vANSEM vault (22 Nov 2026), not read from source:

- NAV (`totalAssets`) = USDC on HyperEVM (`availableIdle`) + the HyperCore account (`coreAssets`, read live). We found no term for money in transit and no freeze or pause after a transfer among the vault's functions.
- So buys and sells never wait, and the token simply lives with the moment while money is on its way. In that moment NAV misses the amount in transit.
- Bounce (open source) is in between: it counts a transfer to Core only during the L1 block it was sent, doesn't count one back to HyperEVM, and freezes mint and redeem for 5 seconds and 20 L1 blocks. Its own code says Hyperliquid doesn't guarantee when a bridge settles.

What the LiquidV way would cost Calathus, from the same week: each transfer is about 10% of the fund, so for a second or two, about 8 times an hour across the tokens, NAV reads about 10% wrong. A bot watching for the agents' transfers can buy in that moment and take about 10% of its purchase from the other holders. A seller in that moment gets about 10% too little.

What it would buy: no waiting at all, and less code (no in-flight tracking, no buy queue, no write-off). The current design adds a wait of a few seconds to about 1 buy in 300, and the token sits about 400 bytes under the 24 KB contract size limit (20 Dec 2026, after moving three monitoring views to the runner).

Revisit if: transfers turn out to land within the same block in practice (so the gap is too short to act on), the buy queue proves confusing in the app, or LiquidV publishes how it handles this.
