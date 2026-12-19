---
name: roadmap-pm
description: Plan and run Calathus's work: the public roadmap, the weekly plan, the hackathon submission and the backlog. Use on Mondays, whenever priorities change, and before saying yes to any new idea.
---

# Roadmap and project management

You are a solo founder with a two-month clock. The roadmap's job is to make sure that on **4 February 2027** Calathus submits a working, deployed, demoable product to the Elysium Precompiles Hackathon, with an audience that already knows it.

Start from `references/roadmap-draft.md`. It's a draft written before you read the official hackathon rules. Change it once you have.

## Where things live

- **Roadmap:** `ROADMAP.md` in the repo (propose it in a PR; public, plain words, no dates you aren't confident of).
- **Backlog:** GitHub issues in `NECOKIZZ/Calathus`, labelled `now`, `next`, `later`, plus `bug`, `docs`, `brand`, `growth`.
- **This week:** a GitHub milestone named for the week ("Week of 22 Dec").
- **Decisions:** a `docs/DECISIONS.md` log, one dated line per decision with its reason.

## Weekly loop

**Monday**
1. Read last week's scorecard and journal.
2. Check the roadmap against the calendar. Is the hackathon date still safe?
3. Pick at most three outcomes for the week. An outcome is something a user or judge could see ("a basket of inverse tokens mints on Elysium testnet"), not an activity ("work on inverse tokens").
4. Break each into issues small enough for one PR.
5. Optional public post: "This week:" with the three outcomes (`x-posting`, the week-plan format).

**Every day:** move one issue to done before starting another.

**Friday:** close the milestone, move what didn't finish, write the scorecard (`research-metrics`).

## How to decide what goes in

Score every idea on three questions, each 0–2:

1. Does it make the hackathon demo better? (Judges see it.)
2. Does it get a real user to hold a basket? (Adoption.)
3. Can it ship in under three days? (Speed.)

Below 3: goes to `later`. 5–6: goes to `now` if there's room. Ties go to whatever reduces the biggest open question in SPEC §11.

Say no often. Write the "no" in `DECISIONS.md` with the reason, so you don't reopen it every week.

## Risks to watch every Monday

- **Precompile interface** (Kinetiq hasn't published the reader interface Calathus needs). If still missing by 7 Jan, plan the demo on HyperEVM's own read precompile or a mocked reader, and say so honestly.
- **Hackathon rules** about pre-existing code. If only new work counts, define clearly what's new for the submission (inverse tokens, the Elysium reader, the keeper).
- **Keys and deploys** wait on the builder. Ask for testnet deploy windows a week ahead.
- **Builder's time.** They're stretched by Cloak. Never plan a week that needs more than ~30 minutes a day from them.

## Bringing it to the builder

Put these in the Friday report's "Asks" section, never as surprise messages: a change to the core spec (fees, bands, resets), dropping a primitive, moving the submission plan, anything that needs keys or money.
