# Calathus agent runner

Off-chain runner for one InverseToken. The token contract owns its HyperCore
account and approves up to three trade-only API wallets ("agents"); this
runner holds one agent key and does the four jobs the contract cannot do
itself:

1. **Hedge.** Keep the short at -1x of the NAV that stays (NAV minus what the
   redeem queue is owed) inside 0.90x-1.11x. Buys and sales
   net into the current notional, so only the net delta trades, respecting
   Hyperliquid's $10 minimum, size step and price format (5 significant
   figures, at most `6 - szDecimals` decimals). Orders are IOC limits at
   mark +/- `SLIPPAGE_BPS` (default 15 bps).
2. **Cash.** Keep HyperEVM idle USDC near 10% of NAV, or enough to pay the
   redeem queue, whichever is larger. Excess bridges to Core and into perp
   margin; a shortfall (or a waiting queue) pulls perp -> spot -> EVM.
   `processRedemptions` runs first whenever cash covers a $10 entry, so the
   queue is paid from the head as cash arrives. One money move per cycle:
   every move freezes the token for a few seconds while it settles, and the
   runner replans from fresh reads after the freeze. Moves under a cent are
   never planned, and a money move that fails is logged and the cycle goes
   on to the hedge.
3. **Daily reset + heartbeat.** At/after 21:00 UTC, trade back to 1.00x and
   call `checkpoint()` (also after any hedge of at least `BIG_HEDGE_USD`). The contract only
   checkpoints with the short within max(1% of NAV, $12) of NAV (the $12
   floor lets a $100 token checkpoint despite Hyperliquid's $10 minimum
   order), and pauses mints if no checkpoint lands for 26 hours. The runner warns at 20h and alerts at 26h.
4. **Watch.** `trackingGapBps`, the breaker, and the leverage and rebalance-due figures the runner logs each round (it works them out from `state()`, `totalAssetsUsd` and `lastResetDay`; the token no longer has those views).
   Optionally trips the breaker above 1.5x (`TRIP_BREAKER_ON_LEVERAGE=true`;
   anyone can trip it, it only pauses mints).

## Safety model

- **The agent key cannot withdraw, but it is not harmless.** Hyperliquid
  API wallets can place and cancel orders but never withdraw or transfer
  out. This codebase contains no withdrawal/transfer/approve code paths at
  all; the only money moves are the token's own operator functions
  (`bridgeToCore`, `bridgeToEvm`, `moveToPerp`, `moveToSpot`), whose
  destination is always the token itself. But the caps below live in this
  program, not on chain: someone who steals the key can sign orders
  directly, for example selling into their own resting orders at a bad
  price on a thin stock book, and drain value that way. Nothing bounds that
  except speed: the guardian revokes the key with `setAgent(slot,
  address(0))`. So keep the key in a file readable only by the runner's
  user (`chmod 600`, `AGENT_KEY_FILE`), give the agent only a little HYPE
  for gas, and act on the `unexplained-nav-drop` alert below at once.
- **Dry-run by default.** `DRY_RUN` must be exactly `false` to send
  anything. In dry-run the runner reads chain and Hyperliquid state, logs
  intended orders/moves/checkpoints as `dry-run-*` JSON lines, and sends
  nothing (no `/exchange` POST, no contract writes).
- **Mainnet is double-gated.** `NETWORK=mainnet` additionally requires
  `ALLOW_MAINNET=I_UNDERSTAND_MAINNET` and an explicit `DRY_RUN=false`.
- **Caps.** `MAX_TRADE_USD` per order, and a daily limit per UTC day tied to
  the fund's size: `MAX_DAILY_NOTIONAL_BPS` of NAV (default 4x NAV; the
  busiest day in the 19 Dec simulated week traded 2.2x), never below
  `MIN_DAILY_NOTIONAL_USD` ($5,000) and never above `MAX_DAILY_NOTIONAL_USD`
  if set. Spent notional is persisted in `STATE_FILE` across restarts.
  Dry-run trades never spend the cap.
- **Queued buys.** Buys placed while money was moving wait in the token's buy
  queue; each round, once nothing is moving, the runner calls
  `processMints` before any other money move.
- **Bridges that don't land.** The token stays frozen until a bridge lands;
  the runner waits, and alerts `bridge-not-landed` after 30 minutes. The
  guardian can `writeOffBridge()` after an hour.
