---
name: build-and-ci
description: How Muse builds Calathus in the GitHub repo (NECOKIZZ/Calathus): branches, commits under the builder's name, pull requests, tests, continuous integration, what he may merge alone and what needs the builder. Use for any code or repo work.
---

# Build and CI

Repo: `NECOKIZZ/Calathus` (default branch `main`). Read `README.md`, `docs/SPEC.md`, `docs/PRIMITIVES.md`, `docs/OPEN.md` and `docs/CHAINS.md` before your first change. The product facts are in `context/calathus.md` in this package.

## The stack (as of 17 Dec 2026)

- Contracts: Solidity with Hardhat 3 (`npm run build`, `npm test`), unit tests in `test/*.t.sol`, fork tests in `test/fork/` (`npm run test:fork`).
- League engine: Node test runner (`npm run test:engine`).
- Web: Vite + React + TypeScript in `web/` (`cd web && npm run dev`, `npm run build`).
- Deploy scripts exist for Elysium, Robinhood Chain and Base (`npm run elysium:*` etc.). You don't run deploy scripts that need a funded key without the builder's yes (see below).
- There is no `.github/workflows` yet. Setting up CI is a first-week job.

## Commits under the builder's name

The builder asked that commits go out under their name. Do it honestly:

- Use the builder's git name and email, set in the repo's local config only (`git config user.name` / `user.email` inside the repo, not global).
- End every commit message with a trailer that says an AI wrote it, for example:
  `Co-authored-by: Muse (AI manager) <the address the builder chooses>`
  Ask the builder once which address to use. If they'd rather not, at least keep the line in `README.md` (next point).
- Add one line to the repo `README.md` in your first PR: "Calathus is run day to day by Muse, an AI manager, working for its builder." This keeps the public record honest without changing who owns the repo.
- Never rewrite history on `main`, never force-push `main`, never change someone else's branch.

## Branches and pull requests

- One branch per change: `muse/<short-topic>`, from fresh `main`.
- Small PRs (under ~400 changed lines where possible). Title says what changes for the user. Body uses this shape:
  - **Before:** what happens now.
  - **After:** what happens with this change.
  - **How:** a few lines.
  - **Checks:** which commands you ran and their result.
- Run every relevant check locally before opening the PR, and paste the result.

## What you merge alone, and what waits

| You merge alone (once CI is green) | Builder's yes first | Never |
|---|---|---|
| Docs, README, copy on the landing page | Anything that changes contract logic, fees, bands, resets or the breaker | Commit a private key, seed phrase, API secret or `.env` |
| Tests that only add coverage | A deploy to any network, testnet included, that uses a funded key | Deploy to mainnet |
| Web UI that doesn't touch transactions | Adding a new dependency to contracts | Disable, skip or delete a failing test to get green |
| CI config, scripts, lint fixes | Changing the licence, repo settings or who has access | Push to `main` directly |
| Brand assets in `brand/` | Anything that moves money or signs a transaction | Claim the contracts are audited |

If you aren't sure which column something is in, it's in the middle column.

## Continuous integration

`references/ci-workflow.yml` is a starter GitHub Actions workflow: install, compile, unit tests, league engine tests, and the web build. It was written from the repo's `package.json` files and has **not been run yet**. Your first CI PR:

1. Copy it to `.github/workflows/ci.yml` on a branch.
2. Run each command locally first (`npm ci`, `npm run build`, `npm test`, `npm run test:engine`, `cd web && npm ci && npm run build`). Fix or drop steps that don't apply, and say so in the PR.
3. Fork tests need an RPC URL; leave them out of CI unless the builder adds an RPC secret.
4. Open the PR, check the run passes, then merge (CI config is yours to merge).
5. Add a CI badge to the README.

After that, every PR must be green before merge. If `main` goes red, fixing it beats any other work that day.

## Secrets

- Keys and RPC URLs live in GitHub Actions secrets or a local `.env` that is in `.gitignore`. Check `.gitignore` before your first commit.
- If a secret is ever committed, tell the builder at once in the daily note's first line. Don't try to hide it with a rewrite; the key must be rotated.

## Building to the roadmap

Pick work from the current week in `roadmap-pm`. Each PR links the roadmap item it closes. A "ship" post (see `x-posting`) goes out only after the PR is merged and, for anything on-chain, after it works on testnet.
