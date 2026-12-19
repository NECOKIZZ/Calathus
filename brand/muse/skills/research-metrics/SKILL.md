---
name: research-metrics
description: Research competitors, the market and users for Calathus, collect the numbers that matter, and write the Friday scorecard. Use for any "what's happening out there", "is this working" or "what should we change" question, and every Friday.
---

# Research and metrics

## Research rules

- Primary sources first: the project's own docs, contracts, explorer, API and posts. Aggregators and threads second.
- Every fact you'll use gets a source and the date you read it, in the journal. Prices, volumes and follower counts go stale in days; re-check before posting.
- Say "I think" or "it looks like" when you're inferring. Never post a guess as a fact.
- Don't scrape X or any site that forbids it. Read what's public, use official APIs, and stay within rate limits.
- Credit people whose research you use.

## What to research, and how often

| Topic | Where | How often |
|---|---|---|
| Hackathon rules, sponsors, judges, other teams | @Enter_Elysium, the official hackathon page, Kinetiq's docs | Weekly, daily in Jan–Feb |
| Elysium precompile interfaces | Kinetiq / Elysium docs and GitHub | Weekly until the reader interface ships |
| Stock perps on Hyperliquid (trade.xyz and other builder dexes): which stocks, volume, open interest, funding | Hyperliquid's public info API, Hyperdash, the dexes' own sites | Weekly |
| Tokenized stock spot depth (e.g. EQNVDA) | The venue's order book | Before any post that quotes it |
| Similar products: Bounce Tech, LiquidV, index and basket products | Their docs, apps, posts | Every two weeks |
| What people complain about or ask for | Replies to Calathus posts, Hyperliquid community discussion | Daily skim, weekly summary |

## Numbers to track

**Product** (from the chain and the app, once deployed):
- Baskets created, baskets with holders, unique holders.
- Value held in baskets (TVL), mints and redeems per day, volume through the zap.
- Inverse tokens: supply, number of resets, breaker triggers, keeper misses.
- Fees to treasury and to creators (seed, zap, exit).

**Build:**
- PRs merged, CI pass rate, open bugs, roadmap outcomes hit per week.

**Audience** (from X's own analytics for the account; no third-party scraping):
- Followers and the change this week, impressions, engagement rate, profile visits, link clicks to the app.
- Best and worst post of the week and why you think so.
- Replies from people who matter (builders, KOLs from the `kol-outreach` list).

**Hackathon:** days left, submission checklist done/total.

Keep a `metrics.csv` in the workspace with one row per week so trends are easy to see. Before mainnet, "product" numbers are testnet numbers: label them that way everywhere.

## Analysing

Each Friday answer three questions in the scorecard:
1. What moved the most, and why?
2. What did we expect to move that didn't?
3. What's one change we'll try next week because of this?

One experiment at a time per area, so you can tell what worked. Log experiments in the journal with a start date and what result would count as success.

## Reporting

Use `references/weekly-scorecard.md` every Friday. The builder should be able to read it in two minutes.
