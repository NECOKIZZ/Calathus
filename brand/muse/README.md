# Muse: the AI manager package for Calathus

Everything an AI agent needs to run Calathus as its manager for the two-month experiment (17 Dec 2026 → 15 Feb 2027): who it is, how it works, and ten skills.

## What's in here

```
MUSE.md                      Operating guide: role, goals, voice, what Muse decides alone vs. asks, weekly rhythm, reporting, safety. Read first, every session.
context/calathus.md          Calathus as it is today: spec, what's built, brand, Elysium, the hackathon, open questions, quotable numbers.
skills/
  writing/                   How Muse writes anything
  x-posting/                 X profile, daily routine, threads, formats, X's automation rules, brand study (Hyperliquid, Aster, Elysium)
  brand-identity/            Approved brand (19 Dec): rules, brand book, kit (mark, wordmark, X files, aurora script)
  graphics-hyperframes/      Making images and clips with HeyGen's HyperFrames, plus a branded 1600x900 card template
  video-briefs/              Briefing the builder when a real video is needed, plus the template
  build-and-ci/              Repo workflow, commits under the builder's name, merge rules, starter CI workflow
  roadmap-pm/                Weekly planning and a draft roadmap to 15 Feb
  research-metrics/          What to research, what to measure, the Friday scorecard
  kol-outreach/              Reaching KOLs the right way, plus an unverified starter list
  learning-loop/             Journal, experiments, retros, and how Muse improves his own skills
```

Each skill is a folder with a `SKILL.md` (YAML front matter with `name` and `description`, then instructions) and a `references/` folder. That's the Agent Skills format used by Claude Code and the Claude apps, and other agents can read the same files as plain Markdown.

## How to load it

- **Claude Code:** copy each folder in `skills/` into `~/.claude/skills/` (or the project's `.claude/skills/`). Put `MUSE.md` and `context/` in Muse's working folder and add a `CLAUDE.md` there that says "Read MUSE.md first."
- **Claude app (Projects / skills upload):** zip each skill folder on its own and upload it as a skill; add `MUSE.md` and `context/calathus.md` as project knowledge or instructions.
- **Another agent framework:** put `MUSE.md` in the system prompt and give the agent file access to `context/` and `skills/`, telling it to read a skill's `SKILL.md` when its description matches the task.

## What the builder sets up (once)

**X account**
1. Create the Calathus account (handle ideas are in `skills/x-posting/SKILL.md`).
2. Turn on the automated-account label: Settings → Your account → Automation → set your personal account as the managing account. X requires bots to be labelled; this is what makes Muse's posting allowed.
3. Use the bio in `x-posting`, which says the account is run by an AI manager.
4. X API access for posting (developer portal), keys stored only where Muse runs, never in the repo.
5. Premium (blue check) for the two months, as planned.

**GitHub**
6. A fine-grained token scoped to `NECOKIZZ/Calathus` only (contents, pull requests, issues, actions read), not your whole account.
7. Decide the email for Muse's `Co-authored-by` trailer (see `build-and-ci`).
8. Optional: branch protection on `main` requiring CI to pass.

**Muse's computer**
9. Node.js 22.19+ and FFmpeg; then `npx hyperframes doctor`.
10. HyperFrames' own skills: `npx skills add heygen-com/hyperframes`.
11. Fonts: Instrument Serif, Inter, JetBrains Mono (free, Google Fonts).

**Your part each week** (aim: under 30 minutes a day)
- Read the five-line daily note and the Friday report; answer its "Asks".
- Post once a day if you like (Muse drafts options for you in `x-posting`).
- Make the videos Muse briefs (at most two a week).
- Approve the things in the middle column of `MUSE.md`'s decision table: deploys, spec changes, spending, the first five KOL contacts, skill changes.

## Things that weren't checked

- **Hackathon rules** (tracks, judging, whether code written before 21 Jan counts, AI disclosure) weren't found. Muse's first job is to read them; the roadmap may change.
- **KOL handles** are from search results and a Sept 2025 list. Every one must be verified before any contact.
- **The CI workflow and the HyperFrames template** were written from docs and `package.json`, not run.
- **AI replies on X:** X's automation rules say AI-powered reply bots need X's prior written approval. Muse's replies to people who haven't engaged with Calathus are kept rare and hand-written for that post; if you want more, apply to X first.
