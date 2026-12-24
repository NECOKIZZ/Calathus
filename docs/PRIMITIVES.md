# Calathus primitives spec v0.1

**Version:** 0.1, 16 Dec 2026. **Spec 2 of 2.** Builds on the core in [`SPEC.md`](SPEC.md). “Old §N” means the earlier SPEC.md at commit 81e9c36; the League, Hearth and Steady 2x sections from it are kept in full in the appendices.

## 1. What this spec is

The core spec makes two kinds of token: an **inverse token** for each stock that has a perp (−1x, rebalanced in a band), and a **basket token** that holds normal stock tokens and inverse tokens, as a Rider (weights drift) or a Rebalancer (weights traded back). This spec stops thinking of baskets as baskets. Each one is a **token with a price that follows stocks**, and the question is what can be built on those tokens.

Every idea from LiquidV, Basis, Tokos, Tradion and Bounce Tech, the 18-idea review and the old SPEC.md sections (League, Hearth, Steady 2x, Ember, the dividend dollar, perp baskets) is judged here by the same four questions as before:

1. Does Calathus need it, or is it there because another project has it?
2. Does it work on unlevered stock tokens, or only on perps and leverage?
3. Is it buildable on what is confirmed today (HyperEVM contracts owning their own Hyperliquid accounts, read precompiles on HyperEVM), and what is still unconfirmed?
4. What does it earn, and what does it cost in complexity?

**What the core already gives every primitive:**

- A value per token, on every basket and inverse token, that any contract can read.
- Mint and redeem at that value: in kind for free, or by zap for 0.20% plus the creator fee.
- Inverse tokens that earn funding while it is positive, because they are short.
- Rebalancer baskets that trade themselves back to target weights, called by anyone, with a 0.05% tip.
- A 10% performance fee on Rebalancer baskets only, half to the creator and half to the treasury.

**Out of scope:** leverage. Leveraged tokens come in only as Bounce Tech tokens held inside a basket, and only later (§4).

## 2. The verdicts

Five primitives are kept, nine wait, and eight are dropped. Four of the five kept ones need no new token type: they are rules and templates on top of the core’s two tokens.

