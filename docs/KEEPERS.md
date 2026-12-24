# Keepers on Elysium

Four small programs keep Calathus running on Elysium. Each is held to the contracts' checks, and each can be switched off by the owner in one transaction. They are not trustless: the fill desk and the rebalancer settle value at the price adapter's prices, so whoever controls the posted prices together with a filler or keeper could move value from buyers or holders. The reference keeper is there to make that take two separately held keys, and even then only within the deviation bound (2% at deploy) plus the discount.

| Keeper | Script | Wallet | What it does | Needs |
|---|---|---|---|---|
| **Price** | `scripts/elysium-keeper.mjs` | `KEEPER` | Every minute, posts Hyperliquid prices (stocks and HYPE) to the pushed reader, until Kinetiq's precompile is live | a little HYPE for gas |
| **Price (EL1Read)** | none: `READER=el1 npm run elysium:deploy` | none | Once Elysium's precompiles answer on the deployment's chain, the adapter reads HyperCore directly through `ElysiumL1Reader`; the price and reference keepers can then stop. `READER=pushed` switches back. The precompiles are unaudited alpha (testnet only, 24 Dec), so keep the pushed reader deployed | none |
| **Reference** | `scripts/elysium-keeper.mjs --ref` | `REF_KEEPER` | Every minute, posts an independent reference price per market (the Hyperliquid perp oracle where the stock has a perp, else the spot book's mid); the adapter refuses any price more than 2% from it | a little HYPE for gas, **its own key, held apart** |
| **Fill** | `scripts/fill-keeper.mjs` | `FILLER` | Every 15 s, fills open HYPE and USDC orders on the fill desk with stocks from its wallet | HYPE for gas, **stock inventory** |
| **Rebalance** | `scripts/rebalance-keeper.mjs` | `FILLER` (same wallet) | Every 5 min, trades Balanced baskets back toward their weights | HYPE for gas, **stock inventory** |

The fill and rebalance keepers share one wallet, because both trade from the same stock. The price keeper and the reference keeper each use their own key, and the reader refuses the same address for both. Keep those two keys on different machines, with different people where you can: a price skewed past the 2% bound is refused unless both keys agree on it.

## What each keeper can and can't do

- **Fill keeper.** Its fills must be worth what the buyer paid, less fees and at most the desk's discount (0.5% at deploy, never above 1%), at the price feed. It can't fill below that, can't touch money without delivering, and can't fill an order its owner cancelled. If it stops, orders wait, and buyers can cancel any time.
- **Rebalance keeper.** Its trades must have both holdings more than 2 points off target, push neither past its target, and bring in at least the value they take out, less the rebalancer's discount (0.5%, never above 1%). If it stops, Balanced baskets drift until it's back. They still mint and redeem as usual.
- **Fill keeper and rebalance keeper, together with the prices.** Both are held to the adapter's prices, not to the market. With the price keeper's key alone, a filler could under-deliver by as much as the price can be skewed; with the reference keeper on, that is at most the 2% deviation bound, and only if prices sit near that edge. Orders expire after a day, so a filler can't hold one open and fill it later on a stale or skewed print.
- **Price keeper.** Prices it posts are checked for freshness (5 minutes), spread (1%), that they sit at the book, and (with the reference keeper on) that they are within 2% of the reference. If it stops, new orders, fills, new baskets and rebalances stop until it's back. Minting and redeeming never read a price, so nothing gets stuck.
- **Reference keeper.** It posts only reference prices; it can't post the prices the adapter uses. If it stops, prices go unusable after 5 minutes and fills, new baskets and rebalances wait, as above.

## Before going live

1. PR 21 merged and deployed. `WHYPE=0x… USDC=0x… FILLER=0x… KEEPER=0x… REF_KEEPER=0x… OWNER=0x… npm run elysium:deploy` adds HYPE pricing, the reference bounds, the fill desk (as one of the factory's zappers) and the rebalancer. Without `REF_KEEPER` the deploy stops, unless the owner sets `ACCEPT_SINGLE_PRICE_KEY=1` to accept that one price key alone sets what fills and rebalances deliver. Re-running is safe: it reads each setting and fixes only what differs. A re-run without `REF_KEEPER` stops rather than switch off a reference check already on chain (`ALLOW_REF_DOWNGRADE=1` to mean it). Without a reference key, one price key sets what fills and rebalances deliver, up to the whole difference between its price and the market's: run the reference keeper on any chain with real money. Run it before handing ownership over, since only the owner can change settings.
2. **Rehearse locally**, with test tokens and no real money: `npx hardhat node` in one terminal, `npm run keepers:rehearse` in another. It opens a HYPE buy and a USDC seed, fills both, doubles a stock's price in a Balanced basket and checks the rebalance keeper trades it back. Last run: **PASS** (21 Dec).
3. **Fund the FILLER wallet** on Elysium: HYPE for gas, and the stock inventory below.
4. **Look before switching on:** `npm run fill:status` and `npm run rebalance:status` read everything and send nothing. They print what the wallet holds, what open orders need, and what each Balanced basket would trade.

## Stock inventory: how much, and how to top it up

The keepers deliver stocks they already hold. Buying more is a manual job for now, because HyperCore → Elysium isn't one transaction (CHAINS.md, Elysium).

- **How much:** enough of each listed stock to cover a day's expected buys. A reasonable start is $500 to $1,000 of each listed stock, weighted toward the stocks in the house baskets (NVDA, SPY, QQQ, TSLA). `fill:status` prints a shortfall line per stock when open orders need more than the wallet has.
- **What comes back:** each fill pays the wallet the buyer's HYPE (as WHYPE) or USDC, less fees. Each rebalance hands it the overweight stock.
- **Topping up**, from the FILLER wallet's own HyperCore account:
  1. Unwrap WHYPE if needed, and bridge HYPE or USDC back to HyperCore (Elysium → HyperEVM takes the ~24-hour challenge period, so keep a float on HyperCore rather than waiting on it).
  2. Buy the short stocks on Hyperliquid spot (the listed pairs in `markets/elysium.json`).
  3. Send them from HyperCore spot to HyperEVM, then bridge HyperEVM → Elysium through the canonical bridge (deposits don't wait out the challenge period; the Elysium token address is deterministic).
  4. Run `npm run fill:status` again.
- **The risk is the operator's:** prices can move between buying stock and a fill. The discount (0.5%) is the keeper's margin for that and for trading costs.

## Turning things on

- **HYPE and USDC orders** are live as soon as the desk is deployed with a filler, and the fill keeper should be running from that moment. Keep it running whenever the app is up, or orders sit until buyers cancel.
- **Balanced baskets** stay off until the owner turns them on:
  1. The rebalance keeper is running and `rebalance:status` looks right.
  2. Owner: `factory.setRebalancer(<rebalancer from deployments/elysium.json>)`. Turning it on (from none) or off is immediate; swapping one rebalancer for another waits two days (`acceptRebalancer` after `REBALANCER_DELAY`). Whatever the rebalancer, a basket refuses a trade that brings in less than 99% of what it sends out at the adapter's prices.

  From then on the app's create page offers Balanced, and the keeper keeps those baskets at their weights.

## Running them

Each keeper is one Node process with no state to lose. Restarting it is always safe.

```
KEEPER_KEY=0x… npm run elysium:keeper
KEEPER_KEY=0x… npm run fill:keeper           # the FILLER wallet's key
KEEPER_KEY=0x… npm run rebalance:keeper -- elysium
```

`INTERVAL=<seconds>` changes how often each one looks. `ELYSIUM_RPC_URL` points them at another RPC. `ops/` has systemd units that restart them on failure and keep keys in an env file readable by root only.

## Switching off

| To stop | Owner calls | Effect |
|---|---|---|
| All fills | `desk.setFiller(<filler>, false)` | Orders wait; buyers cancel for a full refund |
| New HYPE orders | `desk.setPayToken(<WHYPE>, 0)` | USDC orders still work |
| Balanced trading and new Balanced baskets | `factory.setRebalancer(0x0)` | Existing Balanced baskets keep minting and redeeming |
| One rebalance keeper | `rebalancer.setKeeper(<keeper>, false)` | |
