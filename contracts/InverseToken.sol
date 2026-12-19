// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHyperCoreAccountReader} from "./interfaces/IHyperCoreAccountReader.sol";
import {ICoreWriter} from "./interfaces/ICoreWriter.sol";
import {InverseOps} from "./libraries/InverseOps.sol";

/// @title InverseToken: -1x of one stock (SPEC section 3), LiquidV vault pattern.
/// @notice The contract is its own Hyperliquid account: it calls CoreWriter itself
/// (through the InverseOps library by delegatecall, so msg.sender is still this
/// contract), so orders land in its own account and there is no trading key and
/// no adapter. It holds cash USDC on the EVM side (target 10% of NAV for instant
/// sales) plus account equity read through a mockable reader. Mint and redeem at
/// NAV with minimum-out arguments; larger or unfunded sales queue FIFO and are
/// paid after the short is cut and the USDC lands. Cash is derived from the USDC
/// balance, never from a keeper-set number. Every order carries a cloid, an IOC
/// price limit and a size cap, and is only treated as filled after the keeper
/// reports the orderStatus result AND a later fresh reading shows the position
/// moved. The tracking checkpoint is taken after that fill, not at placement.
/// Keeper is untrusted: it cannot withdraw, choose recipients, set cash, set a
/// closing fee, or confirm a fill the position does not show. LiquidV/HyperTrade
/// reference code was not available for this round; the pattern is implemented
/// from the review comments and SPEC, not copied. Operations logic lives in the
/// external InverseOps library only so this contract fits EIP-170; deployment
/// must deploy and link that library first.
contract InverseToken is ERC20, ReentrancyGuard {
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
    uint256 internal constant MIN_SEED_COMMIT_USD = 1e6; // $1: dust cannot bloat the seed payout loop
    uint256 internal constant MAX_SEED_COMMITTERS = 256; // bounds the seed payout loop (finding F)

    IERC20 internal immutable usdc;
    address internal immutable treasury;
    IHyperCoreAccountReader internal immutable reader;
    ICoreWriter internal immutable coreWriter;
    uint32 internal immutable perpAsset;
    uint32 internal immutable perpDexIndex;

    address public guardian;
    address public keeper;
    InverseOps.State internal S;

    struct MintRequest {
        address owner;
        address receiver;
        uint256 usd;
        uint256 minShares;
        uint256 requestedAt;
        bool done;
    }

    MintRequest[] internal mintRequests;
    uint256 internal mintHead;

    enum TransitKind { None, ToCore, FromCore }
    enum OrderKind { None, Trade, QueueDecrease, Rebalance, DailyReset, BreakerCut, SeedIncrease }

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
    event SeedWindowReopened(uint256 seedDeadline);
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
    error CommitTooSmall(uint256 usd);
    error TooManyCommitters();

    constructor(
        string memory name_,
        string memory symbol_,
        address usdc_,
        address treasury_,
        address reader_,
        address coreWriter_,
        uint32 perpAsset_,
        uint32 perpDexIndex_,
        address guardian_
    ) ERC20(name_, symbol_) {
        if (
            usdc_ == address(0) || treasury_ == address(0) || reader_ == address(0) || coreWriter_ == address(0)
                || guardian_ == address(0)
        ) revert ZeroAddress();
        usdc = IERC20(usdc_);
        treasury = treasury_;
        reader = IHyperCoreAccountReader(reader_);
        coreWriter = ICoreWriter(coreWriter_);
        perpAsset = perpAsset_;
        perpDexIndex = perpDexIndex_;
        guardian = guardian_;
        keeper = guardian_;
        S.seedTargetUsd = SEED_TARGET_USD;
        S.sizeStepUsd = 1e6;
        // Seed window starts at the first commitment, not at deployment, so a
        // starter token need not be seeded within 7 days of deploying it.
        S.seedDeadline = 0;
        S.checkpointNavPerShare = 1e18;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper && msg.sender != guardian) revert NotKeeper();
        _;
    }

    function _config() internal view returns (InverseOps.Config memory) {
        return InverseOps.Config(address(usdc), treasury, address(reader), address(coreWriter), perpAsset, perpDexIndex);
    }

    // Share hooks for the InverseOps library (delegatecall context). Only this
    // contract itself may call them, which is exactly the library's context.
    function mintShares(address to, uint256 shares) external {
        if (msg.sender != address(this)) revert NotGuardian();
        _mint(to, shares);
    }

    function burnShares(uint256 shares) external {
        if (msg.sender != address(this)) revert NotGuardian();
        _burn(address(this), shares);
    }

    function setKeeper(address k) external onlyGuardian {
        if (k == address(0)) revert ZeroAddress();
        keeper = k;
        emit KeeperSet(k);
    }

    function setGuardian(address g) external onlyGuardian {
        if (g == address(0)) revert ZeroAddress();
        guardian = g;
        emit GuardianSet(g);
    }

    function setMintsPaused(bool p) external onlyGuardian {
        S.mintsPaused = p;
        emit MintsPaused(p);
    }

    function setSizeStepUsd(uint256 step) external onlyGuardian {
        if (step == 0 || step > MIN_ORDER_USD) revert BadConfig();
        S.sizeStepUsd = step;
    }

    function mintsPaused() external view returns (bool) { return S.mintsPaused; }
    function breakerTripped() external view returns (bool) { return S.breakerTripped; }
    function seeded() external view returns (bool) { return S.seeded; }
    function queuedShares() external view returns (uint256) { return S.queuedShares; }
    function pendingTradeUsd() external view returns (int256) { return S.pendingTradeUsd; }

    // ------------------------------------------------------------- accounting
    function state() public view returns (IHyperCoreAccountReader.AccountState memory) {
        return InverseOps.state(_config());
    }

    function cashUsd() public view returns (uint256) { return InverseOps.cashUsd(S, _config()); }
    function freeCashUsd() public view returns (uint256) { return InverseOps.freeCashUsd(S, _config()); }
    function totalAssetsSigned() public view returns (int256) { return InverseOps.totalAssetsSigned(S, _config()); }
    function totalAssetsUsd() public view returns (uint256) { return InverseOps.totalAssetsUsd(S, _config()); }
    function navUsd() public view returns (uint256) { return totalAssetsUsd(); }
    function navPerShare() public view returns (uint256) { return InverseOps.navPerShare(S, _config()); }
    function trackingNavPerShare() public view returns (uint256) { return InverseOps.trackingNavPerShare(S, _config()); }
    function leverageBps() public view returns (uint256) { return InverseOps.leverageBps(S, _config()); }
    function queuedGrossEstimateUsd() public view returns (uint256) { return InverseOps.queuedGrossEstimateUsd(S, _config()); }
    function availableForInstantUsd() public view returns (uint256) { return InverseOps.availableForInstantUsd(S, _config()); }
    function outstandingCloid() external view returns (uint128) { return S.outstandingOrder.cloid; }
    function outstandingDeltaUsd() external view returns (int256) { return S.outstandingOrder.deltaUsd; }
    function transitKind() external view returns (TransitKind) { return TransitKind(uint8(S.transit.kind)); }
    function transitAmountUsd() external view returns (uint256) { return S.transit.amountUsd; }

    // ------------------------------------------------------------- ops wrappers
    function confirmTransit() external { InverseOps.confirmTransit(S, _config()); }
    function forceClearTransit() external onlyGuardian { InverseOps.forceClearTransit(S, _config()); }
    function flushTrade() external nonReentrant returns (uint128) { return InverseOps.flushTrade(S, _config()); }
    function confirmOrderStatus(uint128 cloid, uint256 filledUsd) external onlyKeeper {
        InverseOps.confirmOrderStatus(S, _config(), cloid, filledUsd);
    }
    function confirmOrder(uint128 cloid) external nonReentrant returns (bool) {
        return InverseOps.confirmOrder(S, _config(), cloid);
    }
    function failOrder(uint128 cloid, uint8 reason) external onlyKeeper nonReentrant {
        InverseOps.failOrder(S, _config(), cloid, reason);
    }
    function expireOrder(uint128 cloid) external nonReentrant { InverseOps.expireOrder(S, _config(), cloid); }
    function queueResolveOrder(uint128 cloid) external onlyGuardian { InverseOps.queueResolveOrder(S, cloid); }
    function resolveOrder(uint128 cloid) external onlyGuardian nonReentrant {
        InverseOps.resolveOrder(S, _config(), cloid);
    }
    function consecutiveOrderFailures() external view returns (uint256) { return S.consecutiveOrderFailures; }
    function seedDeadline() external view returns (uint256) { return S.seedDeadline; }
    function seedCommitterCount() external view returns (uint256) { return S.seedCommitters.length; }
    function executeSeed() external nonReentrant returns (uint128) { return InverseOps.executeSeed(S, _config()); }
    function processRedemptions(uint256 n) external nonReentrant returns (uint256) {
        return InverseOps.processRedemptions(S, _config(), n);
    }
    function fundQueue() external nonReentrant returns (uint256) {
        return InverseOps.processRedemptions(S, _config(), 1);
    }
    function rebalance(uint256 priceLimitPx) external nonReentrant returns (uint128) {
        return InverseOps.rebalance(S, _config(), priceLimitPx);
    }
    function dailyReset() external nonReentrant returns (uint128) { return InverseOps.dailyReset(S, _config()); }
    function tripBreaker() external { InverseOps.tripBreaker(S, _config()); }
    function breakerCut() external nonReentrant returns (uint128) { return InverseOps.breakerCut(S, _config()); }
    function clearBreaker() external onlyGuardian { InverseOps.clearBreaker(S, _config()); }
    function trackingGapBps() public view returns (int256) { return InverseOps.trackingGapBps(S, _config()); }
    function checkTracking() external returns (int256) { return InverseOps.checkTracking(S, _config()); }
    function windDown() external onlyGuardian nonReentrant returns (uint256) {
        return InverseOps.windDown(S, _config());
    }

    function commitSeed(uint256 usd) external nonReentrant returns (uint256 total) {
        return _commitSeed(msg.sender, usd);
    }

    /// Commit seed for a receiver (for example a basket filling a new i-token
    /// from its own seed slice). Shares are issued to the receiver at fill.
    function commitSeedFor(address receiver, uint256 usd) external nonReentrant returns (uint256 total) {
        if (receiver == address(0)) revert ZeroAddress();
        return _commitSeed(receiver, usd);
    }

    function _commitSeed(address receiver, uint256 usd) internal returns (uint256 total) {
        if (S.seeded || S.seedPending || S.woundDown) revert AlreadySeeded();
        if (S.transit.kind != InverseOps.TransitKind.None) revert InTransit();
        if (S.seedDeadline != 0 && block.timestamp > S.seedDeadline) revert SeedClosed();
        if (usd < MIN_SEED_COMMIT_USD) revert CommitTooSmall(usd);
        bool isNew = S.seedCommitOf[receiver] == 0;
        if (isNew && S.seedCommitters.length >= MAX_SEED_COMMITTERS) revert TooManyCommitters();
        uint256 before = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), usd);
        uint256 got = usdc.balanceOf(address(this)) - before;
        if (got < MIN_SEED_COMMIT_USD) revert CommitTooSmall(got);
        if (S.seedDeadline == 0) S.seedDeadline = block.timestamp + SEED_WINDOW;
        if (isNew) S.seedCommitters.push(receiver);
        S.seedCommitOf[receiver] += got;
        S.seedCommitUsd += got;
        total = S.seedCommitUsd;
        emit SeedCommitted(msg.sender, receiver, got, total);
    }


    /// Guardian may reopen the seed window once after an expiry that left no
    /// commitments (for example everyone refunded). One reopen only.
    function reopenSeedWindow() external onlyGuardian {
        if (S.seeded || S.seedPending || S.woundDown) revert AlreadySeeded();
        if (S.seedWindowReopened || S.seedCommitUsd != 0) revert SeedClosed();
        if (S.seedDeadline == 0 || block.timestamp <= S.seedDeadline) revert SeedClosed();
        S.seedWindowReopened = true;
        S.seedDeadline = block.timestamp + SEED_WINDOW;
        emit SeedWindowReopened(S.seedDeadline);
    }


    /// Full refund if the seed never fills by the deadline (or an executed seed
    /// order failed and the money is back on the EVM side).
    function refundSeed() external nonReentrant returns (uint256 usd) {
        if (S.seeded || S.seedPending) revert AlreadySeeded();
        if (S.seedDeadline == 0 || block.timestamp <= S.seedDeadline) revert SeedClosed();
        usd = S.seedCommitOf[msg.sender];
        if (usd == 0) revert Zero();
        if (usdc.balanceOf(address(this)) < usd) revert InsufficientCash();
        S.seedCommitOf[msg.sender] = 0;
        S.seedCommitUsd -= usd;
        usdc.safeTransfer(msg.sender, usd);
        emit SeedRefunded(msg.sender, usd);
    }


    /// Instant mint at NAV (LiquidV pattern). The 0.05% trade-cost charge stays
    /// in the token; the short grows by the gross amount in the same call
    /// (netted against any opposite pending trade, held only under $10).
    function mint(uint256 usd, uint256 minShares, address receiver, uint256 priceLimitPx)
        external
        nonReentrant
        returns (uint256 shares)
    {
        return _mintInstant(msg.sender, usd, minShares, receiver, priceLimitPx);
    }

    function _mintInstant(address payer, uint256 usd, uint256 minShares, address receiver, uint256 priceLimitPx)
        internal
        returns (uint256 shares)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (S.mintsPaused || S.breakerTripped) revert Paused();
        if (usd == 0) revert Zero();
        InverseOps.checkInstantOpen(S, _config());
        IHyperCoreAccountReader.AccountState memory s = state();
        InverseOps.fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 navBefore = navPerShare();
        uint256 before = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(payer, address(this), usd);
        uint256 got = usdc.balanceOf(address(this)) - before;
        if (got == 0) revert Zero();
        InverseOps.noteCashFlow(S, int256(got));
        uint256 tradeCost = (got * TRADE_COST_BPS + 9999) / 10000;
        shares = Math.mulDiv(got - tradeCost, 1e30, navBefore);
        if (shares == 0) revert Zero();
        if (shares < minShares) revert TooLittleShares(shares, minShares);
        S.keptFeesSinceCheckpointUsd += tradeCost;
        _mint(receiver, shares);
        emit Minted(payer, receiver, got, shares, tradeCost);
        InverseOps.accrueAndFlush(S, _config(), int256(got), priceLimitPx, s);
        InverseOps.topUpExcessCash(S, _config(), s);
    }


    /// Escrow dollars now, price shares at execution from fresh NAV. No shares
    /// and no NAV pricing at request time, so there is no free option.
    function requestMint(uint256 usd, uint256 minShares, address receiver)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (!S.seeded) revert NotSeeded();
        // Escrow must never land during a transit: even though arrival is
        // measured on cashUsd (escrow excluded), blocking the request keeps
        // the attack surface closed outright (finding A).
        if (S.transit.kind != InverseOps.TransitKind.None) revert InTransit();
        if (receiver == address(0)) revert ZeroAddress();
        if (usd == 0) revert Zero();
        uint256 before = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), usd);
        uint256 got = usdc.balanceOf(address(this)) - before;
        if (got == 0) revert Zero();
        S.mintEscrowUsd += got;
        id = mintRequests.length;
        mintRequests.push(MintRequest(msg.sender, receiver, got, minShares, block.timestamp, false));
        emit MintRequested(id, msg.sender, receiver, got);
    }

    function executeMint(uint256 id) external nonReentrant returns (uint256 shares) {
        return _executeMint(id, true);
    }

    function _executeMint(uint256 id, bool flush) internal returns (uint256 shares) {
        MintRequest storage r = mintRequests[id];
        if (r.done) revert AlreadyDone();
        if (S.mintsPaused || S.breakerTripped) revert Paused();
        InverseOps.checkInstantOpen(S, _config());
        IHyperCoreAccountReader.AccountState memory s = state();
        InverseOps.fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 navBefore = navPerShare();
        uint256 tradeCost = (r.usd * TRADE_COST_BPS + 9999) / 10000;
        shares = Math.mulDiv(r.usd - tradeCost, 1e30, navBefore);
        if (shares == 0) revert Zero();
        if (shares < r.minShares) revert TooLittleShares(shares, r.minShares);
        r.done = true;
        S.mintEscrowUsd -= r.usd;
        InverseOps.noteCashFlow(S, int256(r.usd));
        S.keptFeesSinceCheckpointUsd += tradeCost;
        _mint(r.receiver, shares);
        emit MintExecuted(id, r.receiver, r.usd, shares, tradeCost);
        if (flush) {
            InverseOps.accrueAndFlush(S, _config(), int256(r.usd), 0, s);
            InverseOps.topUpExcessCash(S, _config(), s);
        } else {
            InverseOps.accruePending(S, int256(r.usd));
        }
    }

    function refundMint(uint256 id) external nonReentrant {
        MintRequest storage r = mintRequests[id];
        if (r.done) revert AlreadyDone();
        if (msg.sender != r.owner && msg.sender != guardian) revert NotOwner();
        bool blocked = S.mintsPaused || S.breakerTripped;
        if (block.timestamp < r.requestedAt + MINT_TIMEOUT && msg.sender != guardian && !blocked) {
            revert TimeoutNotReached();
        }
        r.done = true;
        S.mintEscrowUsd -= r.usd;
        usdc.safeTransfer(r.owner, r.usd);
        emit MintRefunded(id, r.owner, r.usd);
    }


    function quoteRedeem(uint256 shares)
        public
        view
        returns (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 payout)
    {
        gross = Math.mulDiv(shares, navPerShare(), 1e30);
        exitFee = (gross * EXIT_FEE_BPS + 9999) / 10000;
        tradeCost = (gross * TRADE_COST_BPS + 9999) / 10000;
        uint256 target = totalAssetsUsd() * CASH_TARGET_BPS / 10000;
        uint256 avail = availableForInstantUsd();
        uint256 cashAfter = avail > gross ? avail - gross : 0;
        if (target > 0 && cashAfter < target) {
            uint256 feeBps = LOW_CASH_MAX_BPS * (target - cashAfter) / target;
            lowCashFee = (gross * feeBps + 9999) / 10000;
        }
        uint256 fees = exitFee + lowCashFee + tradeCost;
        payout = gross > fees ? gross - fees : 0;
    }

    /// Instant sale at NAV from cash above the queue's need. The short is cut
    /// by the NAV that left in the same call (netted, held only under $10) and
    /// USDC is moved back toward the cash target, so leverage does not jump.
    function redeem(uint256 shares, uint256 minPayout, address receiver, uint256 priceLimitPx)
        external
        nonReentrant
        returns (uint256 payout)
    {
        return _redeemInstant(msg.sender, shares, minPayout, receiver, priceLimitPx);
    }

    function _redeemInstant(address owner, uint256 shares, uint256 minPayout, address receiver, uint256 priceLimitPx)
        internal
        returns (uint256 payout)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (shares == 0) revert Zero();
        InverseOps.checkInstantOpen(S, _config());
        IHyperCoreAccountReader.AccountState memory s = state();
        InverseOps.fresh(s);
        (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 pay) =
            quoteRedeem(shares);
        payout = pay;
        if (payout < minPayout) revert TooLittlePayout(payout, minPayout);
        uint256 keep = Math.min(lowCashFee, gross * LOW_CASH_KEEP_BPS / 10000);
        uint256 toTreasury = exitFee + (lowCashFee - keep);
        // Full outflow check: payout plus every fee that leaves as cash.
        if (payout + toTreasury > availableForInstantUsd()) revert InsufficientCash();
        uint256 kept = keep + tradeCost;
        S.keptFeesSinceCheckpointUsd += kept;
        InverseOps.noteCashFlow(S, -int256(payout + toTreasury));
        _burn(owner, shares);
        if (toTreasury > 0) usdc.safeTransfer(treasury, toTreasury);
        if (payout > 0) usdc.safeTransfer(receiver, payout);
        emit Redeemed(owner, receiver, shares, payout, exitFee, lowCashFee, tradeCost);
        InverseOps.accrueAndFlush(S, _config(), -int256(gross - kept), priceLimitPx, s);
        InverseOps.refillToTarget(S, _config(), s);
    }

    /// Redeem what cash can cover now and queue the rest for `receiver`.
    /// Used by the zap router so a basket sale never waits on the whole leg.
    function redeemUpTo(uint256 shares, uint256 minPayout, address receiver)
        external
        nonReentrant
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)
    {
        return _redeemUpTo(shares, minPayout, receiver, receiver);
    }

    /// Payout to one address (the zap router, so the basket fee is taken once),
    /// queued claim to another (the seller).
    function redeemUpToFor(uint256 shares, uint256 minPayout, address payoutReceiver, address queueReceiver)
        external
        nonReentrant
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)
    {
        return _redeemUpTo(shares, minPayout, payoutReceiver, queueReceiver);
    }

    function _redeemUpTo(uint256 shares, uint256 minPayout, address receiver, address queueReceiver)
        internal
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)
    {
        if (receiver == address(0) || queueReceiver == address(0)) revert ZeroAddress();
        if (shares == 0) revert Zero();
        if (!S.seeded) revert NotSeeded();
        // A stale reader cannot price an instant sale: queue the whole amount
        // instead of reverting, so a basket sale still exits. An outstanding
        // order or transit no longer queues everything: the instant part
        // redeems and its short cut accrues to pendingTradeUsd (finding C).
        if (!InverseOps.freshOk(_config())) {
            sharesQueued = shares;
            _queueRedeem(msg.sender, queueReceiver, shares);
            if (minPayout > 0) revert TooLittlePayout(0, minPayout);
            return (0, 0, sharesQueued);
        }
        uint256 avail = availableForInstantUsd();
        uint256 navShare = navPerShare();
        uint256 maxShares = Math.mulDiv(avail, 1e30, navShare);
        if (shares <= maxShares) {
            // Cash covers the whole sale: redeem it all, no haircut. Fees come
            // out of gross, so the cash outflow never exceeds the gross.
            sharesRedeemed = shares;
        } else {
            // Cash is the limit: the 2% haircut keeps the cash check exact
            // against the low-cash fee and rounding.
            sharesRedeemed = maxShares * 9800 / 10000;
        }
        if (sharesRedeemed > 0) {
            payout = _redeemInstant(msg.sender, sharesRedeemed, 0, receiver, 0);
        }
        uint256 remainder = shares - sharesRedeemed;
        if (remainder > 0) {
            uint256 remainderGross = Math.mulDiv(remainder, navShare, 1e30);
            if (remainderGross >= MIN_QUEUE_GROSS_USD) {
                sharesQueued = remainder;
                _queueRedeem(msg.sender, queueReceiver, remainder);
            } else {
                // Sub-$10 remainder cannot queue, and must not strand with the
                // caller (the zap router has no way to return it): hand the
                // shares straight back to the queue receiver (finding D).
                _transfer(msg.sender, queueReceiver, remainder);
            }
        }
        if (payout < minPayout) revert TooLittlePayout(payout, minPayout);
    }

    function requestRedeem(uint256 shares, address receiver) external nonReentrant returns (uint256 id) {
        if (receiver == address(0)) revert ZeroAddress();
        return _queueRedeem(msg.sender, receiver, shares);
    }

    function _queueRedeem(address owner, address receiver, uint256 shares) internal returns (uint256 id) {
        if (!S.seeded) revert NotSeeded();
        if (shares == 0) revert Zero();
        // Minimum queue size so dust cannot grief the queue or underflow fees.
        // Priced when a fresh reading exists; a stale reader never blocks exit
        // to the queue, but the share floor still blocks 1-wei entries.
        if (shares < 1e18) revert QueueTooSmall(shares);
        try this.navPerShare() returns (uint256 navShare) {
            uint256 gross = Math.mulDiv(shares, navShare, 1e30);
            if (gross < MIN_QUEUE_GROSS_USD) revert QueueTooSmall(gross);
        } catch {}
        _transfer(owner, address(this), shares);
        S.queuedShares += shares;
        id = S.redeemQueue.length;
        S.redeemQueue.push(InverseOps.RedeemRequest(owner, receiver, shares, block.timestamp, false, false, false, false, 0, 0));
        emit RedeemQueued(id, owner, receiver, shares);
    }

    function cancelRedeem(uint256 id) external nonReentrant {
        InverseOps.RedeemRequest storage r = S.redeemQueue[id];
        if (r.done || r.cancelled || r.crystallised) revert AlreadyDone();
        if (r.locked) revert Locked();
        if (msg.sender != r.owner) revert NotOwner();
        r.cancelled = true;
        S.queuedShares -= r.shares;
        _transfer(address(this), r.owner, r.shares);
        emit RedeemCancelled(id, r.owner, r.shares);
    }


    /// Keeper batch netting: execute pending mints and process queued sales in
    /// one call so their short deltas net before any order is placed. Sub-$10
    /// net trades are held in pendingTradeUsd; the 0.05% charge still applies.
    function processBatch(uint256 mintCount, uint256 redeemCount) external nonReentrant {
        uint256 executed;
        for (uint256 i = mintHead; i < mintRequests.length && executed < mintCount; ++i) {
            if (mintRequests[i].done) continue;
            _executeMint(i, false);
            executed++;
        }
        while (mintHead < mintRequests.length && mintRequests[mintHead].done) mintHead++;
        if (redeemCount > 0) {
            InverseOps.processRedemptions(S, _config(), redeemCount);
        } else if (executed > 0) {
            IHyperCoreAccountReader.AccountState memory s = state();
            InverseOps.fresh(s);
            InverseOps.flushPending(S, _config(), 0, s);
            InverseOps.topUpExcessCash(S, _config(), s);
        }
    }



}
