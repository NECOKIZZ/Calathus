// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHyperCoreAccountReader} from "./interfaces/IHyperCoreAccountReader.sol";
import {ICoreWriterAdapter} from "./interfaces/ICoreWriterAdapter.sol";

/// @title InverseToken: -1x of one stock (SPEC section 3).
/// @notice The contract is its own Hyperliquid account. It holds cash USDC on HyperEVM
/// (target 10% of NAV for instant sales) plus account equity read through a mockable
/// reader. Mint is two step escrow so shares are never issued against an unfilled
/// order. Instant redeem pays from cash with exit and low cash fees. Larger sales
/// queue FIFO. Anyone can rebalance outside the 0.90x to 1.11x band, run the daily
/// 21:00 UTC reset, check tracking, or trip the breaker. Keeper is untrusted, every
/// amount is re-derived on chain, keeper cannot withdraw or choose recipients.
contract InverseToken is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant CASH_TARGET_BPS = 1000;
    uint256 public constant BAND_LOW_BPS = 9000;
    uint256 public constant BAND_HIGH_BPS = 11100;
    uint256 public constant BREAKER_BPS = 15000;
    uint256 public constant EXIT_FEE_BPS = 10;
    uint256 public constant LOW_CASH_MAX_BPS = 100;
    uint256 public constant LOW_CASH_KEEP_BPS = 50;
    uint256 public constant TRACK_WARN_BPS = 25;
    uint256 public constant TRACK_BREAKER_BPS = 50;
    uint256 public constant SPOT_WARN_BPS = 150;
    uint64 public constant STALE_LIMIT = 300;
    uint256 public constant MINT_TIMEOUT = 1 days;

    IERC20 public immutable usdc;
    address public immutable treasury;
    IHyperCoreAccountReader public immutable reader;
    ICoreWriterAdapter public immutable writer;
    uint32 public immutable perpAsset;
    uint32 public immutable perpDexIndex;

    address public guardian;
    address public keeper;
    bool public mintsPaused;
    bool public breakerTripped;

    uint256 public cashUsd; // plain USDC held here, 1e6 units
    int256 public inTransitUsd;
    uint256 public pendingMintUsd;

    struct MintRequest {
        address owner;
        uint256 usd;
        uint256 shares;
        uint256 requestedAt;
        bool done;
    }

    struct RedeemRequest {
        address owner;
        uint256 shares;
        uint256 queuedAt;
        bool done;
        bool cancelled;
    }

    MintRequest[] public mintRequests;
    RedeemRequest[] public redeemQueue;
    uint256 public queueHead;

    uint256 public checkpointNavPerShare;
    uint256 public checkpointMarkPx;
    uint256 public checkpointSpotPx;
    uint256 public lastResetDay;

    event MintRequested(uint256 indexed id, address indexed owner, uint256 usd, uint256 shares);
    event MintExecuted(uint256 indexed id, address indexed owner, uint256 usd, uint256 shares);
    event MintRefunded(uint256 indexed id, address indexed owner, uint256 usd);
    event Redeemed(address indexed owner, uint256 shares, uint256 payout, uint256 exitFee, uint256 lowCashFee);
    event RedeemQueued(uint256 indexed id, address indexed owner, uint256 shares);
    event RedeemCancelled(uint256 indexed id, address indexed owner, uint256 shares);
    event RedeemSettled(uint256 indexed id, address indexed owner, uint256 shares, uint256 payout);
    event Rebalanced(int256 deltaUsd, uint256 leverageBps);
    event DailyReset(uint256 day, int256 deltaUsd);
    event BreakerTripped(string reason);
    event BreakerCleared();
    event TrackingWarning(int256 gapBps, bool spot);
    event TransitConfirmed(uint256 usd);
    event KeeperSet(address keeper);
    event MintsPaused(bool paused);

    error NotGuardian();
    error NotKeeper();
    error Paused();
    error Zero();
    error Stale();
    error WrongSign();
    error InsufficientCash();
    error QueueActive();
    error NotDue();
    error AlreadyDone();
    error NotOwner();
    error TimeoutNotReached();
    error BadNav();
    error ResetDone();

    constructor(
        string memory name_,
        string memory symbol_,
        address usdc_,
        address treasury_,
        address reader_,
        address writer_,
        uint32 perpAsset_,
        uint32 perpDexIndex_,
        address guardian_
    ) ERC20(name_, symbol_) {
        usdc = IERC20(usdc_);
        treasury = treasury_;
        reader = IHyperCoreAccountReader(reader_);
        writer = ICoreWriterAdapter(writer_);
        perpAsset = perpAsset_;
        perpDexIndex = perpDexIndex_;
        guardian = guardian_;
        keeper = guardian_;
        checkpointNavPerShare = 1e18;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    modifier onlyKeeper() {
        if (msg.sender != keeper && msg.sender != guardian) revert NotKeeper();
        _;
    }

    function setKeeper(address k) external onlyGuardian {
        keeper = k;
        emit KeeperSet(k);
    }

    function setMintsPaused(bool p) external onlyGuardian {
        mintsPaused = p;
        emit MintsPaused(p);
    }

    function state() public view returns (IHyperCoreAccountReader.AccountState memory) {
        return reader.accountState(address(this), perpAsset, perpDexIndex);
    }

    function _fresh(IHyperCoreAccountReader.AccountState memory s) internal view {
        if (s.coreTime == 0 || s.coreTime + STALE_LIMIT < block.timestamp) revert Stale();
    }

    function navUsd() public view returns (uint256) {
        IHyperCoreAccountReader.AccountState memory s = state();
        int256 nav = int256(cashUsd) + s.accountEquityUsd + inTransitUsd;
        if (nav < 0) revert BadNav();
        return uint256(nav);
    }

    function navPerShare() public view returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return 1e18;
        return Math.mulDiv(navUsd(), 1e30, supply);
    }

    function leverageBps() public view returns (uint256) {
        uint256 nav = navUsd();
        if (nav == 0) return 0;
        int256 n = state().signedNotionalUsd;
        uint256 absN = n < 0 ? uint256(-n) : uint256(n);
        return Math.mulDiv(absN, 10000, nav);
    }

    // ------------------------------------------------------------- mint
    function requestMint(uint256 usd) external nonReentrant returns (uint256 id) {
        if (mintsPaused || breakerTripped) revert Paused();
        if (usd == 0) revert Zero();
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 shares = Math.mulDiv(usd, 1e30, navPerShare());
        if (shares == 0) revert Zero();
        usdc.safeTransferFrom(msg.sender, address(this), usd);
        pendingMintUsd += usd;
        id = mintRequests.length;
        mintRequests.push(MintRequest(msg.sender, usd, shares, block.timestamp, false));
        emit MintRequested(id, msg.sender, usd, shares);
    }

    function executeMint(uint256 id) external onlyKeeper nonReentrant {
        MintRequest storage r = mintRequests[id];
        if (r.done) revert AlreadyDone();
        r.done = true;
        pendingMintUsd -= r.usd;
        inTransitUsd += int256(r.usd);
        writer.increaseShort(r.usd);
        _mint(r.owner, r.shares);
        _checkpoint();
        emit MintExecuted(id, r.owner, r.usd, r.shares);
    }

    function refundMint(uint256 id) external nonReentrant {
        MintRequest storage r = mintRequests[id];
        if (r.done) revert AlreadyDone();
        if (msg.sender != r.owner && msg.sender != guardian) revert NotOwner();
        if (block.timestamp < r.requestedAt + MINT_TIMEOUT && msg.sender != guardian) {
            revert TimeoutNotReached();
        }
        r.done = true;
        pendingMintUsd -= r.usd;
        usdc.safeTransfer(r.owner, r.usd);
        emit MintRefunded(id, r.owner, r.usd);
    }

    function confirmTransit(uint256 usd) external onlyKeeper {
        if (int256(usd) > inTransitUsd) revert Zero();
        inTransitUsd -= int256(usd);
        emit TransitConfirmed(usd);
    }

    /// Keeper moves settled equity back to cash accounting after a close. Cash itself
    /// must already have arrived as USDC, this only records it against NAV so the
    /// same dollars are not counted in both cash and equity by the reader.
    function recordCashArrival(uint256 usd) external onlyKeeper {
        cashUsd += usd;
    }

    // ------------------------------------------------------------- redeem
    function quoteRedeem(uint256 shares)
        public
        view
        returns (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 payout)
    {
        gross = Math.mulDiv(shares, navPerShare(), 1e30);
        exitFee = Math.mulDiv(gross, EXIT_FEE_BPS, 10000, Math.Rounding.Ceil);
        uint256 nav = navUsd();
        uint256 target = Math.mulDiv(nav, CASH_TARGET_BPS, 10000);
        uint256 cashAfter = cashUsd > gross ? cashUsd - gross : 0;
        if (target > 0 && cashAfter < target) {
            uint256 feeBps = Math.mulDiv(LOW_CASH_MAX_BPS, target - cashAfter, target);
            lowCashFee = Math.mulDiv(gross, feeBps, 10000, Math.Rounding.Ceil);
        }
        payout = gross - exitFee - lowCashFee;
    }

    function redeem(uint256 shares) external nonReentrant returns (uint256 payout) {
        if (shares == 0) revert Zero();
        if (_queueActive()) revert QueueActive();
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 pay) = quoteRedeem(shares);
        payout = pay;
        if (payout + exitFee > cashUsd) revert InsufficientCash();
        _burn(msg.sender, shares);
        uint256 keep = Math.min(lowCashFee, Math.mulDiv(gross, LOW_CASH_KEEP_BPS, 10000));
        uint256 toTreasury = exitFee + (lowCashFee - keep);
        cashUsd -= payout + toTreasury;
        if (toTreasury > 0) usdc.safeTransfer(treasury, toTreasury);
        usdc.safeTransfer(msg.sender, payout);
        emit Redeemed(msg.sender, shares, payout, exitFee, lowCashFee);
    }

    function queueRedeem(uint256 shares) external nonReentrant returns (uint256 id) {
        if (shares == 0) revert Zero();
        _transfer(msg.sender, address(this), shares);
        id = redeemQueue.length;
        redeemQueue.push(RedeemRequest(msg.sender, shares, block.timestamp, false, false));
        emit RedeemQueued(id, msg.sender, shares);
    }

    function cancelRedeem(uint256 id) external nonReentrant {
        RedeemRequest storage r = redeemQueue[id];
        if (r.done || r.cancelled) revert AlreadyDone();
        if (msg.sender != r.owner) revert NotOwner();
        r.cancelled = true;
        _transfer(address(this), r.owner, r.shares);
        emit RedeemCancelled(id, r.owner, r.shares);
    }

    function settleRedeem(uint256 id, uint256 closingFeeUsd) external onlyKeeper nonReentrant {
        _advanceHead();
        if (id != queueHead) revert NotDue();
        RedeemRequest storage r = redeemQueue[id];
        if (r.done || r.cancelled) revert AlreadyDone();
        uint256 gross = Math.mulDiv(r.shares, navPerShare(), 1e30);
        uint256 exitFee = Math.mulDiv(gross, EXIT_FEE_BPS, 10000, Math.Rounding.Ceil);
        uint256 payout = gross - exitFee - closingFeeUsd;
        if (payout + exitFee > cashUsd) revert InsufficientCash();
        r.done = true;
        queueHead++;
        _burn(address(this), r.shares);
        cashUsd -= payout + exitFee;
        if (exitFee > 0) usdc.safeTransfer(treasury, exitFee);
        usdc.safeTransfer(r.owner, payout);
        emit RedeemSettled(id, r.owner, r.shares, payout);
    }

    function _queueActive() internal view returns (bool) {
        for (uint256 i = queueHead; i < redeemQueue.length; i++) {
            if (!redeemQueue[i].done && !redeemQueue[i].cancelled) return true;
        }
        return false;
    }

    function _advanceHead() internal {
        while (
            queueHead < redeemQueue.length
                && (redeemQueue[queueHead].done || redeemQueue[queueHead].cancelled)
        ) {
            queueHead++;
        }
    }

    // ------------------------------------------------------------- rebalance
    function rebalance() external nonReentrant {
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 lev = leverageBps();
        if (lev >= BAND_LOW_BPS && lev <= BAND_HIGH_BPS) revert NotDue();
        int256 delta = _targetDelta(s);
        writer.adjustShort(delta);
        _checkpoint();
        emit Rebalanced(delta, lev);
    }

    function dailyReset() external nonReentrant {
        uint256 day = block.timestamp / 1 days;
        uint256 secs = block.timestamp % 1 days;
        if (secs < 21 hours) revert NotDue();
        if (lastResetDay == day) revert ResetDone();
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        lastResetDay = day;
        int256 delta = _targetDelta(s);
        if (delta != 0) writer.adjustShort(delta);
        _checkpoint();
        emit DailyReset(day, delta);
    }

    function _targetDelta(IHyperCoreAccountReader.AccountState memory s) internal view returns (int256) {
        uint256 nav = navUsd();
        int256 current = s.signedNotionalUsd < 0 ? -s.signedNotionalUsd : s.signedNotionalUsd;
        return int256(nav) - current;
    }

    function _checkpoint() internal {
        IHyperCoreAccountReader.AccountState memory s = state();
        checkpointNavPerShare = navPerShare();
        checkpointMarkPx = s.markPx;
        checkpointSpotPx = s.spotPx;
    }

    // ------------------------------------------------------------- breaker and tracking
    function tripBreaker() external {
        IHyperCoreAccountReader.AccountState memory s = state();
        bool stale = s.coreTime == 0 || s.coreTime + STALE_LIMIT < block.timestamp;
        if (!stale && s.signedNotionalUsd <= 0 && leverageBps() <= BREAKER_BPS) revert NotDue();
        breakerTripped = true;
        mintsPaused = true;
        emit BreakerTripped(stale ? "stale" : s.signedNotionalUsd > 0 ? "wrong sign" : "leverage");
    }

    function clearBreaker() external onlyGuardian {
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 lev = leverageBps();
        if (lev < BAND_LOW_BPS || lev > BAND_HIGH_BPS) revert NotDue();
        breakerTripped = false;
        mintsPaused = false;
        _checkpoint();
        emit BreakerCleared();
    }

    /// Returns tracking gap in bps versus perp mark. Positive means token beat -1x.
    function trackingGapBps() public view returns (int256) {
        if (checkpointMarkPx == 0 || checkpointNavPerShare == 0) return 0;
        IHyperCoreAccountReader.AccountState memory s = state();
        int256 tokenRet = _returnBps(navPerShare(), checkpointNavPerShare);
        int256 markRet = _returnBps(s.markPx, checkpointMarkPx);
        return tokenRet + markRet;
    }

    function checkTracking() external returns (int256 gap) {
        gap = trackingGapBps();
        uint256 absGap = gap < 0 ? uint256(-gap) : uint256(gap);
        IHyperCoreAccountReader.AccountState memory s = state();
        if (checkpointSpotPx > 0 && s.spotPx > 0) {
            int256 spotGap = _returnBps(navPerShare(), checkpointNavPerShare)
                + _returnBps(s.spotPx, checkpointSpotPx);
            uint256 absSpot = spotGap < 0 ? uint256(-spotGap) : uint256(spotGap);
            if (absSpot > SPOT_WARN_BPS) emit TrackingWarning(spotGap, true);
        }
        if (absGap > TRACK_BREAKER_BPS) {
            breakerTripped = true;
            mintsPaused = true;
            emit TrackingWarning(gap, false);
            emit BreakerTripped("tracking");
        } else if (absGap > TRACK_WARN_BPS) {
            emit TrackingWarning(gap, false);
        }
    }

    function _returnBps(uint256 nowPx, uint256 thenPx) internal pure returns (int256) {
        if (thenPx == 0) return 0;
        return (int256(nowPx) - int256(thenPx)) * 10000 / int256(thenPx);
    }
}