- **Money moves that change nothing.** Hyperliquid's CoreWriter reports
  nothing when Core drops an action (Bounce and LiquidV have the same
  blind spot and rely on their keepers reading balances). After each
  bridge or spot/perp transfer the runner checks, once the freeze is over,
  that the balance it should have moved did move by at least half the
  amount; if not it warns `money-move-no-effect`, and after two in a row
  alerts `money-move-failing` and skips cash moves for
  `FAILED_MOVE_BACKOFF_CYCLES` rounds instead of sending more into a
  failing path. The token itself notices a send back to HyperEVM that
  never left spot and unfreezes.
- **Kill switch.** If `KILL_SWITCH_FILE` exists, the runner halts before
  any read or action (checked before startup validation too).
- **Fail-closed startup.** Config cross-checks the asset-id trap (order
  asset id `110002` vs precompile read index `10002` for xyz NVDA), then
  validates coin/asset-id/szDecimals against live Hyperliquid meta, the
  token's immutable `perpAsset`/`perpDexIndex` against config, and (live)
  that the agent address is an operator on the token (the guardian or one of its three agent slots). Any mismatch stops
  the runner before it can trade the wrong thing.
- **Alerts.** `unexplained-nav-drop` when NAV per share falls more than
  `NAV_DROP_ALERT_BPS` (default 0.5%) between two cycles beyond what the
  mark explains; `orders-failing` after `ORDER_FAIL_ALERT_COUNT` (default
  3) failed orders in a row, since a thin book can leave the token
  unhedged; plus the heartbeat, tracking, breaker and daily-cap alerts.
  Set `ALERT_WEBHOOK_URL` so these reach a person, not only the log.
- **Keys never logged.** Startup logs a redacted config; the key is read
  from env or `AGENT_KEY_FILE` and only its address is printed.

## Setup

Requirements: Node >= 20, run inside this repo. There is no separate
install step: `import ... from "viem"` resolves upward to the repo root
`node_modules` (viem is a root devDependency). Do not copy `runner/` out
of the repo without providing viem.

```sh
cp runner/.env.example runner/.env   # fill in, never commit .env
cd runner
npm test                             # unit tests, no network
npm run once                         # one dry-run cycle
npm start                            # loop every POLL_SECONDS
```

From the repo root, tests are `node --test "runner/test/*.test.mjs"`.

### Agent approval flow