| # | Primitive | Comes from | Verdict | Why, in one line |
| --- | --- | --- | --- | --- |
| 1 | **Yield basket**: stocks plus their own inverse tokens, earning funding and dividends with prices cancelled out; pay in dollars, hold the basket token | Basis, Ported, old §11 dividend dollar, Equinur (§3.1.1) | **Keep, build first** | A basis vault made from core tokens alone; no new contract, no outside operator |
| 2 | **Pair and inverse-basket templates** | LiquidV pairs and inverse tokens, old §12 | **Keep** | Already possible as Rebalancer baskets; ship as one-tap presets |
| 3 | **Funding League**: stake basket tokens, best baskets of the week win the pot | Tradion, old §4 | **Keep** | The fun layer, already designed and tested; now scores any eligible basket token |
| 4 | **Managed baskets**: a creator or an AI agent moves the weights within hard limits | LiquidV trader tokens, Tradion agents | **Keep, after the League** | The Calathus version of a trader token, earning the performance fee |
| 5 | **Price feed for other apps** | LiquidV “loans on the tokens” | **Keep, small** | One read function lets lenders and dashboards use basket tokens; we build no lending market |
| 6 | Bounce Tech leveraged tokens inside a basket | Bounce Tech | Later | The only way leverage comes in; needs a readable price and a Bounce token for the stock |
| 7 | Hearth and Steady 2x (leverage on any basket, in kind) | Old §5 and §6 | Later | Leverage is out for now; the jump problem is still open |
| 8 | Fixed and variable split of the yield basket | Tokos | Later | Needs months of funding history first |
| 9 | A $1 token on the yield basket | Ethena, Basis, Equinur’s eqUSD | Later | Adds a peg to defend; the basket token itself is the deposit receipt (§3.1.1) |
| 10 | Pools for basket tokens on a DEX, with an auto-hedged LP | Idea #2 | Later | Zaps already enter at value; a pool matters once tokens are bought on other apps |
| 11 | Reward for early seeders | LiquidV conviction reward | Later | You chose no early-backer reward in v1 |
| 12 | A kHYPE slice in the yield basket | Idea #17 | Later | Keeps income coming when stock funding turns negative; adds a depeg risk |
| 13 | Weekly knockout cup on top of the League | Brackets | Later | Only if the League has enough baskets |
| 14 | A basket that holds other baskets | New | Later | Easy, but no clear need yet |
| 15 | Ember (unhedged pool on the other side of leverage) | Old §7 | Drop | Loses on average because stocks rise |
| 16 | Prediction markets on baskets | LiquidV roadmap | Drop | The League already is a market on which basket does best |
| 17 | Separate perp-based inverse and leveraged basket tokens | Old §12 | Drop | Replaced by core inverse tokens plus the templates in #2 |
| 18 | A funding swap market for stock perps | Tokos | Drop | A separate product with its own liquidity needs |
| 19 | A checked funding feed (Print Guard) | Tokos | Drop | Each inverse token measures the funding it actually received |
| 20 | Points, a drawdown score, duels | LiquidV, Tradion | Drop | Marketing, or rules for leveraged traders, not stock baskets |
| 21 | Rewards for market makers who quote tightly | Idea #4 | Drop | Needs a pool first (#10) |
| 22 | A Calathus lending market | LiquidV “loans” | Drop | Others can lend against the price feed (#5); stock token books are too thin for us to run liquidations |

## 3. The kept primitives

### 3.1 Yield basket (the Calathus basis vault)

**What it is.** A Rebalancer basket that holds each stock and its own inverse token in equal value. NVIDIA $500 plus iNVDA $500 is worth $1,000 whatever NVIDIA does in the moment. What is left is income: the funding the inverse token earns while longs pay shorts, and the stock’s dividends if they reach the basket. This replaces the old dividend dollar (old §11), built from core tokens instead of a separate vault.

**How it uses the tokens.**

- Weights: 50% spot token, 50% its inverse token, for each stock in the basket. Example: “Dividend Four Yield” holds Microsoft, Apple, Meta and Alphabet, each at 12.5% spot and 12.5% inverse.
- Why it drifts: after a 10% rise the legs are 55/45, so the basket is 10% long until it trades back. Its net exposure always equals the stock’s move since the last basket rebalance.
- So a yield basket uses a tighter threshold than an ordinary Rebalancer: trade back when any stock’s pair is more than 2.5 points off 50/50, about a 5% move. Each trade stays within the core’s limits (US market hours, at most every 6 hours, at most 5% of value per call), so a large gap is closed over several calls.
- Listing rule, carried over from old §11.4: a stock goes in only if, over the last 30 days, its perp’s funding averaged positive, at least 60% of hours paid shorts, and no negative stretch lasted more than 7 days.

**What it earns.**

- Funding on half the money. Hyperliquid’s baseline funding, 0.00125% an hour, is about 11% a year, so about 5.5% a year on the basket before costs. NVIDIA’s rate on 16 Dec, 0.0021% an hour, would give about 9%.
- The simulation already ran one: Hedged NVIDIA, exactly this design for one stock, ended at $1.0081 a share after 26 days, through a 15% NVIDIA drop, after its seed fee and performance fee.
- Funding can turn negative. Then the basket pays it, and its value falls slowly. The app shows the last 30 days of funding per stock.

**Against the old dividend dollar.** The old design shorted at 2x, so two thirds of the money earned. This one earns on half, but it needs no new contract and no operator. Every leg is a core token that anyone can value, anyone can call its rebalance, and each stock’s short sits in its own account, so a loss on one can’t reach another’s margin. I suggest giving up the extra sixth of yield for that.

**Doable today?** Yes, on the core as specced: a Rebalancer basket of spot tokens and inverse tokens. Two things are unconfirmed and come from the core’s open questions: whether a basket on Elysium can read an inverse token’s account (if not, yield baskets live on HyperEVM), and whether funding owed can be read for value per token. Whether dividends add anything is open (§6).

**Revenue.** The 10% performance fee applies, because it is a Rebalancer basket, and here the gain is the income. On $100,000 earning 5.5%, the fee is about $550 a year: $275 to the treasury and $275 to the creator. Zaps add 0.20% each way to the treasury.

**Left out of v1:** a reserve fund for negative weeks (nothing to fund it from without a new fee) and tilting weights toward stocks whose shorts earn most (that needs a managed basket, §3.4).

### 3.1.1 Dollars in, basket token out (what Equinur adds)

Equinur (equinur.xyz, on Ink’s testnet, read 23 Dec 2026) runs the same trade as a vault: you deposit USDT0 and get **eqUSD**, a vault share. The vault holds tokenized stocks and gold (xStocks, XAUT), shorts the same size on Nado’s perps, and collects the funding. Calathus already has every piece of that trade as tokens: the spot token, the inverse token (which holds the short) and the basket that holds both. So the Calathus version needs no dollar token of its own.

**What it is.** You pay USDC (or HYPE) and get the yield basket’s token. The zap router, or the fill desk on Elysium, buys each stock and its inverse token at the basket’s weights and mints the basket to you. To leave, you redeem the basket in kind, or zap out to USDC. The basket token is the receipt; there is no eqUSD-style dollar token, no second vault and no operator holding the money.

**Does a stock plus its inverse token really net out?** Over one day, almost exactly. Over longer, only as well as the basket keeps its legs equal:

- **Within a day:** the inverse token resets to −1× at each US close. With equal legs at the reset, a 3% move gains 3% on one leg and loses 3% on the other, so the basket stays where it was.
- **Between basket rebalances:** a move pulls the legs apart: after a 10% rise they sit near 55/45, so the basket is about 10% long until it trades back. With the rebalancer’s 2-point band, the net exposure stays within about ±4% of the basket’s value before a trade, so small moves aren’t hedged exactly.
- **Spot against perp:** the spot token and the perp the inverse token shorts don’t always print the same price, above all on weekends, when the spot token barely trades and the perp runs 24/7. That gap (the basis) moves the basket a little either way.
- **Costs:** each trade back to 50/50 pays the keeper’s discount (0.5% of the part traded, at most 1%); each zap pays 0.25%; the inverse token keeps its own fees; and the 10% performance fee applies to the gain. The inverse token holds about 10% of its money as cash for sales, which earns nothing.

So it is market neutral to within the band and the basis, not to the cent, and the app should say that in those words.

**Where the yield comes from.**

- **Funding, on the short half.** When longs pay shorts, the inverse token’s short receives funding and its value rises. At Hyperliquid’s baseline rate, about 11% a year, that is about 5.5% a year on the whole basket before costs (§3.1). When funding turns negative, the basket pays it.
- **Dividends, on the spot half,** where the stock token passes them on (xStocks reinvest them into the token).
- **Nothing else.** It is not a lending yield and not a token reward. The listing rule in §3.1 (positive funding over 30 days) is what keeps the average positive; Equinur’s “entry bar” of 5% APR after costs is the same idea. Equinur rotates between stocks by funding; on Calathus that is a managed basket (§3.4) within its weight limits, not the plain yield basket.

**Three things to copy into the app**, for this basket and for every iToken and Balanced basket:

1. **Paper and onchain, labelled apart.** Equinur marks every simulated figure “paper” and keeps it beside, never inside, the figures it reads onchain (TVL, share price, NAV). Calathus should do the same: a modelled yield says “model”, an example says “example”, and only a figure read from the chain sits under a Live mark. This is also the audit’s finding on the preview (PR 55, item 10).
2. **A safety panel.** One card with: the contract address; whether the kill switch is armed (an iToken’s breaker, the factory’s pause); who can move the money (which key executes the short, which keeper fills and rebalances); the way out (redeem in kind, always open); and the limits that apply (the rebalance band, the keeper’s discount, the inverse token’s cash target, the price deviation bound).
3. **An engine table.** Read-only rows, one per holding: its weight now and its target, the funding it earns (24 hours and 7 days), the spot-to-perp basis, the short behind it, and what the rebalancer would do next and why (in band, sell, buy, waiting on a price). Equinur labels this “Read only · the engine decides”; on Calathus it is the rebalancer’s own check, shown before it runs.

Equinur also pauses at weekends (“weekend guard”) and has an assistant that “prepares, never signs”. The weekend case matters here too: the yield basket’s rebalances already wait for US market hours (§3.1); the panel should show that the basket is waiting, rather than look stuck.

**Doable today?** The basket and the zap in are; the UI pieces are app work. The fill desk and rebalancer this needs on Elysium are in PR 21, under review.

### 3.2 Pair and inverse-basket templates

**What it is.** Presets in the basket creator for the shapes people ask for most. None needs new contract code: each is a basket with set weights, so it costs nothing to add beyond the app screen.

| Template | Holds | Behaves like | Example |
| --- | --- | --- | --- |
| **Pair** | One side’s stocks plus the other side’s inverse tokens, Rebalancer | Gains when side A beats side B, whichever way the market goes | Big Tech vs Tesla from the simulation: 35% Microsoft, 35% Alphabet, 30% iTSLA |
| **Inverse basket** | The inverse token of each stock, at the basket’s weights, Rebalancer | Roughly −1x of a basket with those fixed weights | “AI Core short”: 40% iNVDA, 30% iMSFT, 30% iGOOGL |
| **Hedge for a basket you hold** | The inverse basket of a basket, sized by the holder | Locks a basket’s value for a while, for example over earnings, without selling | Hold AI Core and the same value of AI Core short |
| **Beat the market** | Stocks plus the inverse of an index perp | Gains when the stocks beat the S&P 500 | Needs an inverse token on the S&P 500 perp (§6) |

**Limits to show in the app.**

- Only stocks with a perp can go on the short side, because only they have inverse tokens. SPY and QQQ have no exact perp.
- An inverse basket is −1x of each stock over each short stretch, not −1x of the basket over a month. Over choppy weeks it drifts from the naive answer, as every inverse token does (core §3.5).
- A Rider inverse basket drifts toward whichever stock fell most, so the templates use Rebalancer mode.

**Why keep it.** LiquidV’s pair tokens are “not open yet” on their side. On Calathus they come free from the core, and a pair is the clearest way to show what inverse tokens are for.

**Doable today?** Yes, as far as the core is. The “beat the market” template waits on one core decision: whether an index perp with no spot token may have an inverse token.

**Revenue.** The same as any basket: seed fee, zap and creator fees, and the performance fee, because templates are Rebalancer baskets.

### 3.3 Funding League on basket tokens

**What it is.** Holders who want to play stake their basket tokens for a week. Staked tokens keep their value and pay a small daily fee into a pot, and the stakers of the best baskets of the week win it. This is the old League (Appendix A) almost unchanged. It is Calathus’s answer to Tradion’s agent league, but baskets compete instead of trading accounts.

**The rules that stay** (from old §4, tested in the ETF repo with 20,000 random rounds):

- **Round:** Monday at the US open to the next Monday’s open. A stake counts from the next round.
- **Fee:** 0.02% a day on staked tokens, about 7.3% a year, taken as tokens into the pot.
- **Winners:** the top half by distance from the best return. Prizes go by stake × accuracy, so the top basket takes most of the pot and twenty tiny wild baskets can’t farm it.
- **Who qualifies:** at least max($500, 1% of all staked) and one full round old.
- **Take:** 10% of the pot, half to the treasury and half to a season pot. Creators get 5% of what their basket’s stakers win.
- **Void and refund** if fewer than 4 baskets qualify, a price is stale at a snapshot, or nobody settles for 3 days.

**What changes now that baskets are tokens.**

- **Scoring moves on chain.** The score is the change in each basket token’s value per token, and that value is readable from the basket contract itself. So the League contract scores the round without a keeper, as long as it sits on the same chain as the baskets. Each end of the round is an average of samples that anyone can post in the 30 minutes after the open.
- **Inverse tokens may be in a League basket.** The old rule banned inverse funds. A −1x inverse token is not leverage, so pairs and inverse baskets can play. Bounce leveraged tokens stay out.
- **Unranked baskets are shown with the reason** (“below the $500 floor”, “first round”), as Tradion does. App only.
- **Yield baskets can stake but will rarely win,** since they barely move. No rule needed.

**Doable today?** Yes, on the same chain as the baskets. No keeper, no off-chain scorer, no challenge window.

**Revenue.** Small on its own: with $100,000 staked, the pot is about $140 a week and the treasury’s 5% is about $7 a week, about $365 a year. Its value is a reason to create, hold and stake baskets, which pays through the seed, zap and performance fees.

### 3.4 Managed baskets

**What it is.** A Rebalancer basket with a manager: a wallet, which can be a person or an AI agent, allowed to change the basket’s target weights within hard limits. The basket then trades itself to the new weights through the core’s normal rebalance, which anyone can call. This is the Calathus version of a LiquidV trader token: holders buy a manager’s judgment, but the manager never holds their money.

**The limits, written into the contract.**

- Only tokens on the core’s list, and the core’s weight caps (no stock over 50%).
- At most one change a day, at most 10 points per token per change.
- A change is announced and takes effect 1 hour later, so holders who disagree can leave first.
- Trades still follow the Rebalancer’s limits: US market hours, at most 5% of value per call.
- The manager can’t withdraw, pick routes or move anything but target weights. A guardian can freeze the manager, which leaves a plain Rebalancer basket at the last weights.

**Why keep it.**

- It gives the performance fee a reason: on a managed basket the gain above the high really is someone’s work.
- It is where AI agents fit, Tradion’s idea, without new money at risk: an agent manages a basket, and its record is the basket’s value per token.
- It is what the yield basket needs to tilt toward stocks whose shorts earn most (old §11.4, step 2).

**The main risk.** A manager could steer a basket into a thin stock token that the manager also holds. The daily 10-point cap, the 1-hour notice and the 5%-per-call limit keep that small, and the app shows every change with its time.

**Doable today?** Yes. It adds one role and one guarded function to the basket contract. Build it after the League.

**Revenue.** The 10% performance fee, half to the manager (in the creator’s place) and half to the treasury.

### 3.5 Price feed for other apps

**What it is.** One small contract per token that reports its value in dollars, with the time of the last price, in the format lending markets and dashboards already read. LiquidV invites others to build loans on its tokens; this is how Calathus tokens become usable the same way, without Calathus running a lending market.

**Rules.**

- It reports the same value the core uses for minting and redeeming.
- It reports “stale” whenever any input price is stale or the token is paused, so a lender can stop new loans.
- It reports the lower of the spot-based and perp-based value, so a thin spot book can’t inflate it.

**Why only this.** Running loans means running liquidations, and stock token books are thin (about $13,700 of bids within 0.5% on EQNVDA on 16 Dec). A lender that wants Calathus tokens sets its own limits.

**Doable today?** Yes, a read-only contract. **Revenue:** none directly.

## 4. Later and dropped

### 4.1 Later, and what would bring each one in

| # | Primitive | Comes in when |
| --- | --- | --- |
| 6 | **Bounce Tech leveraged tokens inside a basket** | You decide to allow leverage, Bounce has a token on that stock (it has a 2x S&P 500 token today), and a contract can read its value per token. Banned from the League either way |
| 7 | **Hearth and Steady 2x** (old §5 and §6): 2x on any basket, backed by Hearth holders’ basket tokens, no perps | Leverage is turned on and the jump problem has a chosen fix. The design is kept as it was, in Appendices B and C |
| 8 | **Fixed and variable split of a yield basket**: one token takes a fixed rate first, the other takes the rest | A yield basket has a few months of funding history, so the fixed rate can be set sensibly |
| 9 | **A $1 token on the yield basket** | The share version has run long enough to show how often funding turns negative; a $1 token has to defend its peg through those weeks |
| 10 | **Pools for basket tokens and iTokens on a DEX**, with an LP hedged by inverse tokens. A market maker mints shares at NAV and puts them in a token/USDC pool, so a buyer swaps in one step instead of minting. The pool doesn't need to price itself: whenever it drifts from NAV, anyone can mint or redeem at NAV and trade against it, which pulls it back (owner's idea, 21 Dec 2026) | Basket tokens are used in other apps and need trading outside mint and redeem, or buying through the fill desk is too slow for people |
| 11 | **Reward for early seeders** (LiquidV’s conviction reward) | You change the v1 choice of no early-backer reward; it would be paid from a slice of the seed fee |
| 12 | **A kHYPE slice in a yield basket** | Stock funding runs negative for long stretches; kHYPE plus a HYPE short keeps income coming but adds depeg risk |
| 13 | **A weekly knockout cup** on top of the League | The League has at least 16 qualifying baskets |
| 14 | **A basket that holds other baskets** | Someone needs an index of creators’ baskets; nesting stays one level deep |

