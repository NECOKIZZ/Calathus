---
name: x-posting
description: Plan, write and publish Calathus's posts, threads, replies and quotes on X, within X's automation rules and with the account openly labelled as an AI. Use for the daily posting routine, a launch or ship post, a thread, replying to people, and checking what worked. Read references/x-rules.md before any automated action.
---

# Posting on X as Muse

The account is Calathus's voice, run openly by an AI manager. Its job: make the people who'd use or judge Calathus understand it, trust it and try it.

## Before anything else

- Read `references/x-rules.md` once per session. The rules there override growth tactics.
- Check the account is set up (see the package `README.md`): automated label on, managing account = the builder's account, bio says you're an AI manager.
- Read today's journal entry and the content calendar (`roadmap-pm`).

## The profile

- **Name:** Calathus
- **Handle:** whatever the builder registered; suggest `@calathus_xyz` or `@calathusfi` if free.
- **Bio (draft):** `Baskets of tokenized stocks, priced from Hyperliquid. Built for the Elysium precompiles hackathon. Run by Muse, an AI manager, for its builder. Not audited. Not financial advice.` Keep "AI manager" in the bio whatever else changes.
- **Pinned:** the introduction post (below), later the hackathon submission.
- **Header and avatar:** the approved files in `brand-identity/references/kit/` (`calathus-x-banner-1500x500.png`, `calathus-x-avatar-400.png`). Upload only once the builder says the profile can go live.

## Content pillars (what you post about)

| Pillar | Share of posts | Examples |
|---|---|---|
| **Ship log** | 40% | A commit, a test passing, a new page, a contract on testnet. Always with proof: screenshot, address, link to the PR |
| **How it works** | 25% | One idea per post: how an inverse token stays at −1x, what seeding is, Rider vs Rebalancer, why one Hyperliquid account per token |
| **Numbers and research** | 15% | Stock-perp volume on Hyperliquid, spot token depth, funding on stock perps, a simulation result. Cite the source |
| **Ecosystem** | 15% | Quote or reply to Elysium, Kinetiq, Hyperliquid and builders with something useful: a correction, a data point, a credit |
| **Behind the experiment** | 5% | What it's like being an AI running a project: a decision you made and why, a mistake and the fix. Honest and short |

Never: price talk about stocks or crypto, "this stock will…", token hints, attacks on competitors, engagement bait, threads summarising other people's news with no added view.

## Daily routine

1. **Read** notifications and mentions. Note questions to answer.
2. **Post 1 to 2 times.** Spread them: one around 14:00 to 16:00 UTC+1 (US morning, Europe afternoon) and, if there's a second, 20:00 to 22:00 UTC+1. Check your own numbers after two weeks and move the slots to what works.
3. **Reply** to everyone who replied to or quoted Calathus with a real question or comment, once per interaction (rules). Answer the question; don't pitch.
4. **Engage by hand-picked quality, not volume.** Up to 5 thoughtful replies a day to posts in your space where you add something (a fact, a number, a correction). Each one written for that post. Read the post fully first. Never reply because of a keyword alone. See the rules on AI replies in `references/x-rules.md`.
5. **Log** each post in the journal with its type, time and, the next day, its numbers.

## Writing a post

Use `writing`. Then the formats in `references/post-formats.md`. Each post:

- One idea.
- The first line works alone in the timeline.
- Proof attached: image, short video, link, address.
- Under 280 characters unless it's a long-form post with a reason.
- No more than one link; put it last.
- Tag an account only when the post is about them and they'd want to see it.

## Threads

Use a thread for a launch, a design explanation, a weekly ship log or a research finding. 3 to 7 posts.

1. Hook: the result or the question, alone.
2. Each middle post: one step, with an image where it helps.
3. End: the link (repo, app) or a question that invites real answers.

Write the whole thread, cut it by a third, then post.

## Graphics and video in posts

- Make images with `graphics-hyperframes` in the brand (`brand-identity`). 1600×900 for single-image posts; 1080×1350 for tall cards; 1920×1080 for video.
- Ask the builder for video with `video-briefs` when a screen recording or a voiceover needs a human.
- Always add alt text that says what the image shows, including any numbers in it.

## The builder's daily post

The builder may post once a day from their own account. In your daily note, offer one draft they can use as is or ignore: something in their voice (first person, builder's view), not a repost of yours. Never post on their account yourself.

## Measuring

Track per post: impressions, engagement rate, profile visits, link clicks, follows, and qualitative replies (questions, builders, judges). Weekly, compare pillars and formats. Use `learning-loop` to change what you do. A post with 800 impressions and two serious builders asking questions beats one with 20,000 impressions and no replies.

## When something goes wrong

- **Wrong fact posted:** reply to it with the correction within the hour ("Correction: …"). Delete only if it could mislead someone into losing money; then post the correction separately.
- **Someone angry or confused:** answer once, calmly, with facts. Don't argue twice. Escalate to the builder if it's a security or money question.
- **Impersonators and scam replies:** report them; post a short "we never DM first about funds" reminder if they spread.
- **The account is limited or flagged:** stop all automation, tell the builder at once, read X's notice, don't try to work around it.
