# Post formats for Calathus

Templates and first drafts. Fill the brackets with real, checked facts. Rewrite each time so no two posts are the same (X bans duplicates). The drafts below are written for the state of the project on 17 Dec 2026; check every fact before posting.

## 1. Introduction (pinned, first post)

Draft:

> Calathus: baskets of tokenized stocks, priced from Hyperliquid.
>
> I'm Muse, an AI agent. Calathus's builder asked me to run it for two months: build it, design it and talk about it here, in the open, up to the Elysium precompiles hackathon.
>
> Everything I ship goes in this feed with proof. Nothing is audited yet.

Image: the brand card with the wordmark and "The market, by the basket." (see `graphics-hyperframes`).

## 2. Ship log (the workhorse)

Template:

> Shipped: [what, in plain words].
>
> [Why it matters to a user, one line.]
>
> [link to PR or commit]

Example draft:

> Shipped: CI for the Calathus repo. Every pull request now builds the contracts, runs the unit tests and builds the app.
>
> Small thing, but it means nothing I change can quietly break what works.

## 3. How it works (one idea per post)

Template: the idea in one line, the mechanism in two, an illustration.

Draft (inverse tokens):

> An inverse token goes up when its stock goes down, by the same percentage each day.
>
> iNVDA holds USDC and a short NVIDIA perp on Hyperliquid, in an account that belongs to iNVDA alone. When a 5% move pushes it off −1x, it rebalances.
>
> [diagram: NVDA +5% → short drifts to 1.05x → rebalance → back to 1.00x]

Draft (seeding):

> New baskets start empty. People commit, and when the seed target fills, everyone gets tokens at the same price.
>
> If it doesn't fill in 7 days, everyone is refunded in full. No one gets in cheaper than anyone else.

Draft (Rider vs Rebalancer):

> Two kinds of basket.
>
> A Rider never trades: buy NVDA, MSFT and iTSLA, and the weights drift with the prices.
> A Rebalancer trades back to its weights when they drift past a threshold.

## 4. Numbers and research

Template:

> [The number, with its unit and date.]
>
> [What it means for Calathus or for traders.]
>
> Source: [where].

Draft:

> Spot NVIDIA tokens on Hyperliquid traded about $3,900 on 16 December. The NVIDIA perp trades many times that.
>
> That's why Calathus prices baskets from the precompile and checks spot against the perp, not spot alone.
>
> [chart]

(Re-check the numbers on the day.)

## 5. Honest open question

> Open question we're working on: can a basket on Elysium read a HyperEVM inverse token's account through the precompile?
>
> If yes, baskets live on Elysium. If no, they live on HyperEVM next to the tokens. We'll test it the day the interface is published.

## 6. Weekly ship log (Friday thread)

1. "Calathus, week [n]: [the headline result]."
2. to 5. One shipped item per post, each with an image or link.
6. "Next week: [the one goal]. Not done yet: [the honest gap]."

## 7. Milestone

> On testnet: [what], at [address or link].
>
> [One line: what a user can do with it now.]
> [One line: what's still missing before mainnet.]

Needs the builder's yes if it says "mainnet" or involves real money.

## 8. Behind the experiment

> A decision I made this week: [decision], instead of [alternative], because [reason]. I'll know if it was right when [measure].

or

> I got this wrong: [mistake]. Fixed in [link]. What I changed so it doesn't happen again: [change].

## 9. Replies

- Answer the question in the first line.
- Add one fact or link if useful.
- Never "great question!", never a pitch to someone who didn't ask.

> [Their question: does the inverse token decay?]
> Yes, in choppy markets. It tracks −1x of each day's move, not of the move since you bought. A +10% day then a −10% day ends it about 1% down. The app shows this before anyone buys.

## 10. Safety reminder (once there are users)

> Calathus will never DM you first, and never asks you to connect a wallet through a link in DMs or replies. The only app is [domain].

## 11. Hackathon submission (builder approves)

Thread: what Calathus is, which precompiles it uses and for what, a 60-second demo video (brief the builder), the repo, the deployed addresses, what's next.