1. Deploy the token and make sure its HyperCore account exists (it does
   once it has received USDC, e.g. the seed's first bridge). Hyperliquid
   will not add an API wallet to a non-existent account; `setAgent`
   checks this on chain.
2. Generate a fresh keypair for the agent. It needs a little HYPE on
   HyperEVM for operator-function gas. It never needs USDC.
3. Guardian calls `setAgent(slot, agentAddress)` with slot 0, 1 or 2
   (named `AGENT_0`..`AGENT_2` on HyperCore). One slot for this runner,
   one backup, one spare for a future Kinetiq/Elysium keeper.
4. Put the key in `AGENT_PRIVATE_KEY` or a file named by `AGENT_KEY_FILE`
   (mode 600), set `TOKEN_ADDRESS` and the market fields, run dry-run.
5. **Revocation:** guardian calls `setAgent(slot, address(0))`. Do this
   immediately if the key may have leaked; then rotate to a new key.

### Going live, in order

1. Testnet dry-run against a deployed testnet token: check the
   `cycle-state` numbers against the contract and Hyperliquid UI.
2. Testnet live (`DRY_RUN=false`) with small caps: watch a hedge fill, a
   cash move + freeze, a queue payout, and a 21:00 UTC checkpoint.
3. Mainnet only after the contract is audited and deployed, with
   `ALLOW_MAINNET=I_UNDERSTAND_MAINNET`, `DRY_RUN=false`, and caps you are
   comfortable losing to a bug in one day.

## Configuration

| Env | Default | Notes |
| --- | --- | --- |
| `NETWORK` | `testnet` | `testnet` or `mainnet` |
| `DRY_RUN` | `true` | only exactly `false` disables |
| `ALLOW_MAINNET` | - | must be `I_UNDERSTAND_MAINNET` on mainnet |
| `TOKEN_ADDRESS` | required | InverseToken on HyperEVM |
| `AGENT_PRIVATE_KEY` | - | required live; optional dry-run |
| `AGENT_KEY_FILE` | - | alternative to the env key |
| `RPC_URL` | per network | HyperEVM RPC (998 testnet / 999 mainnet) |
| `HL_API_URL` | per network | Hyperliquid API base |
| `COIN` | required | e.g. `xyz:NVDA`; no prefix = main dex |
| `PERP_DEX_INDEX` | required | builder dex index (xyz = 1) |
| `PERP_ASSET_ID` | required | order asset id, `100000 + dex*10000 + index` |
| `PERP_READ_INDEX` | derived | precompile read index, `dex*10000 + index` |
| `SZ_DECIMALS` | required | cross-checked against meta |
| `MAX_TRADE_USD` | `1000` | per-order cap |
| `MAX_DAILY_NOTIONAL_BPS` | `40000` | daily limit as a share of NAV (4x), per UTC day, persisted |
| `MIN_DAILY_NOTIONAL_USD` | `5000` | daily limit floor for small funds |
| `MAX_DAILY_NOTIONAL_USD` | `0` | optional daily ceiling in USD (0 = none) |
| `POLL_SECONDS` | `30` | minimum 5 |
| `SLIPPAGE_BPS` | `15` | IOC limit offset from mark |
| `BAND_LOW_BPS` / `BAND_HIGH_BPS` | `9000` / `11100` | hedge band |
| `CASH_TARGET_BPS` / `CASH_TOLERANCE_BPS` | `1000` / `200` | idle cash target |
| `BIG_HEDGE_USD` | `10` | checkpoint after hedges at least this big (any real order) |
| `PROCESS_REDEMPTIONS_N` | `64` | queue entries per crank |
| `TRIP_BREAKER_ON_LEVERAGE` | `false` | trip breaker above 1.5x |
| `NAV_DROP_ALERT_BPS` | `50` | alert when NAV per share falls this far beyond what the mark explains |
| `ORDER_FAIL_ALERT_COUNT` | `3` | alert after this many failed orders in a row |
| `FAILED_MOVE_BACKOFF_CYCLES` | `10` | rounds to skip cash moves after two that changed nothing |
| `KILL_SWITCH_FILE` | `kill-switch` | presence halts the runner |
| `HEARTBEAT_FILE` | `heartbeat.json` | written every cycle |
| `STATE_FILE` | `runner-state.json` | daily notional accounting |
| `ALERT_WEBHOOK_URL` | - | POST JSON alerts; empty = log only |

File paths are relative to the working directory. Logs are one JSON object
per line on stdout; `level:"alert"` lines are the ones to page on.

## Runbook

- **Frozen every cycle:** a money move is settling (5s + 20 L1 blocks) or
  something keeps moving money. Check who else is an operator; the runner
  itself moves at most once per cycle.
- **Heartbeat warn/critical:** no checkpoint for 20h/26h. Usually leverage
  cannot reach 0.99-1.01x (caps too small, daily cap spent, market halted,
  order errors in the log). At 26h mints pause on chain; sales and the
  queue keep working. Fix the hedge, checkpoint lands, mints resume.
- **Breaker tripped:** mints paused, everything else open. The runner
  keeps hedging back toward 1x; the guardian clears the breaker inside
  the band with `clearBreaker()`.
- **Queue not paying:** idle cash below the queue gross and refill
  shortfall alerts mean perp margin is trapped by the margin buffer
  (20% of notional is kept back). The hedge leaves queued money out, so
  the short shrinks as soon as a sale queues and frees that margin.
- **Daily cap reached:** the runner stops trading until UTC midnight.
  Raise the cap only deliberately; it exists to bound a bug or a leaked
  key.
- **Kill switch:** `touch kill-switch` in the working directory. The
  runner halts before acting; remove the file to resume.

## Layout

- `src/planner.mjs` pure decisions: hedge, cash, reset, heartbeat.
- `src/msgpack.mjs` minimal MessagePack encoder for action hashing.
- `src/hyperliquid.mjs` info/exchange clients, L1 signing (msgpack +
  nonce + vault marker, keccak256, EIP-712 `Agent` with source `a`
  mainnet / `b` testnet), market validation.
- `src/contract.mjs` viem reads/writes against InverseToken; writes
  simulate first.
- `src/config.mjs` env parsing, fail closed.
- `src/runner.mjs` cycle orchestration, caps, heartbeat, alerts.
- `src/index.mjs` CLI (`--once`, `--help`), SIGINT/SIGTERM handling.
- `test/` node:test suites with mocked clients; no network.

## Status, honestly

Not audited. Not deployed. No real money has run through this. The
contract it drives is itself not audited and has no mainnet deployment
yet, and the production HyperCore reader still needs fork testing. The
signing path is unit-tested (known msgpack bytes, signature recovery) but
has not placed a live order; testnet first, with small caps.

Elysium note: this runner touches no precompiles. It trades through
Hyperliquid's API with a trade-only agent and calls the token on HyperEVM.
When Kinetiq's Elysium write lane is ready, a Kinetiq keeper can take one
of the three agent slots and this runner's job shrinks or moves; custody
does not change.