### 4.2 Dropped

- **Ember** (old §7): an unhedged pool on the other side of leverage loses on average because stocks rise (about −11.5¢ per $1 a year at 2x on the S&P 500, from old §7).
- **Prediction markets on baskets:** the League already pays for picking the best basket, and a second market would split the same players.
- **Separate perp-based inverse and leveraged basket tokens** (old §12): core inverse tokens plus the templates in §3.2 do the inverse part with one design instead of two; leverage waits for Bounce.
- **A funding swap market for stock perps** (Tokos’s product): it needs its own pool and pricing, and Tokos itself covers only HYPE, BTC and ETH.
- **A checked funding feed:** each inverse token already holds its own short, so it measures the funding it actually received.
- **Points, a drawdown score and duels:** points are marketing; the drawdown score and duels are rules for leveraged traders, and baskets can’t be wiped out.
- **Rewards for market makers:** they need a pool first (#10).
- **A Calathus lending market:** others can lend against the price feed (§3.5); we shouldn’t run liquidations on thin stock books.

## 5. Revenue the primitives add

The primitives add no new fee type. They reuse the core’s fees (core spec §10) and give people more reasons to pay them.

| Primitive | Fee it earns | To the treasury |
| --- | --- | --- |
| Yield basket | 10% performance fee on its income, zap fees | Half the performance fee, all of the 0.20% zap fee |
| Templates | The same as any basket | The same as any basket |
| League | 10% take on the weekly pot | 5% of the pot (the other 5% funds season prizes) |
| Managed basket | 10% performance fee | Half; the manager gets the other half |
| Price feed | None | None |

**An illustration, with assumed sizes.** Say $1,000,000 sits in yield baskets earning 5.5%, $500,000 in managed baskets gaining 10%, $200,000 is staked in the League, and every dollar zaps in and out once a year. The treasury would get about:

- $2,750 from yield baskets’ performance fee;
- $2,500 from managed baskets’ performance fee;
- $730 from the League;
- $6,800 from zap fees on the $1.7 million.

That is about $12,800 a year. The sizes are made up to show the shape: the zap fee and the performance fee carry the revenue, and the League mostly brings people in.

## 6. Open questions and build order

### 6.1 Open

1. **Do dividends reach a yield basket?** How do the spot stock tokens pay dividends (more tokens, cash, or a rising price), and does the basket contract pick that up? The current `BasketVault` only ever lowers recorded holdings, so extra tokens would sit unclaimed. And does the perp give the dividend back through funding before the ex-date? Check on real ex-dates before promising any dividend income.
2. **Which chain the baskets live on.** If a basket on Elysium can’t read an inverse token’s account on HyperEVM (core open question 1), yield baskets, templates and the League all live on HyperEVM.
3. **An inverse token on an index perp.** May the core make an inverse token on the S&P 500 perp, which has no spot token? The “beat the market” template needs it.
4. **The League as a paid contest.** A weekly pot paid by stakers’ fees may count as a contest or a game in some places. Check before launch.
5. **Manager limits.** Are one change a day, 10 points per change and 1 hour’s notice right? Should a manager have to hold some of the basket?
6. **The yield basket’s threshold.** Trading back at 2.5 points off 50/50 costs more trades than an ordinary Rebalancer. The simulation can test a few thresholds against funding earned.
7. **Bounce’s token value.** Can a contract read a Bounce token’s value per token on chain? This decides #6 when leverage comes.

### 6.2 Build order

1. The core (spec 1).
2. Templates and the yield basket: presets in the app plus a per-basket threshold. Nothing else new.
3. The price feed: one read-only contract per token.
4. The League, scored on chain.
5. Managed baskets: one role and one guarded function.
6. The later list, each when its condition in §4.1 is met.

## 7. Sources

- Calathus core spec v0.1, [`SPEC.md`](SPEC.md) (the core this builds on), with its simulation run on 16 Dec 2026.
- Calathus repo, SPEC.md at commit 81e9c36: §4 League, §5 Hearth, §6 Steady 2x, §7 Ember, §11 dividend dollar, §12 perp basket tokens.
- Hyperliquid project research for Calathus (16 Dec 2026): Tradion, LiquidV, Basis and Tokos, and the review of the 18 ideas.
- LiquidV: home page and llms.txt, read 16 Dec 2026 (pairs “not open yet”; prediction markets on the roadmap; trader tokens and baskets live), and its docs pages on fees, price and backing, and the conviction reward.
- Bounce Tech docs, read 16 Dec 2026: rebalancing bands, including its 2x S&P 500 token.
- Basis (usebasis.xyz) and Tokos (tokos.tech), as read for the research doc on 16 Dec 2026.
- Equinur app (equinur.xyz/app), read 23 Dec 2026 on Ink’s testnet: the eqUSD vault, its paper and onchain figures, its safety panel, and its read-only allocation table.

All five outside projects are unaudited. Funding rates and book depth move hour by hour.

---

## Appendices: designs moved from the old SPEC.md

Moved word for word from SPEC.md at commit 81e9c36. Section numbers inside them (§2.2, §3.4, §9 and so on) refer to that version. Where this spec changes them, this spec wins (for the League, see §3.3).

### Appendix A: old §4, the Funding League

#### 4.1 The idea

Basket holders who want to play **stake** their shares. Staked shares:
- **keep everything:** the stocks, their gains, dividends, and the right to unstake;
- **pay a small funding fee every day;**
- **win** if their basket is one of the week's best.

All the funding paid in a week goes into the week's pot. The pot goes to the stakers of the best baskets, by stake × how close their basket came to the top. **No tickets.** You just pay to stay in, like funding on a perp.

#### 4.2 Why staking is opt-in, not a fee on every holder

The draft idea was to tax every basket holder. Three reasons not to:
1. **Hearth's hedge and Alice's leveraged base are basket shares.** Taxing them would drain the leverage layer for a game they're not playing.
2. **A plain holder** who just wants AI Kings would pay a hidden fee for a lottery they never entered. The basket would then be worse than holding the stocks directly.
3. **A fee on everyone looks like a gambling tax on an investment product.** An opt-in contest is easier to explain and to defend (§9, legal).

#### 4.3 The week

| | |
|---|---|
| **Round** | Monday at the US open (13:30 UTC; 14:30 in winter) → the next Monday's open |
| **Score** | The basket's % change in value per share. Each end is a 30-minute average price after the open (ETF repo rule) |
| **Joining** | Stake at any time. **Your stake starts counting from the next round.** Nobody can join once a winner is visible |
| **Funding** | 0.02% a day on staked shares (≈ 0.14% a week, ≈ 7.3% a year), charged every second while counted |
| **Leaving** | Unstake at any time. Funding stops at once. You give up any prize for the round in progress, and your share of it goes to the others in your basket |

**How the funding fee is taken.** Staked shares shrink slowly: 100 shares are 99.86 shares after a week. The shares taken go to the pot. At settlement, the pot's shares are zapped out to USDT in one batch per basket, during market hours, and winners claim USDT.

#### 4.4 Who wins

We reuse the tested scoring from the ETF repo (`src/engine/league.ts`). It was stress-tested with exploits and 20,000 random rounds. The only change is the pot: it's funding, not $5 tickets.

1. **Which baskets count:**
   - staked value at the start of the round ≥ **max($500, 1% of all staked value)**;
   - at least one full round old;
   - no leveraged funds (§2.2).
2. **Distance:** D = best return − this basket's return.
3. **Top half wins:** with n baskets, k = n // 2 + 1 and m = the k-th smallest D. A basket wins if D < m. Boundary ties lose.
4. **Accuracy:** a = (1 / (1 + D/m))⁶. The best basket has a = 1. A basket halfway to the cut-off has a ≈ 0.09. That's what makes the **top basket take most of the pot**.
5. **The pot, after the take,** is split across winning baskets by **staked value × accuracy**, then inside each basket by stake.
6. **Creators** get 5% of their basket's stakers' winnings (not of their own). The ETF prototype used 10% and found backers paid creators about 1.5 points on top of the house edge, so it's halved.
7. **Take:** 10% of the pot: 5% protocol, 5% season pot (season prizes are still to design).
8. **The round is void, and the funding refunded in shares,** if there are fewer than 4 eligible baskets, every return is equal, a scored token is paused or has a stale price at a snapshot, or the keeper misses settlement for 3 days.

#### 4.5 A week in numbers

$100,000 is staked across four eligible baskets, so the pot is $100,000 × 0.14% = **$140**. After the 10% take, **$126** goes to winners.

| Basket | Staked | Return | Funding paid | D | Wins? | Accuracy | Weight | Prize | Stakers' net from the League |
|---|---|---|---|---|---|---|---|---|---|
| AI Kings | $40,000 | +4.0% | $56 | 0 | ✅ | 1.000 | 40,000 | **$120.70** | **+$64.70** |
| Chips | $20,000 | +2.5% | $28 | 1.5 | ✅ | 0.088 | 1,756 | $5.30 | −$22.70 |
| Big Tech | $30,000 | +1.0% | $42 | 3.0 | ❌ (D = m) | – | – | $0 | −$42 |
| Value | $10,000 | −1.5% | $14 | 5.5 | ❌ | – | – | $0 | −$14 |

Here n = 4, so k = 3 and m = the 3rd smallest D = 3.0. Each basket's stakers also keep its real return: AI Kings' +4% on $40,000 is +$1,600 of stock gains, separate from the League.

**What it costs a player.**
- Funding is ~7.3% a year, and on average ~90% of it comes back as prizes.
- So a player with **no skill** loses about the take, ~0.7% a year: about what an ETF charges.
- A player who picks better than average comes out ahead.

#### 4.6 Why not "winner takes all"?

The plain version is that the whole pot goes to the stakers of the single best basket. The trouble is that **anyone can make lots of small, wild baskets:**
- Someone creates 20 concentrated two-stock baskets with $1,000 each.
- One of 20 wild baskets is very likely to top the table in any given week.
- Under winner-takes-all, $1,000 of stake would collect the whole pot, paid by everyone else's funding.

Weighting by **staked value × accuracy** removes that edge:
- A $1,000 basket at the top gets a weight of 1,000, against AI Kings' 40,000.
- The minimum size (1% of all staked value) also means 20 baskets need 20% of the whole League staked.

The top basket still takes most of the pot (95.8% in the example above), so the spirit of "highest PnL wins" stays.

**Other attacks checked in the ETF prototype:**
- **Junk baskets to move the cut-off:** net −$24 to −$98, unprofitable.
- **Fake wallets backing your own basket:** just more stake at the same odds.

#### 4.7 Settlement and trust (v1)

As in the ETF repo:
- A **keeper** computes the result off-chain with the open-source engine and submits it.
- **On-chain, the contract enforces:**
  - conservation: Σ prizes + take = Σ funding collected;
  - no prize above the cap;
  - staked shares always go back to their owners.
- The inputs (prices, stakes, baskets) are **committed by hash and published**, so anyone can recompute the result.
- **If the keeper doesn't settle within 3 days,** anyone can void the round.

v2 moves scoring on-chain once an on-chain price is verified. On Elysium that price is Kinetiq's HyperCore precompile (§9.1), so there the League can be scored by the contract itself, with no keeper. The format stays exactly as above.

### Appendix B: old §5, leverage with Hearth

#### 5.1 The product

**Classic 2x** on a basket. The pricing is unchanged from v0.5:
- **Ticket price** = 1 + B × (x − 1), where x = the basket's share value now ÷ at the series start. It starts at $1.
- **The stop:** $0.25 on 2 updates in a row (basket −37.5% at 2x). The series ends, and holders keep what's left.
- **The max:** $2 for stock baskets (basket +50% at 2x), on 2 updates. The series ends and pays out.
  - v0.5 used $3, but a stock basket can take years to double.
  - A lower max ends the series sooner, so holders roll into a fresh 2x.
- **One common zero per series;** new series open as old ones end.

#### 5.2 Where the money sits

| | Holds | Whose |
|---|---|---|
| **Alice's base** | The basket shares her own money bought | **Hers.** Held for her and never lent out. It's her real exposure and her margin |
| **Hearth's hedge** | (B − 1) shares per ticket at the series start, so 1 share per ticket at 2x | Hearth's. It's both the hedge and the collateral |
| **Cash** | None needed (§5.3) | – |

#### 5.3 Why Hearth needs only $1 per $1, all in shares

At 2x, the market holds 2 shares per ticket: 1 of Alice's and 1 of Hearth's. Alice is owed 1 + 2(x − 1) = 2x − 1 per ticket. Whatever x does:

> 2 shares × x − (2x − 1) = **$1 per ticket, always Hearth's**

Everything is **paid in basket shares**, so the market never has to sell anything to pay someone. It just moves shares. A seller who wants USDT zaps out (§3.3).

**Alice $1,000 at 2x on AI Kings, share price $10.** Alice has 100 shares and Bob (Hearth) has 100 shares.

| AI Kings moves | Share price | Alice's ticket | Alice gets | Bob keeps | Bob's value |
|---|---|---|---|---|---|
| +10% | $11.00 | $1,200 | 109.09 shares | 90.91 shares | **$1,000** |
| −10% | $9.00 | $800 | 88.89 shares | 111.11 shares | **$1,000** |
| +50% (the max) | $15.00 | $2,000 | 133.33 shares | 66.67 shares | **$1,000** |
| −37.5% (the stop) | $6.25 | $250 | 40 shares | 160 shares | **$1,000** |
| **−60% in one jump** | $4.00 | $0 | 0 shares | 200 shares | **$800 (−$200)** |

v0.5 asked Hearth for $2 per $1: the hedge plus as much again in cash, so LiquidV's limited spare cash couldn't delay payouts. With our own baskets, shares move instantly, so the cash isn't needed. **The same fees and carry earn Hearth twice the return.**

#### 5.4 What Hearth earns

| Source | Rate (illustrative) | Example: Bob's $1,000 backing Alice's $1,000 |
|---|---|---|
| **Carry:** Alice pays on the boosted part, every second, in shares | T-bill + 2% ≈ **6% a year** | ≈ $60 a year |
| **Fees:** 60% of the 0.30% buy and sell fee | Per trade | ≈ $3.60 per round trip |
| **Basket gains** | 0: Hearth is market-neutral | – |

Hearth is a **lender of exposure**. It doesn't care which way the basket goes. It loses only on a jump past the stop (§5.6).

#### 5.5 Rules carried over from v0.5 (unchanged)

- **Fills:**
  - Fill at the next update: orders queue and settle at a later price, never one already seen.
  - Orders expire after `maxOrderAge`; cancelling is only allowed after that.
- **Hearth and its withdrawals:**
  - Hearth withdrawals come from **free shares only** (those not backing a live ticket). The rest waits in the queue.
  - Hearth's hedge is fixed per ticket at mint: (B − 1) shares at the series start.
- **The stop and the max:**
  - The stop and the max each need 2 updates in a row.
  - At the max, Hearth pays exactly the max boost.
- **Limits on new tickets:**
  - Mint limit: no new tickets once the live boost is above 4x (after a fall).
  - Gap guard: no new tickets when the distance to the stop is smaller than the basket's biggest recent move.
- **Fees:**
  - Fees only on the holder's own part near the stop, and a fee can never be bigger than what a seller is owed.
- **Pull payments:** `claimable` / `claim()`.
- **Sells are paused only by stale prices.** Every other guardrail pauses buys.

#### 5.6 New rules for stocks (from the stocks section v0.1, adapted)

| Rule | Why |
|---|---|
| **Weekend and holiday orders fill at Monday's first price** (buys and sells) | The real market is shut. A Sunday seller who knows bad news would otherwise exit at Friday's price at Hearth's cost |
| **Stop and max paused while the market is shut** | A thin 24/7 token price shouldn't end a series the real market will reprice on Monday |
| **The stop confirms by time while the market is open,** and never carries a half-confirmed stop into a close | Otherwise the holder carries the whole night's gap |
| **No new tickets in the hour before earnings** of any stock over 10% of the basket | Earnings gaps are the main one-jump risk for stocks |
| **Which baskets can be leveraged:** ≥ 5 stocks, none over 25%, no crypto slice, ≥ $50,000 in the basket, ≥ 4 weeks old | Diversified baskets gap less. The crypto slice moves at weekends while the stop is paused |
| **2x only at launch** | Higher boosts come after real data |
| **Any single stock moving > 30% in one update pauses the basket** until a second price agrees | Splits and bad prints |

#### 5.7 The jump problem (still open)

A one-update fall past −50% at 2x costs Hearth (the −60% row in §5.3). For stocks, the risky moment is the **Monday open after bad weekend news** or an **earnings gap**. Diversified baskets make a −50% gap very rare. The fixes being discussed are in `docs/OPEN-PROBLEMS.md` §1 (on the main branch):
- a gap reserve funded by a slice of fees;
- an exit notice for Hearth;
- listing rules;
- **Steady 2x** (§6).

#### 5.8 Fees for the leverage layer

| | Fee |
|---|---|
| Buy and sell | 0.30%: 60% to Hearth, 40% to the protocol |
| Carry | ≈ T-bill + 2% a year on the boosted part, to Hearth |
| Hedge cost | ≈ 0: Hearth deposits shares in kind |
| Zap (if paying in or out in USDT) | As §3.4 |

### Appendix C: old §6, Steady 2x (rebalanced leverage)

Classic 2x lets leverage drift (1.5x at the max, 4.2x near the stop). **Steady 2x** sells shares on the way down to stay near 2x, and buys them back on the way up with that cash, **never with new Hearth money**.

- **Band:** rebalance when leverage leaves 1.6x–2.5x.
- **Down, above 2.5x:** sell some shares to cash, held in the box.
- **Up, below 1.6x:** buy shares back, but only with that spare cash. When there's none left, it drifts like Classic.
- **Hearth never adds money.** Bob stays at $1,000 throughout.

Alice puts in $1,000, and the basket moves 10% a step (the trade-offs were worked through in the design discussion):

| | Classic 2x | Steady 2x (both ways) |
|---|---|---|
| After 4 falls (basket 0.66) | $312, at 4.2x | $384, at 2x |
| **Path A:** a 5th fall (0.59) | **Stopped at $181** | $307, still alive |
| **Path B:** instead, 4 rises back to 1.00 | **$1,000** | $819 |
| A jump that hurts Hearth | > 20% near the stop | > 40% |

Steady protects in crashes and costs Alice on dip-and-recover. Offer both, and let buyers choose. Hearth is hedged either way. **This waits for an on-chain price and swap-depth data.**
