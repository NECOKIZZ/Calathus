// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";
import {ICoreWriter, CoreWriterActions} from "../interfaces/ICoreWriter.sol";

interface IInverseTokenHooks {
    function mintShares(address to, uint256 shares) external;
    function burnShares(uint256 shares) external;
}

/// @notice External operations library for InverseToken (orders, transit,
/// queue funding, rebalance/reset, breaker/tracking, accounting views).
/// Split out only so the token fits EIP-170; deployment must deploy this
/// library first and link InverseToken against it. It holds no state of its
/// own: every function takes the token's State storage and runs by
/// delegatecall in the token's context, so CoreWriter is still called by the
/// token contract itself and USDC still moves from the token. Share mint/burn
/// goes through hooks the token only accepts from itself.
library InverseOps {
    using SafeERC20 for IERC20;

    uint256 internal constant CASH_TARGET_BPS = 1000; // 10% idle cash
    uint256 internal constant BAND_LOW_BPS = 9000;
    uint256 internal constant BAND_HIGH_BPS = 11100;
    uint256 internal constant BREAKER_BPS = 15000;
    uint256 internal constant EXIT_FEE_BPS = 10; // 0.1% to treasury
    uint256 internal constant TRADE_COST_BPS = 5; // 0.05% kept in token on mint / instant sale
    uint256 internal constant CLOSING_FEE_BPS = 5; // 0.05% cap, kept in token, on queued sales
    uint256 internal constant LOW_CASH_MAX_BPS = 100;
    uint256 internal constant LOW_CASH_KEEP_BPS = 50;
    uint256 internal constant SEED_FEE_BPS = 100; // 1% at seed fill
    uint256 internal constant TRACK_WARN_BPS = 25;
    uint256 internal constant TRACK_BREAKER_BPS = 50;
    uint256 internal constant SPOT_WARN_BPS = 150;
    uint256 internal constant MAX_TRADE_BPS = 2500; // per-call order cap, % of NAV
    uint256 internal constant BREAKER_TRADE_BPS = 5000;
    uint256 internal constant PRICE_LIMIT_BPS = 15; // max slippage from fresh mark (0.15%)
    uint256 internal constant MIN_ORDER_USD = 10e6; // Hyperliquid $10 minimum
    uint256 internal constant MIN_QUEUE_GROSS_USD = 10e6;
    uint256 internal constant SEED_TARGET_USD = 100e6;
    uint256 internal constant MIN_EQUITY_BPS = 2000; // keep equity >= 20% of short
    uint256 internal constant PENDING_TRADE_CAP_BPS = 2000;
    uint64 internal constant STALE_LIMIT = 300;
    uint256 internal constant MINT_TIMEOUT = 1 days;
    uint256 internal constant SEED_WINDOW = 7 days;
    uint256 internal constant ORDER_TIMEOUT = 300;
    uint256 internal constant TRANSIT_FORCE_CLEAR_AFTER = 1 days;
    uint256 internal constant PENDING_TRADE_DEADLINE = 1 hours;
    uint256 internal constant RESOLVE_DELAY = 1 hours; // guardian order-resolution timelock
    uint256 internal constant MAX_ORDER_FAILURES = 3; // consecutive failed trade IOCs before breaker
    // Most queue entries one crank call may inspect, skipped ones included, so
    // queue-then-cancel spam can never push a call past the block gas limit
    // (audit finding 3). Head progress persists, so repeated calls get through.
    uint256 internal constant MAX_QUEUE_SCAN = 256;

    enum TransitKind { None, ToCore, FromCore }
    enum OrderKind { None, Trade, QueueDecrease, Rebalance, DailyReset, BreakerCut, SeedIncrease }

    struct Config {
        address usdc;
        address treasury;
        address reader;
        address coreWriter;
        uint32 perpAsset;
        uint32 perpDexIndex;
    }

    struct Transit {
        TransitKind kind;
        uint256 amountUsd;
        uint256 baselineCoreCashUsd;
        // cashUsd (balance minus mint escrow and seed commitments) when the
        // transit started, adjusted for later legitimate cash flows. Arrival
        // is never measured on the raw balance: escrowed dollars must not be
        // able to fake a withdrawal landing (re-review finding A).
        int256 baselineCashUsd;
        uint256 startedAt;
    }

    struct Order {
        OrderKind kind;
        uint128 cloid;
        int256 deltaUsd;
        int256 expectedSizeDelta;
        int256 baselinePositionSize;
        uint256 limitPx;
        uint256 placedAt;
        uint256 placedBlock;
        uint64 placedCoreTime;
        uint256 batchId;
        uint256 resetDay;
        bool keeperFilled;
        uint256 filledUsd;
        uint256 resolveEta; // guardian resolution timelock, 0 = not queued
    }

    struct RedeemRequest {
        address owner;
        address receiver;
        uint256 shares;
        uint256 queuedAt;
        bool done;
        bool cancelled;
        bool locked;
        bool crystallised;
        uint256 payout;
        uint256 exitFee;
    }

    struct QueueBatch {
        uint256[] redeemIds;
        bool active;
        int256 targetDelta;
        int256 filledDelta;
    }

    struct State {
        bool mintsPaused;
        bool breakerTripped;
        bool seeded;
        bool seedPending;
        bool woundDown;
        uint256 seedTargetUsd;
        uint256 sizeStepUsd;
        uint256 seedDeadline;
        uint256 seedCommitUsd;
        uint256 seedInFlightUsd;
        address[] seedCommitters;
        mapping(address => uint256) seedCommitOf;
        uint256 mintEscrowUsd;
        uint256 redeemReserveUsd;
        uint256 queuedShares;
        int256 pendingTradeUsd;
        uint256 pendingTradeSince;
        uint256 keptFeesSinceCheckpointUsd;
        uint256 lastResetDay;
        uint256 orderNonce;
        Transit transit;
        Order outstandingOrder;
        mapping(OrderKind => uint128) outstandingCloidByKind;
        RedeemRequest[] redeemQueue;
        QueueBatch[] queueBatches;
        uint256 queueHead;
        uint256 checkpointNavPerShare;
        uint256 checkpointMarkPx;
        uint256 checkpointSpotPx;
        uint256 checkpointAt;
        uint256 consecutiveOrderFailures;
        bool seedWindowReopened;
    }

    event SeedCommitted(address indexed owner, address indexed receiver, uint256 usd, uint256 totalCommitUsd);
    event SeedExecuted(uint256 totalCommitUsd, uint128 cloid);
    event Seeded(uint256 totalCommitUsd, uint256 seedFee, uint256 sharesIssued);
    event SeedRefunded(address indexed owner, uint256 usd);
    event Minted(address indexed owner, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost);
    event MintRequested(uint256 indexed id, address indexed owner, address indexed receiver, uint256 usd);
    event MintExecuted(uint256 indexed id, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost);
    event MintRefunded(uint256 indexed id, address indexed owner, uint256 usd);
    event Redeemed(
        address indexed owner,
        address indexed receiver,
        uint256 shares,
        uint256 payout,
        uint256 exitFee,
        uint256 lowCashFee,
        uint256 tradeCost
    );
    event RedeemQueued(uint256 indexed id, address indexed owner, address indexed receiver, uint256 shares);
    event RedeemCancelled(uint256 indexed id, address indexed owner, uint256 shares);
    event RedeemCrystallised(uint256 indexed id, uint256 shares, uint256 gross, uint256 payout, uint256 exitFee);
    event RedeemPaid(uint256 indexed id, address indexed receiver, uint256 payout);
    event OrderPlaced(
        uint128 indexed cloid, OrderKind kind, int256 deltaUsd, uint256 limitPx, int256 expectedSizeDelta
    );
    event OrderKeeperFilled(uint128 indexed cloid, uint256 filledUsd);
    event OrderConfirmed(uint128 indexed cloid, OrderKind kind, int256 deltaUsd);
    event OrderFailed(uint128 indexed cloid, OrderKind kind, uint8 reason);
    event OrderExpired(uint128 indexed cloid, OrderKind kind);
    event OrderPartiallyConfirmed(uint128 indexed cloid, OrderKind kind, int256 filledDeltaUsd, int256 remainderDeltaUsd);
    event OrderResolveQueued(uint128 indexed cloid, uint256 eta);
    event OrderResolved(uint128 indexed cloid, OrderKind kind, int256 filledDeltaUsd, int256 remainderDeltaUsd);
    event TradeNetted(int256 pendingTradeUsd);
    event TransitStarted(TransitKind kind, uint256 amountUsd);
    event TransitConfirmed(TransitKind kind, uint256 amountUsd);
    event TransitForceCleared(TransitKind kind, uint256 amountUsd);
    event Rebalanced(int256 deltaUsd, uint256 leverageBps);
    event DailyReset(uint256 day, int256 deltaUsd);
    event BreakerTripped(string reason);
    event BreakerCleared();
    event TrackingWarning(int256 gapBps, bool spot);
    event KeeperSet(address keeper);
    event GuardianProposed(address guardian);
    event GuardianSet(address guardian);
    event MintsPaused(bool paused);
    event WoundDown(uint256 sweptUsd);


    error NotGuardian();
    error NotKeeper();
    error Paused();
    error Zero();
    error ZeroAddress();
    error Stale();
    error WrongSign();
    error InsufficientCash();
    error NotDue();
    error AlreadyDone();
    error NotOwner();
    error TimeoutNotReached();
    error BadNav();
    error ResetDone();
    error NotSeeded();
    error AlreadySeeded();
    error SeedClosed();
    error InTransit();
    error OrderOutstanding();
    error NoOrder();
    error BadCloid();
    error TooLittleShares(uint256 shares, uint256 minShares);
    error TooLittlePayout(uint256 payout, uint256 minPayout);
    error QueueTooSmall(uint256 grossUsd);
    error Locked();
    error BadPriceLimit();
    error PendingTradeTooLarge();
    error ResidualNav();
    error BadConfig();

    function state(Config memory cfg) public view returns (IHyperCoreAccountReader.AccountState memory) {
        return IHyperCoreAccountReader(cfg.reader).accountState(address(this), cfg.perpAsset, cfg.perpDexIndex);
    }


    function fresh(IHyperCoreAccountReader.AccountState memory s) internal view {
        if (s.coreTime == 0 || s.coreTime + STALE_LIMIT < block.timestamp) revert Stale();
        if (s.markPx == 0) revert Stale();
    }


    function freshOk(Config memory cfg) public view returns (bool) {
        try IHyperCoreAccountReader(cfg.reader).accountState(address(this), cfg.perpAsset, cfg.perpDexIndex) returns (
            IHyperCoreAccountReader.AccountState memory s
        ) {
            return s.coreTime != 0 && s.coreTime + STALE_LIMIT >= block.timestamp && s.markPx != 0;
        } catch {
            return false;
        }
    }


    /// Actual EVM USDC attributable to the token (incl. queue reserve), derived
    /// from the balance. Escrowed mint/seed commitments are not NAV.
    function cashUsd(State storage S, Config memory cfg) public view returns (uint256) {
        uint256 bal = IERC20(cfg.usdc).balanceOf(address(this));
        uint256 escrow = S.mintEscrowUsd + S.seedCommitUsd;
        return bal > escrow ? bal - escrow : 0;
    }


    /// Cash not reserved for crystallised queue payouts.
    function freeCashUsd(State storage S, Config memory cfg) public view returns (uint256) {
        uint256 c = cashUsd(S, cfg);
        return c > S.redeemReserveUsd ? c - S.redeemReserveUsd : 0;
    }


    function _transitUnarrivedUsd(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256) {
        if (S.transit.kind == TransitKind.None) return 0;
        if (S.transit.kind == TransitKind.ToCore) {
            uint256 arrived = s.coreCashUsd > S.transit.baselineCoreCashUsd
                ? s.coreCashUsd - S.transit.baselineCoreCashUsd
                : 0;
            if (arrived > S.transit.amountUsd) arrived = S.transit.amountUsd;
            return S.transit.amountUsd - arrived;
        }
        int256 cashDelta = int256(cashUsd(S, cfg)) - S.transit.baselineCashUsd;
        uint256 arrivedEvm = cashDelta > 0 ? uint256(cashDelta) : 0;
        uint256 coreDrop = S.transit.baselineCoreCashUsd > s.coreCashUsd
            ? S.transit.baselineCoreCashUsd - s.coreCashUsd
            : 0;
        if (coreDrop <= arrivedEvm) return 0;
        uint256 gap = coreDrop - arrivedEvm;
        return gap > S.transit.amountUsd ? S.transit.amountUsd : gap;
    }


    /// Live total assets: EVM cash (less queue reserve) + HyperCore equity +
    /// money still in transit. Equity already nets PnL and settled funding;
    /// funding is never subtracted again and position notional is never added.
    function totalAssetsSigned(State storage S, Config memory cfg) public view returns (int256) {
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        return int256(freeCashUsd(S, cfg)) + s.accountEquityUsd + int256(_transitUnarrivedUsd(S, cfg, s));
    }


    function totalAssetsUsd(State storage S, Config memory cfg) public view returns (uint256) {
        int256 t = totalAssetsSigned(S, cfg);
        if (t < 0) revert BadNav();
        return uint256(t);
    }


    function navPerShare(State storage S, Config memory cfg) public view returns (uint256) {
        uint256 supply = IERC20(address(this)).totalSupply();
        uint256 nav = totalAssetsUsd(S, cfg);
        if (supply == 0) {
            if (nav == 0) return 1e18;
            revert ResidualNav();
        }
        return Math.mulDiv(nav, 1e30, supply);
    }


    /// NAV/share with kept fees since the checkpoint removed, for tracking only.
    function trackingNavPerShare(State storage S, Config memory cfg) public view returns (uint256) {
        uint256 supply = IERC20(address(this)).totalSupply();
        if (supply == 0) return 1e18;
        uint256 nav = totalAssetsUsd(S, cfg);
        uint256 adj = nav > S.keptFeesSinceCheckpointUsd ? nav - S.keptFeesSinceCheckpointUsd : 0;
        return Math.mulDiv(adj, 1e30, supply);
    }


    function leverageBps(State storage S, Config memory cfg) public view returns (uint256) {
        int256 nav = totalAssetsSigned(S, cfg);
        if (nav <= 0) return 0;
        int256 n = state(cfg).signedNotionalUsd;
        uint256 absN = n < 0 ? uint256(-n) : uint256(n);
        return Math.mulDiv(absN, 10000, uint256(nav));
    }


    function queuedGrossEstimateUsd(State storage S, Config memory cfg) public view returns (uint256) {
        if (S.queuedShares == 0 || IERC20(address(this)).totalSupply() == 0) return 0;
        return Math.mulDiv(S.queuedShares, navPerShare(S, cfg), 1e30);
    }


    /// Cash an instant sale may use without jumping the queue's estimated need.
    function availableForInstantUsd(State storage S, Config memory cfg) public view returns (uint256) {
        uint256 free = freeCashUsd(S, cfg);
        uint256 need = queuedGrossEstimateUsd(S, cfg);
        return free > need ? free - need : 0;
    }


    /// Mint/redeem pricing gate. An outstanding order or a transit does NOT
    /// block mint/redeem: the trade obligation accrues to pendingTradeUsd and
    /// flushes once the order/transit clears (finding C). Only placing a new
    /// order needs the one-outstanding guard. The pending cap below still
    /// bounds how far leverage can drift while an order is stuck.
    function checkInstantOpen(State storage S, Config memory cfg) public view {
        if (!S.seeded) revert NotSeeded();
        if (S.woundDown) revert Paused();
        if (S.pendingTradeUsd != 0) {
            uint256 absPending = S.pendingTradeUsd < 0 ? uint256(-S.pendingTradeUsd) : uint256(S.pendingTradeUsd);
            int256 nav = totalAssetsSigned(S, cfg);
            if (nav > 0 && absPending > uint256(nav) * PENDING_TRADE_CAP_BPS / 10000) {
                revert PendingTradeTooLarge();
            }
            if (absPending >= MIN_ORDER_USD && block.timestamp > S.pendingTradeSince + PENDING_TRADE_DEADLINE) {
                revert PendingTradeTooLarge();
            }
        }
    }


    function _sendCoreAction(Config memory cfg, bytes memory action) internal {
        ICoreWriter(cfg.coreWriter).sendRawAction(action);
    }


    function _startTransitToCore(State storage S, Config memory cfg, uint256 amount, IHyperCoreAccountReader.AccountState memory s) internal {
        if (amount == 0) return;
        if (S.transit.kind != TransitKind.None) revert InTransit();
        S.transit = Transit(TransitKind.ToCore, amount, s.coreCashUsd, int256(cashUsd(S, cfg)), block.timestamp);
        // WARNING, production wiring (finding E): this mock seam sends USDC to
        // the coreWriter address so tests can hold and release it. Real USDC
        // reaches HyperCore by transfer to the USDC HyperCore SYSTEM address,
        // never to CoreWriter: sending it to CoreWriter in production would
        // lose the funds. Production must (1) transfer USDC to its system
        // address, (2) move it from spot into the builder dex's perp margin
        // with the matching CoreWriter action, and (3) prove arrival on that
        // dex's balance (the reader's coreCash must be that dex balance).
        IERC20(cfg.usdc).safeTransfer(cfg.coreWriter, amount);
        _sendCoreAction(cfg, CoreWriterActions.encodeUsdTransfer(true, amount));
        emit TransitStarted(TransitKind.ToCore, amount);
    }


    function _startTransitFromCore(State storage S, Config memory cfg, uint256 amount, IHyperCoreAccountReader.AccountState memory s) internal {
        if (amount == 0) return;
        if (S.transit.kind != TransitKind.None) revert InTransit();
        S.transit =
            Transit(TransitKind.FromCore, amount, s.coreCashUsd, int256(cashUsd(S, cfg)), block.timestamp);
        // Production reverse of the ToCore warning above: move perp margin
        // back to spot with the matching CoreWriter action as its own step,
        // and start this transit only once spot (coreCashUsd) already holds
        // the USDC, then withdraw via the USDC system address. Measuring the
        // drop on spot keeps realised PnL and funding, which settle in the
        // perp balance, out of the arrival proof (audit finding 2). Never
        // expect USDC from CoreWriter itself.
        _sendCoreAction(cfg, CoreWriterActions.encodeUsdTransfer(false, amount));
        emit TransitStarted(TransitKind.FromCore, amount);
    }


    /// Record a legitimate cashUsd flow during a FromCore transit (mint in,
    /// redeem/queue payout out) so it is not mistaken for the withdrawal
    /// arriving, and does not delay confirmation either. Escrow movements do
    /// not change cashUsd and need no note; requestMint and seed commits are
    /// blocked during transit outright (finding A).
    function noteCashFlow(State storage S, int256 deltaCashUsd) public {
        if (S.transit.kind == TransitKind.FromCore) S.transit.baselineCashUsd += deltaCashUsd;
    }


    /// Permissionless. No keeper-supplied amount: arrival must be observed in
    /// coreCash (ToCore) or in cashUsd, balance minus escrow (FromCore).
    function confirmTransit(State storage S, Config memory cfg) public {
        if (S.transit.kind == TransitKind.None) revert NotDue();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        if (S.transit.kind == TransitKind.ToCore) {
            if (_transitUnarrivedUsd(S, cfg, s) > 1) revert NotDue();
        } else {
            int256 cashDelta = int256(cashUsd(S, cfg)) - S.transit.baselineCashUsd;
            uint256 arrived = cashDelta > 0 ? uint256(cashDelta) : 0;
            if (arrived + 1 < S.transit.amountUsd) revert NotDue();
        }
        TransitKind kind = S.transit.kind;
        uint256 amount = S.transit.amountUsd;
        delete S.transit;
        emit TransitConfirmed(kind, amount);
    }


    /// Guardian escape hatch for a transit that never lands. Documented trust:
    /// clearing early can misstate NAV, so it waits a day and is event-emitted.
    function forceClearTransit(State storage S, Config memory cfg) public {
        if (S.transit.kind == TransitKind.None) revert NotDue();
        if (block.timestamp < S.transit.startedAt + TRANSIT_FORCE_CLEAR_AFTER) revert TimeoutNotReached();
        TransitKind kind = S.transit.kind;
        uint256 amount = S.transit.amountUsd;
        delete S.transit;
        emit TransitForceCleared(kind, amount);
    }


    function _refillAmount(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s, bool forceToTarget) internal view returns (uint256) {
        uint256 nav = totalAssetsUsd(S, cfg);
        uint256 free = freeCashUsd(S, cfg);
        uint256 target = nav * CASH_TARGET_BPS / 10000;
        if (free >= target) return 0;
        if (!forceToTarget && free >= nav * (CASH_TARGET_BPS / 2) / 10000) return 0;
        uint256 want = target - free;
        int256 shortMag = s.signedNotionalUsd < 0 ? -s.signedNotionalUsd : s.signedNotionalUsd;
        int256 spare = s.accountEquityUsd - shortMag * int256(MIN_EQUITY_BPS) / 10000;
        uint256 cap = s.withdrawableUsd;
        uint256 spareUsd = spare > 0 ? uint256(spare) : 0;
        if (cap > spareUsd) cap = spareUsd;
        return want < cap ? want : cap;
    }


    function _roundToStep(State storage S, int256 deltaUsd) internal view returns (int256) {
        uint256 absDelta = deltaUsd < 0 ? uint256(-deltaUsd) : uint256(deltaUsd);
        uint256 rounded = absDelta / S.sizeStepUsd * S.sizeStepUsd;
        return deltaUsd < 0 ? -int256(rounded) : int256(rounded);
    }


    function _priceLimit(int256 deltaUsd, uint256 markPx, uint256 callerLimit) internal pure returns (uint256) {
        uint256 worst;
        if (deltaUsd > 0) {
            worst = markPx * (10000 - PRICE_LIMIT_BPS) / 10000;
            if (callerLimit != 0 && (callerLimit < worst || callerLimit > markPx)) revert BadPriceLimit();
        } else {
            worst = markPx * (10000 + PRICE_LIMIT_BPS) / 10000;
            if (callerLimit != 0 && (callerLimit > worst || callerLimit < markPx)) revert BadPriceLimit();
        }
        // The order is pooled: it nets every holder's flows, and its fill cost
        // lands on all holders. So the contract always sets the limit itself
        // (0.15% of fresh mark). A caller's limit is only checked, never used:
        // a limit that can't fill would let anyone expire orders on purpose,
        // trip the breaker after three failures, or hold rebalances off.
        // LiquidV and Bounce let no user set their vault's order limits either.
        return worst;
    }


    function _capDelta(State storage S, Config memory cfg, int256 deltaUsd, uint256 capBps) internal view returns (int256) {
        int256 nav = totalAssetsSigned(S, cfg);
        if (nav <= 0) return deltaUsd;
        uint256 cap = uint256(nav) * capBps / 10000;
        if (deltaUsd > int256(cap)) return int256(cap);
        if (deltaUsd < -int256(cap)) return -int256(cap);
        return deltaUsd;
    }


    /// Place one IOC order. Returns 0 (and accrues to pendingTradeUsd) when the
    /// rounded size is under Hyperliquid's $10 minimum. One position-changing
    /// order globally, which is stricter than one per kind and keeps position
    /// delta attribution unambiguous.
    function _placeOrder(State storage S, Config memory cfg, OrderKind kind, int256 deltaUsd, uint256 callerLimit, uint256 batchId, uint256 resetDay, IHyperCoreAccountReader.AccountState memory s) internal returns (uint128 cloid) {
        deltaUsd = _roundToStep(S, deltaUsd);
        uint256 absDelta = deltaUsd < 0 ? uint256(-deltaUsd) : uint256(deltaUsd);
        if (absDelta < MIN_ORDER_USD) {
            accruePending(S, deltaUsd);
            return 0;
        }
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        uint256 limitPx = _priceLimit(deltaUsd, s.markPx, callerLimit);
        cloid = uint128(uint256(keccak256(abi.encode(address(this), ++S.orderNonce))));
        if (cloid == 0) cloid = 1;
        int256 expectedSizeDelta = -(deltaUsd * int256(1e30) / int256(s.markPx));
        S.outstandingOrder = Order(
            kind,
            cloid,
            deltaUsd,
            expectedSizeDelta,
            s.signedPositionSize,
            limitPx,
            block.timestamp,
            block.number,
            s.coreTime,
            batchId,
            resetDay,
            false,
            0,
            0
        );
        S.outstandingCloidByKind[kind] = cloid;
        _sendCoreAction(cfg, CoreWriterActions.encodeOrder(cloid, cfg.perpAsset, deltaUsd, limitPx));
        emit OrderPlaced(cloid, kind, deltaUsd, limitPx, expectedSizeDelta);
    }


    function accruePending(State storage S, int256 deltaUsd) public {
        if (deltaUsd == 0) return;
        if (S.pendingTradeUsd == 0) S.pendingTradeSince = block.timestamp;
        S.pendingTradeUsd += deltaUsd;
        if (S.pendingTradeUsd == 0) S.pendingTradeSince = 0;
        emit TradeNetted(S.pendingTradeUsd);
    }


    /// Accrue a trade obligation and flush it in the same call once it reaches
    /// $10 net. Opposite obligations net against each other first.
    function accrueAndFlush(State storage S, Config memory cfg, int256 deltaUsd, uint256 callerLimit, IHyperCoreAccountReader.AccountState memory s) public returns (uint128 cloid) {
        accruePending(S, deltaUsd);
        return flushPending(S, cfg, callerLimit, s);
    }


    function flushTrade(State storage S, Config memory cfg) public returns (uint128 cloid) {
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        return flushPending(S, cfg, 0, s);
    }


    function flushPending(State storage S, Config memory cfg, uint256 callerLimit, IHyperCoreAccountReader.AccountState memory s) public returns (uint128 cloid) {
        int256 pending = S.pendingTradeUsd;
        uint256 absPending = pending < 0 ? uint256(-pending) : uint256(pending);
        if (absPending < MIN_ORDER_USD) return 0;
        if (S.outstandingOrder.cloid != 0) return 0;
        if (S.transit.kind != TransitKind.None) return 0;
        int256 delta = _capDelta(S, cfg, pending, MAX_TRADE_BPS);
        delta = _roundToStep(S, delta);
        uint256 absDelta = delta < 0 ? uint256(-delta) : uint256(delta);
        if (absDelta < MIN_ORDER_USD) return 0;
        // Margin check before increasing the short: top up first, trade after.
        if (delta > 0) {
            int256 shortMag = s.signedNotionalUsd < 0 ? -s.signedNotionalUsd : int256(0);
            int256 targetShort = shortMag + delta;
            int256 minEquity = targetShort * int256(MIN_EQUITY_BPS) / 10000;
            if (s.accountEquityUsd < minEquity) {
                uint256 nav = totalAssetsUsd(S, cfg);
                uint256 target = nav * CASH_TARGET_BPS / 10000;
                uint256 free = freeCashUsd(S, cfg);
                if (free > target && free - target >= MIN_ORDER_USD) {
                    _startTransitToCore(S, cfg, free - target, s);
                    return 0;
                }
                if (free >= MIN_ORDER_USD) {
                    _startTransitToCore(S, cfg, free, s);
                    return 0;
                }
                revert InsufficientCash();
            }
        }
        S.pendingTradeUsd -= delta;
        if (S.pendingTradeUsd == 0) S.pendingTradeSince = 0;
        cloid = _placeOrder(S, cfg, OrderKind.Trade, delta, callerLimit, 0, 0, s);
    }


    /// Keeper attests the orderStatus result for this cloid (filled, with the
    /// filled notional). Attestation alone never finalises anything: a later
    /// fresh position reading must also show the move. See confirmOrder.
    function confirmOrderStatus(State storage S, Config memory cfg, uint128 cloid, uint256 filledUsd) public {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        S.outstandingOrder.keeperFilled = true;
        S.outstandingOrder.filledUsd = filledUsd;
        emit OrderKeeperFilled(cloid, filledUsd);
    }


    function _positionDelta(State storage S, IHyperCoreAccountReader.AccountState memory s) internal view returns (int256) {
        return s.signedPositionSize - S.outstandingOrder.baselinePositionSize;
    }


    function _deltaMatches(int256 actual, int256 expected, uint256 minBps, uint256 maxBps) internal pure returns (bool) {
        if (expected == 0) return actual == 0;
        if ((actual < 0) != (expected < 0)) return false;
        uint256 a = actual < 0 ? uint256(-actual) : uint256(actual);
        uint256 e = expected < 0 ? uint256(-expected) : uint256(expected);
        if (a * 10000 < e * minBps) return false;
        if (maxBps > 1_000_000) return true;
        return a * 10000 <= e * maxBps;
    }


    /// Filled share of an order from the observed position move, in bps of
    /// the expected move. 0 when the position did not move the right way.
    function _fillBps(int256 actual, int256 expected) internal pure returns (uint256) {
        if (expected == 0 || actual == 0) return 0;
        if ((actual < 0) != (expected < 0)) return 0;
        uint256 a = actual < 0 ? uint256(-actual) : uint256(actual);
        uint256 e = expected < 0 ? uint256(-expected) : uint256(expected);
        return a * 10000 / e;
    }


    /// Finalise the filled part of an order and return the unfilled remainder
    /// to pendingTradeUsd, so a partial IOC fill never freezes the token
    /// (finding B). QueueDecrease is the exception: its batch target already
    /// tracks the remainder and _finaliseOrder places the next funding round,
    /// so accruing it again would double-count. `checkpoint` is false for a
    /// guardian resolution of an overshoot, where the extra move was not the
    /// order's and must stay visible to the tracking check.
    function _settleOrder(State storage S, Config memory cfg, Order memory o, uint256 fillBps, IHyperCoreAccountReader.AccountState memory s, bool checkpoint) internal returns (int256 filledDelta, int256 remainderDelta) {
        if (fillBps >= 9000) {
            filledDelta = o.deltaUsd;
        } else {
            filledDelta = o.deltaUsd * int256(fillBps) / 10000;
        }
        remainderDelta = o.deltaUsd - filledDelta;
        _clearOrder(S);
        if (filledDelta == 0) {
            _unwindOrder(S, cfg, o);
            return (0, o.deltaUsd);
        }
        S.consecutiveOrderFailures = 0;
        Order memory filled = o;
        filled.deltaUsd = filledDelta;
        _finaliseOrder(S, cfg, filled, s, checkpoint);
        // Only Trade and SeedIncrease remainders accrue: QueueDecrease's batch
        // target tracks its remainder, and rebalance/reset/breaker deltas are
        // recomputed from the target on retry, so accruing would double-count.
        if (remainderDelta != 0 && (o.kind == OrderKind.Trade || o.kind == OrderKind.SeedIncrease)) {
            accruePending(S, remainderDelta);
        }
    }


    /// Finalise an order when a fresh reading from a later block/core time
    /// shows the position moved. Normally the keeper must first attest the
    /// orderStatus result for the cloid; once ORDER_TIMEOUT has passed the
    /// position proof alone is enough, so a dead keeper cannot freeze the
    /// token. A 90-110% move finalises in full, a 10-90% move finalises pro
    /// rata with the rest returned to pendingTradeUsd, and an overshoot past
    /// 110% trips the breaker and waits for the guardian's timelocked
    /// resolution instead of finalising blind. Returns false without
    /// finalising when proof is not there yet.
    function confirmOrder(State storage S, Config memory cfg, uint128 cloid) public returns (bool) {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        if (!S.outstandingOrder.keeperFilled && block.timestamp < S.outstandingOrder.placedAt + ORDER_TIMEOUT) {
            revert NotDue();
        }
        if (block.number <= S.outstandingOrder.placedBlock) revert NotDue();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        if (s.coreTime <= S.outstandingOrder.placedCoreTime) revert NotDue();
        uint256 fillBps = _fillBps(_positionDelta(S, s), S.outstandingOrder.expectedSizeDelta);
        if (fillBps > 11000) {
            _trip(S, "position overshoot");
            return false;
        }
        if (fillBps < 1000) return false;
        Order memory o = S.outstandingOrder;
        (int256 filledDelta, int256 remainderDelta) = _settleOrder(S, cfg, o, fillBps, s, true);
        if (remainderDelta == 0) emit OrderConfirmed(cloid, o.kind, filledDelta);
        else emit OrderPartiallyConfirmed(cloid, o.kind, filledDelta, remainderDelta);
        return true;
    }


    /// Guardian queues a resolution for an order confirmOrder cannot settle
    /// (overshoot, opposite move, or a fill the keeper never attested and the
    /// timeout path cannot prove). The timelock gives holders and the keeper
    /// a window to settle it normally first.
    function queueResolveOrder(State storage S, uint128 cloid) public {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        S.outstandingOrder.resolveEta = block.timestamp + RESOLVE_DELAY;
        emit OrderResolveQueued(cloid, S.outstandingOrder.resolveEta);
    }


    /// Guardian resolves the order against the observed position after the
    /// timelock: the filled part finalises pro rata (an overshoot counts as
    /// fully filled, without a tracking checkpoint), the remainder returns to
    /// pendingTradeUsd, and a position that never moved unwinds the order.
    /// The order never stays outstanding forever (finding B).
    function resolveOrder(State storage S, Config memory cfg, uint128 cloid) public {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        if (S.outstandingOrder.resolveEta == 0 || block.timestamp < S.outstandingOrder.resolveEta) {
            revert TimeoutNotReached();
        }
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        uint256 fillBps = _fillBps(_positionDelta(S, s), S.outstandingOrder.expectedSizeDelta);
        Order memory o = S.outstandingOrder;
        (int256 filledDelta, int256 remainderDelta) =
            _settleOrder(S, cfg, o, fillBps, s, fillBps <= 11000);
        emit OrderResolved(cloid, o.kind, filledDelta, remainderDelta);
    }


    /// Keeper attests a rejection (iocCancelRejected, perpMarginRejected, ...)
    /// from orderStatus. Only accepted when the position demonstrably did not
    /// move, so a keeper cannot erase a fill that happened.
    function failOrder(State storage S, Config memory cfg, uint128 cloid, uint8 reason) public {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        int256 actual = _positionDelta(S, s);
        if (_deltaMatches(actual, S.outstandingOrder.expectedSizeDelta, 1000, type(uint256).max / 10000)) {
            revert NotDue(); // position moved: this was not a clean rejection
        }
        Order memory o = S.outstandingOrder;
        _clearOrder(S);
        emit OrderFailed(cloid, o.kind, reason);
        _unwindOrder(S, cfg, o);
    }


    /// Anyone can expire an order the keeper never resolved, once the timeout
    /// passes and the position demonstrably did not move.
    function expireOrder(State storage S, Config memory cfg, uint128 cloid) public {
        if (S.outstandingOrder.cloid == 0) revert NoOrder();
        if (S.outstandingOrder.cloid != cloid) revert BadCloid();
        if (block.timestamp < S.outstandingOrder.placedAt + ORDER_TIMEOUT) revert TimeoutNotReached();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        int256 actual = _positionDelta(S, s);
        if (_deltaMatches(actual, S.outstandingOrder.expectedSizeDelta, 1000, type(uint256).max / 10000)) {
            revert NotDue();
        }
        Order memory o = S.outstandingOrder;
        _clearOrder(S);
        emit OrderExpired(cloid, o.kind);
        _unwindOrder(S, cfg, o);
    }


    function _clearOrder(State storage S) internal {
        S.outstandingCloidByKind[S.outstandingOrder.kind] = 0;
        delete S.outstandingOrder;
    }


    function _unwindOrder(State storage S, Config memory cfg, Order memory o) internal {
        if (o.kind == OrderKind.SeedIncrease) {
            S.seedPending = false;
            S.seedCommitUsd += S.seedInFlightUsd;
            S.seedInFlightUsd = 0;
        } else if (o.kind == OrderKind.QueueDecrease) {
            _unlockBatch(S, o.batchId);
            accruePending(S, o.deltaUsd);
        } else if (o.kind == OrderKind.Trade) {
            // Trade obligation is still owed. Rebalance/reset/breaker deltas
            // are recomputed from the target on retry, never accrued.
            accruePending(S, o.deltaUsd);
            // One failed IOC is routine on a thin book: the obligation is
            // back in pendingTradeUsd and flushTrade retries it. Only
            // repeated consecutive failures trip the breaker (finding H);
            // a leverage breach trips it separately in tripBreaker.
            S.consecutiveOrderFailures++;
            if (S.consecutiveOrderFailures >= MAX_ORDER_FAILURES) _trip(S, "order failed repeatedly");
        }
    }


    function _finaliseOrder(State storage S, Config memory cfg, Order memory o, IHyperCoreAccountReader.AccountState memory s, bool checkpoint) internal {
        if (o.kind == OrderKind.SeedIncrease) {
            _finaliseSeed(S, cfg, s);
        } else if (o.kind == OrderKind.QueueDecrease) {
            QueueBatch storage b = S.queueBatches[o.batchId - 1];
            b.filledDelta += o.deltaUsd;
            int256 remaining = b.targetDelta - b.filledDelta;
            uint256 absRemaining = remaining < 0 ? uint256(-remaining) : uint256(remaining);
            if (absRemaining >= MIN_ORDER_USD) {
                // Per-call cap: fund the rest in the next round, still locked.
                int256 capped = _capDelta(S, cfg, remaining, MAX_TRADE_BPS);
                uint128 next = _placeOrder(S, cfg, OrderKind.QueueDecrease, capped, 0, o.batchId, 0, s);
                if (next == 0) {
                    _crystalliseBatch(S, cfg, o.batchId, s);
                    if (checkpoint) _checkpoint(S, cfg, s);
                }
            } else {
                // Fully funded, or the shortfall left is under the $10 order
                // minimum and cash plus the withdrawal covers it.
                _crystalliseBatch(S, cfg, o.batchId, s);
                if (checkpoint) _checkpoint(S, cfg, s);
            }
        } else if (
            o.kind == OrderKind.Rebalance || o.kind == OrderKind.DailyReset || o.kind == OrderKind.BreakerCut
        ) {
            if (o.kind == OrderKind.DailyReset) S.lastResetDay = o.resetDay;
            if (checkpoint) _checkpoint(S, cfg, s);
        }
        // Trade flushes deliberately do not re-checkpoint: the tracking stretch
        // must not reset on every mint/sale or drift would be hidden.
    }


    function _checkpoint(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) internal {
        if (IERC20(address(this)).totalSupply() == 0) {
            S.checkpointNavPerShare = 1e18;
        } else {
            S.checkpointNavPerShare = trackingNavPerShare(S, cfg);
        }
        S.checkpointMarkPx = s.markPx;
        S.checkpointSpotPx = s.spotPx;
        S.checkpointAt = block.timestamp;
        S.keptFeesSinceCheckpointUsd = 0;
    }


    /// Once the $100 target is met, open the first short. Seed fee is taken
    /// first at fill; shares are priced from the fresh NAV at fill, pro rata.
    function executeSeed(State storage S, Config memory cfg) public returns (uint128 cloid) {
        if (S.seeded || S.seedPending) revert AlreadySeeded();
        if (S.seedCommitUsd < S.seedTargetUsd) revert NotDue();
        if (S.transit.kind != TransitKind.None) revert InTransit();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 total = S.seedCommitUsd;
        uint256 fee = (total * SEED_FEE_BPS + 9999) / 10000;
        uint256 net = total - fee;
        S.seedCommitUsd = 0;
        S.seedInFlightUsd = total;
        S.seedPending = true;
        uint256 cashKeep = net * CASH_TARGET_BPS / 10000;
        uint256 toCore = net - cashKeep;
        // Order first, then the margin transfer, so a writer failure reverts both.
        cloid = _placeOrder(S, cfg, OrderKind.SeedIncrease, int256(net), 0, 0, 0, s);
        if (cloid == 0) revert NotDue();
        _startTransitToCore(S, cfg, toCore, s);
        emit SeedExecuted(total, cloid);
    }


    function _finaliseSeed(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) internal {
        uint256 total = S.seedInFlightUsd;
        uint256 fee = (total * SEED_FEE_BPS + 9999) / 10000;
        S.seedInFlightUsd = 0;
        S.seedPending = false;
        S.seeded = true;
        if (fee > 0) {
            noteCashFlow(S, -int256(fee));
            IERC20(cfg.usdc).safeTransfer(cfg.treasury, fee);
        }
        // Shares priced from fresh NAV at fill: total assets after the seed fee,
        // at $1.00, split pro rata to commitments. Everyone enters at one price.
        uint256 nav = totalAssetsUsd(S, cfg);
        uint256 sharesIssued;
        for (uint256 i = 0; i < S.seedCommitters.length; ++i) {
            address who = S.seedCommitters[i];
            uint256 commit = S.seedCommitOf[who];
            if (commit == 0) continue;
            S.seedCommitOf[who] = 0;
            uint256 shares = Math.mulDiv(nav, commit, total) * 1e12;
            sharesIssued += shares;
            if (shares > 0) IInverseTokenHooks(address(this)).mintShares(who, shares);
        }
        _checkpoint(S, cfg, s);
        emit Seeded(total, fee, sharesIssued);
    }


    function topUpExcessCash(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) public {
        if (S.transit.kind != TransitKind.None) return;
        uint256 nav = totalAssetsUsd(S, cfg);
        uint256 target = nav * CASH_TARGET_BPS / 10000;
        uint256 free = freeCashUsd(S, cfg);
        if (free > target && free - target >= MIN_ORDER_USD) {
            _startTransitToCore(S, cfg, free - target, s);
        }
    }


    function refillToTarget(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) public {
        if (S.transit.kind != TransitKind.None) return;
        uint256 amount = _refillAmount(S, cfg, s, true);
        if (amount >= MIN_ORDER_USD) _startTransitFromCore(S, cfg, amount, s);
    }


    function _advanceQueueHead(State storage S) internal {
        uint256 steps;
        while (
            steps < MAX_QUEUE_SCAN && S.queueHead < S.redeemQueue.length
                && (S.redeemQueue[S.queueHead].done || S.redeemQueue[S.queueHead].cancelled)
        ) {
            S.queueHead++;
            steps++;
        }
    }


    function _unlockBatch(State storage S, uint256 batchId) internal {
        if (batchId == 0 || batchId > S.queueBatches.length) return;
        QueueBatch storage b = S.queueBatches[batchId - 1];
        for (uint256 i = 0; i < b.redeemIds.length; ++i) {
            S.redeemQueue[b.redeemIds[i]].locked = false;
        }
        b.active = false;
    }


    /// Crystallise a queued sale at current NAV: burn the escrowed shares and
    /// reserve payout + exit fee in cash. Closing fee is the capped bps charge
    /// kept in the token; no keeper-supplied fee exists.
    function _crystallise(State storage S, Config memory cfg, uint256 id, uint256 navShare) internal returns (uint256 payout, uint256 exitFee) {
        RedeemRequest storage r = S.redeemQueue[id];
        uint256 gross = Math.mulDiv(r.shares, navShare, 1e30);
        exitFee = (gross * EXIT_FEE_BPS + 9999) / 10000;
        uint256 closingFee = (gross * CLOSING_FEE_BPS + 9999) / 10000;
        payout = gross - exitFee - closingFee;
        r.crystallised = true;
        r.locked = false;
        r.payout = payout;
        r.exitFee = exitFee;
        S.queuedShares -= r.shares;
        S.redeemReserveUsd += payout + exitFee;
        S.keptFeesSinceCheckpointUsd += closingFee;
        IInverseTokenHooks(address(this)).burnShares(r.shares);
        emit RedeemCrystallised(id, r.shares, gross, payout, exitFee);
    }


    function _payCrystallised(State storage S, Config memory cfg, uint256 id) internal returns (bool) {
        RedeemRequest storage r = S.redeemQueue[id];
        if (!r.crystallised || r.done) return false;
        if (cashUsd(S, cfg) < r.payout + r.exitFee) return false;
        r.done = true;
        S.redeemReserveUsd -= r.payout + r.exitFee;
        noteCashFlow(S, -int256(r.payout + r.exitFee));
        if (r.exitFee > 0) IERC20(cfg.usdc).safeTransfer(cfg.treasury, r.exitFee);
        if (r.payout > 0) IERC20(cfg.usdc).safeTransfer(r.receiver, r.payout);
        emit RedeemPaid(id, r.receiver, r.payout);
        return true;
    }


    function _crystalliseBatch(State storage S, Config memory cfg, uint256 batchId, IHyperCoreAccountReader.AccountState memory s) internal {
        if (batchId == 0 || batchId > S.queueBatches.length) return;
        QueueBatch storage b = S.queueBatches[batchId - 1];
        uint256 navShare = navPerShare(S, cfg);
        for (uint256 i = 0; i < b.redeemIds.length; ++i) {
            RedeemRequest storage r = S.redeemQueue[b.redeemIds[i]];
            if (!r.done && !r.cancelled && !r.crystallised) {
                _crystallise(S, cfg, b.redeemIds[i], navShare);
            }
        }
        b.active = false;
        // Move the USDC back to cash for the reserved payouts.
        if (S.transit.kind == TransitKind.None) {
            uint256 need = S.redeemReserveUsd > cashUsd(S, cfg) ? S.redeemReserveUsd - cashUsd(S, cfg) : 0;
            uint256 cap = s.withdrawableUsd;
            uint256 amount = need < cap ? need : cap;
            if (amount >= MIN_ORDER_USD) _startTransitFromCore(S, cfg, amount, s);
            else if (amount > 0 && need > 0) _startTransitFromCore(S, cfg, amount, s);
        }
    }


    function processRedemptions(State storage S, Config memory cfg, uint256 n) public returns (uint256 paid) {
        if (n == 0) revert Zero();
        _advanceQueueHead(S);
        // Pay anything already crystallised and funded first.
        uint256 end = S.queueHead + MAX_QUEUE_SCAN;
        if (end > S.redeemQueue.length) end = S.redeemQueue.length;
        for (uint256 i = S.queueHead; i < end && paid < n; ++i) {
            if (S.redeemQueue[i].cancelled || S.redeemQueue[i].done) continue;
            if (S.redeemQueue[i].crystallised) {
                if (_payCrystallised(S, cfg, i)) paid++;
                else break;
            } else {
                break;
            }
        }
        _advanceQueueHead(S);
        if (paid >= n) return paid;
        if (S.queueHead >= S.redeemQueue.length) return paid;
        if (S.transit.kind != TransitKind.None || S.outstandingOrder.cloid != 0) return paid;
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        uint256 navShare = navPerShare(S, cfg);
        uint256 count;
        uint256 grossTotal;
        uint256[] memory ids = new uint256[](n);
        end = S.queueHead + MAX_QUEUE_SCAN;
        if (end > S.redeemQueue.length) end = S.redeemQueue.length;
        for (uint256 i = S.queueHead; i < end && count < n; ++i) {
            RedeemRequest storage r = S.redeemQueue[i];
            if (r.cancelled || r.done || r.crystallised || r.locked) continue;
            ids[count++] = i;
            grossTotal += Math.mulDiv(r.shares, navShare, 1e30);
        }
        if (count == 0) return paid;
        uint256 free = freeCashUsd(S, cfg);
        if (free >= grossTotal) {
            // Cash covers it: crystallise and pay now, cut the short by the NAV
            // that left (netted against any pending increase).
            uint256 keptTotal;
            for (uint256 i = 0; i < count; ++i) {
                uint256 gross = Math.mulDiv(S.redeemQueue[ids[i]].shares, navShare, 1e30);
                keptTotal += (gross * CLOSING_FEE_BPS + 9999) / 10000;
                _crystallise(S, cfg, ids[i], navShare);
            }
            for (uint256 i = 0; i < count; ++i) {
                if (_payCrystallised(S, cfg, ids[i])) paid++;
            }
            _advanceQueueHead(S);
            accrueAndFlush(S, cfg, -int256(grossTotal - keptTotal), 0, s);
            refillToTarget(S, cfg, s);
            return paid;
        }
        // Funding batch: lock the head entries and cut the short by the
        // shortfall, netted against any pending trade obligation.
        QueueBatch storage b = S.queueBatches.push();
        b.active = true;
        for (uint256 i = 0; i < count; ++i) {
            b.redeemIds.push(ids[i]);
            S.redeemQueue[ids[i]].locked = true;
        }
        uint256 batchId = S.queueBatches.length;
        uint256 shortfall = grossTotal - free;
        int256 targetDelta = S.pendingTradeUsd - int256(shortfall);
        S.pendingTradeUsd = 0;
        S.pendingTradeSince = 0;
        b.targetDelta = targetDelta;
        int256 delta = _capDelta(S, cfg, targetDelta, MAX_TRADE_BPS);
        uint128 cloid = _placeOrder(S, cfg, OrderKind.QueueDecrease, delta, 0, batchId, 0, s);
        if (cloid == 0) {
            // Under $10 net: crystallise now and let the withdrawal cover it.
            _crystalliseBatch(S, cfg, batchId, s);
            for (uint256 i = 0; i < count; ++i) {
                if (_payCrystallised(S, cfg, ids[i])) paid++;
            }
            _advanceQueueHead(S);
        }
        return paid;
    }


    function _targetDelta(State storage S, Config memory cfg, IHyperCoreAccountReader.AccountState memory s) internal view returns (int256) {
        int256 nav = totalAssetsSigned(S, cfg);
        int256 target = nav > 0 ? nav : int256(0);
        if (s.signedNotionalUsd > 0) return target + s.signedNotionalUsd;
        int256 current = s.signedNotionalUsd < 0 ? -s.signedNotionalUsd : s.signedNotionalUsd;
        return target - current;
    }


    function rebalance(State storage S, Config memory cfg, uint256 priceLimitPx) public returns (uint128 cloid) {
        if (!S.seeded) revert NotSeeded();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        if (S.transit.kind != TransitKind.None) revert InTransit();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        uint256 lev = leverageBps(S, cfg);
        if (s.signedNotionalUsd <= 0 && lev >= BAND_LOW_BPS && lev <= BAND_HIGH_BPS && S.pendingTradeUsd == 0) {
            revert NotDue();
        }
        int256 delta = S.pendingTradeUsd + _targetDelta(S, cfg, s);
        S.pendingTradeUsd = 0;
        S.pendingTradeSince = 0;
        delta = _capDelta(S, cfg, delta, MAX_TRADE_BPS);
        cloid = _placeOrder(S, cfg, OrderKind.Rebalance, delta, priceLimitPx, 0, 0, s);
        emit Rebalanced(delta, lev);
    }


    function dailyReset(State storage S, Config memory cfg) public returns (uint128 cloid) {
        if (!S.seeded) revert NotSeeded();
        uint256 day = block.timestamp / 1 days;
        uint256 secs = block.timestamp % 1 days;
        if (secs < 21 hours) revert NotDue();
        if (S.lastResetDay == day) revert ResetDone();
        if (S.transit.kind != TransitKind.None) revert InTransit();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        int256 delta = S.pendingTradeUsd + _targetDelta(S, cfg, s);
        uint256 absDelta = delta < 0 ? uint256(-delta) : uint256(delta);
        if (absDelta < MIN_ORDER_USD) {
            // Skip the trade, restart the tracking stretch, mark the day done.
            S.pendingTradeUsd = 0;
            S.pendingTradeSince = 0;
            S.lastResetDay = day;
            _checkpoint(S, cfg, s);
            emit DailyReset(day, 0);
            return 0;
        }
        S.pendingTradeUsd = 0;
        S.pendingTradeSince = 0;
        delta = _capDelta(S, cfg, delta, MAX_TRADE_BPS);
        cloid = _placeOrder(S, cfg, OrderKind.DailyReset, delta, 0, 0, day, s);
        emit DailyReset(day, delta);
    }


    function _trip(State storage S, string memory reason) internal {
        S.breakerTripped = true;
        S.mintsPaused = true;
        emit BreakerTripped(reason);
    }


    /// Anyone can trip the breaker. It never reverts on the failures it exists
    /// for: a reverting reader, stale data, wrong sign, leverage past 1.5x or
    /// non-positive NAV all trip it. The cut itself needs a fresh reading.
    function tripBreaker(State storage S, Config memory cfg) public {
        if (!S.seeded) revert NotSeeded();
        IHyperCoreAccountReader.AccountState memory s;
        try IHyperCoreAccountReader(cfg.reader).accountState(address(this), cfg.perpAsset, cfg.perpDexIndex) returns (
            IHyperCoreAccountReader.AccountState memory st
        ) {
            s = st;
        } catch {
            _trip(S, "reader revert");
            return;
        }
        bool stale = s.coreTime == 0 || s.coreTime + STALE_LIMIT < block.timestamp || s.markPx == 0;
        int256 nav = int256(freeCashUsd(S, cfg)) + s.accountEquityUsd + int256(_transitUnarrivedUsd(S, cfg, s));
        if (stale) {
            _trip(S, "stale");
            return;
        }
        if (nav <= 0) {
            _trip(S, "bad nav");
            return;
        }
        if (s.signedNotionalUsd > 0) {
            _trip(S, "wrong sign");
            return;
        }
        uint256 lev = Math.mulDiv(uint256(-s.signedNotionalUsd), 10000, uint256(nav));
        if (lev > BREAKER_BPS) {
            _trip(S, "leverage");
            return;
        }
        revert NotDue();
    }


    /// Cut the position back toward 1.0x after a breaker trip. Permissionless
    /// and repeatable (per-call cap applies). Needs a fresh reading: trading
    /// blind on a dead reader would be worse than waiting seconds for data.
    function breakerCut(State storage S, Config memory cfg) public returns (uint128 cloid) {
        if (!S.breakerTripped) revert NotDue();
        if (S.transit.kind != TransitKind.None) revert InTransit();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        int256 delta = S.pendingTradeUsd + _targetDelta(S, cfg, s);
        S.pendingTradeUsd = 0;
        S.pendingTradeSince = 0;
        delta = _capDelta(S, cfg, delta, BREAKER_TRADE_BPS);
        cloid = _placeOrder(S, cfg, OrderKind.BreakerCut, delta, 0, 0, 0, s);
    }


    function clearBreaker(State storage S, Config memory cfg) public {
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        if (S.transit.kind != TransitKind.None) revert InTransit();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        uint256 lev = leverageBps(S, cfg);
        if (lev < BAND_LOW_BPS || lev > BAND_HIGH_BPS) revert NotDue();
        S.breakerTripped = false;
        S.mintsPaused = false;
        _checkpoint(S, cfg, s);
        emit BreakerCleared();
    }


    function _returnBps(uint256 nowPx, uint256 thenPx) internal pure returns (int256) {
        if (thenPx == 0) return 0;
        return (int256(nowPx) - int256(thenPx)) * 10000 / int256(thenPx);
    }


    function _isUsTradingDay() internal view returns (bool) {
        uint256 dow = (block.timestamp / 1 days + 4) % 7;
        return dow >= 1 && dow <= 5;
    }


    function trackingGapBps(State storage S, Config memory cfg) public view returns (int256) {
        if (S.checkpointMarkPx == 0 || S.checkpointNavPerShare == 0) return 0;
        IHyperCoreAccountReader.AccountState memory s = state(cfg);
        return _returnBps(trackingNavPerShare(S, cfg), S.checkpointNavPerShare) + _returnBps(s.markPx, S.checkpointMarkPx);
    }


    /// Anyone can check tracking. Perp gap past 0.5% trips the breaker (the
    /// position is then cut with breakerCut, mints pause, redeems stay open).
    /// Spot gap past 1.5% warns only, and only on US trading days.
    function checkTracking(State storage S, Config memory cfg) public returns (int256 gap) {
        IHyperCoreAccountReader.AccountState memory s;
        try IHyperCoreAccountReader(cfg.reader).accountState(address(this), cfg.perpAsset, cfg.perpDexIndex) returns (
            IHyperCoreAccountReader.AccountState memory st
        ) {
            s = st;
        } catch {
            _trip(S, "reader revert");
            return 0;
        }
        if (s.coreTime == 0 || s.coreTime + STALE_LIMIT < block.timestamp) {
            _trip(S, "stale");
            return 0;
        }
        gap = trackingGapBps(S, cfg);
        uint256 absGap = gap < 0 ? uint256(-gap) : uint256(gap);
        if (_isUsTradingDay() && S.checkpointSpotPx > 0 && s.spotPx > 0) {
            int256 spotGap = _returnBps(trackingNavPerShare(S, cfg), S.checkpointNavPerShare) + _returnBps(s.spotPx, S.checkpointSpotPx);
            uint256 absSpot = spotGap < 0 ? uint256(-spotGap) : uint256(spotGap);
            if (absSpot > SPOT_WARN_BPS) emit TrackingWarning(spotGap, true);
        }
        if (absGap > TRACK_BREAKER_BPS) {
            emit TrackingWarning(gap, false);
            _trip(S, "tracking");
        } else if (absGap > TRACK_WARN_BPS) {
            emit TrackingWarning(gap, false);
        }
    }


    /// Guardian-only residual sweep once supply is zero and nothing is owed:
    /// leftover equity never gifts to the next buyer. Withdraws Core cash
    /// first if needed; call again after transit confirms to sweep the rest.
    function windDown(State storage S, Config memory cfg) public returns (uint256 swept) {
        if (IERC20(address(this)).totalSupply() != 0) revert NotDue();
        if (S.queuedShares != 0 || S.redeemReserveUsd != 0 || S.mintEscrowUsd != 0) revert NotDue();
        if (S.outstandingOrder.cloid != 0) revert OrderOutstanding();
        S.woundDown = true;
        S.mintsPaused = true;
        if (S.transit.kind == TransitKind.None) {
            IHyperCoreAccountReader.AccountState memory s = state(cfg);
            if (s.coreCashUsd >= MIN_ORDER_USD && s.withdrawableUsd >= MIN_ORDER_USD) {
                uint256 amount = s.coreCashUsd < s.withdrawableUsd ? s.coreCashUsd : s.withdrawableUsd;
                _startTransitFromCore(S, cfg, amount, s);
                return 0;
            }
        }
        swept = cashUsd(S, cfg);
        if (swept > 0) IERC20(cfg.usdc).safeTransfer(cfg.treasury, swept);
        emit WoundDown(swept);
    }



}
