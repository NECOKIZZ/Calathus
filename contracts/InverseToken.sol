// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHyperCoreAccountReader} from "./interfaces/IHyperCoreAccountReader.sol";
import {ICoreWriter, ICoreDepositWallet, CoreActions} from "./interfaces/ICoreWriter.sol";

/// @title InverseToken: -1x of one stock (SPEC section 3), agent model.
/// @notice How it works, and why it is built this way:
///
/// CUSTODY. This contract owns its own HyperCore account (its address). Users' USDC
/// only ever sits in this contract on HyperEVM or in that HyperCore account. Nobody,
/// including the guardian and the agents, can send it anywhere else: the only money
/// moves this contract can make are between its own EVM balance, its own HyperCore
/// spot balance and its own perp dex balance, plus payouts to sellers and fees to the
/// treasury. This is how Bounce's LeveragedToken works (bounce-tech/bounce-smart-contracts).
///
/// TRADING. The short is traded by up to three approved API wallets ("agents"), the
/// same way Bounce and LiquidV run their vaults. Hyperliquid lets an API wallet place
/// and cancel orders for an account but never withdraw or transfer out of it. The
/// contract approves them with CoreWriter's addApiWallet action and the guardian can
/// revoke any of them in one call. An earlier version placed orders from the contract
/// through CoreWriter and then had to prove each fill on chain (cloids, keeper
/// attestations, partial fills, transit proofs); almost every bug we found lived in
/// that proving layer, and neither Bounce nor LiquidV does it. Elysium (Kinetiq) also
/// expects this model: its write lane signs orders with a trade-only agent that a
/// HyperEVM contract approved, so a Kinetiq keeper can take one of the three slots later.
///
/// NAV. Bounce's formula: USDC on HyperEVM + USDC bridging between the chains +
/// HyperCore spot USDC + perp account value. Account value already includes unrealised
/// PnL and funding, so nothing is double counted. Right after any money move the reads
/// can be one block out of date, so every move freezes mint, redeem and the queue for
/// 5 seconds and 20 L1 blocks (Bounce's _freeze). A bridge can take longer than that,
/// so a bridge also keeps the token frozen until it lands, counted in NAV meanwhile
/// (Bounce counts it only in the L1 block it was sent). Buyers aren't turned away:
/// mintOrQueue queues a buy during a transfer and fills it at NAV once the money lands
/// (docs/TRANSIT.md, which also records the LiquidV way as the alternative).
///
/// WHAT STAYS OURS. Mint and redeem at NAV with minimum-out arguments, the 10% cash
/// buffer and low-cash fee, a FIFO redeem queue that anyone can process (LiquidV), the
/// 0.90x-1.11x band and 21:00 UTC daily reset (enforced by a heartbeat, see below), the
/// permissionless 1.5x breaker, tracking against the perp mark and the spot token,
/// community seeding, and our fee schedule.
///
/// WHAT KEEPS THE AGENTS HONEST. They cannot take money out. If they stop hedging,
/// leverage leaves the band and anyone can trip the breaker at 1.5x or on a 0.5%
/// tracking gap; mints pause on their own if no at-1x checkpoint has been recorded for
/// 26 hours (LiquidV pauses buys on a missed heartbeat the same way); unhedged cash from
/// new mints is capped; redemptions keep working throughout.
contract InverseToken is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ constants
    uint256 internal constant CASH_TARGET_BPS = 1000; // 10% of NAV kept as USDC on HyperEVM
    uint256 internal constant BAND_LOW_BPS = 9000; // 0.90x
    uint256 internal constant BAND_HIGH_BPS = 11100; // 1.11x
    uint256 internal constant CHECKPOINT_GAP_BPS = 100; // a checkpoint is only taken at ~1x: short within 1% of NAV...
    uint256 internal constant CHECKPOINT_MIN_GAP_USD = 12e6; // ...or within $12, Hyperliquid's $10 minimum order plus slack
    uint256 internal constant BREAKER_BPS = 15000; // 1.5x
    uint256 internal constant EXIT_FEE_BPS = 10; // 0.1% to treasury
    uint256 internal constant TRADE_COST_BPS = 5; // 0.05% kept in the token on mint and instant sale
    uint256 internal constant QUICK_SECS = 15 minutes; // shares bought this recently are "fresh"
    uint256 internal constant QUICK_BPS = 25; //             an instant sale of fresh shares pays 0.25% more, kept
    uint256 internal constant CLOSING_FEE_BPS = 5; // 0.05% kept in the token on queued sales
    uint256 internal constant LOW_CASH_MAX_BPS = 100; // up to 1% when the sale drains the buffer
    uint256 internal constant SEED_FEE_BPS = 100; // 1% when the seed executes
    uint256 internal constant TRACK_WARN_BPS = 25;
    uint256 internal constant TRACK_BREAKER_BPS = 50;
    uint256 internal constant SPOT_WARN_BPS = 150;
    uint256 internal constant MAX_UNHEDGED_BPS = 5000; // after a mint, NAV the short doesn't cover stays under 50% of NAV
    uint256 internal constant MAX_MARK_DEV_BPS = 300; // mint and sell only while the perp mark is within 3% of spot
    uint256 internal constant MIN_MINT_USD = 1e6;
    uint256 internal constant MIN_QUEUE_GROSS_USD = 10e6;
    uint256 internal constant SEED_TARGET_USD = 200e6; // every i token seeds at $200
    uint256 internal constant MIN_SEED_COMMIT_USD = 1e6;
    uint256 internal constant MAX_SEED_COMMITTERS = 256;
    uint256 internal constant MAX_QUEUE_SCAN = 256;
    uint256 internal constant MAX_AGENTS = 3;
    uint64 internal constant STALE_LIMIT = 300;
    uint256 internal constant FREEZE_SECONDS = 5; // Bounce: 5 s ...
    uint64 internal constant FREEZE_L1_BLOCKS = 20; // ... and 20 HyperCore blocks after a money move
    uint256 internal constant STUCK_TRANSFER_AFTER = 1 hours; // guardian may write off a bridge that never landed
    uint256 internal constant DROPPED_BRIDGE_AFTER = 2 minutes; // a slow bridge may not have debited spot before this
    uint256 internal constant MINT_CANCEL_AFTER = 1 hours; // a queued buy can be taken back after this
    uint256 internal constant HEARTBEAT = 26 hours; // daily reset at 21:00 UTC plus slack
    uint256 internal constant SEED_WINDOW = 7 days;
    uint256 internal constant RESET_HOUR_SECS = 21 hours;

    // ----------------------------------------------------------------- immutables
    IERC20 internal immutable usdc;
    address public immutable treasury;
    IHyperCoreAccountReader public immutable reader;
    ICoreWriter public immutable coreWriter;
    ICoreDepositWallet public immutable coreDepositWallet;
    uint32 public immutable perpAsset;
    uint32 public immutable perpDexIndex;

    // ---------------------------------------------------------------------- state
    address public guardian;
    address public pendingGuardian;
    address[3] public agents;

    bool public mintsPaused;
    bool public breakerTripped;
    bool public seeded;
    bool public woundDown;

    // Freeze after money moves (Bounce)
    uint256 public frozenUntilTime;
    uint64 public frozenUntilL1Block;
    // Bridges in flight. Hyperliquid doesn't promise when a bridge lands, and a fixed
    // freeze (Bounce's 5 s / 20 L1 blocks) ends before a slow one does: NAV then reads
    // the money as gone and a buyer mints cheap. So the token stays frozen until the
    // money shows up on the other side, and counts it in NAV while it travels. One
    // bridge at a time, and no money move while one is in flight, so the balances it
    // is checked against only move because of that bridge.
    uint256 public toCoreInFlightUsd; // sent from HyperEVM, not yet on Core spot
    uint256 public toCoreSpotBase; //    Core spot USDC when it was sent
    uint256 public toEvmInFlightUsd; //  asked of Core, not yet back on HyperEVM
    uint256 public toEvmSpotBase; //     Core spot USDC when it was asked
    uint256 public toEvmIdleBase; //     idle USDC on HyperEVM when it was asked
    uint256 public bridgeSentAt;

    // Tracking checkpoint, taken by an operator at ~1x
    uint256 public checkpointNavPerShare;
    uint256 public checkpointMarkPx;
    uint256 public checkpointSpotPx;
    uint256 public lastCheckpointAt;
    uint256 public lastResetDay;
    /// Fees kept in the token since the checkpoint (0.05% trade-cost and closing charges,
    /// kept low-cash fee), per share, 1e30-scaled like navPerShare. Per share, not in
    /// dollars: holders who sell later take their part with them, so a dollar total
    /// overstated what was left and drove the tracking gap negative as holders left.
    uint256 public keptFeesPerShare;

    // Seeding
    uint256 public seedCommitUsd;
    uint256 public seedDeadline;
    bool public seedWindowReopened;
    address[] internal seedCommitters;
    mapping(address => uint256) public seedCommitOf;

    // Redeem queue (LiquidV)
    struct RedeemRequest {
        address owner; // can cancel; shares return here
        address receiver; // gets the payout
        uint256 shares;
        uint64 requestedAt;
        bool done;
        bool cancelled;
    }

    RedeemRequest[] internal redeemQueue;
    uint256 public queueHead;
    uint256 public queuedShares;

    // Quick-resale charge. Each holder's recent shares are counted, not just a timestamp: a holder's
    // fresh shares are the ones received (bought, or sent to them while fresh) since their fresh
    // count was last empty, and they all stay fresh until QUICK_SECS after the latest fresh shares
    // arrived. Shares already old when new ones arrive never become fresh again, and a transfer of
    // old or zero shares passes nothing on. Shares leaving an address count as fresh first, so
    // selling old shares while holding fresh ones still charges the fresh ones, and fresh shares
    // stay fresh when moved. Exempt addresses (the zap router) neither pay nor pass freshness on.
    // Known limit (accepted 20 Dec 2026): sending a holder a tiny amount of fresh shares just before
    // their window ends keeps their recent shares fresh longer; the most they pay is the 0.25% on
    // those recent shares, and the sender gains nothing.
    mapping(address => uint256) internal freshShares;
    mapping(address => uint256) internal freshAt;
    mapping(address => bool) public quickExempt;

    // Buy queue (forward pricing). A buy placed while money is moving between the chains
    // waits here and is filled at NAV once it lands, so nobody buys at a price that
    // misses money in transit, and nobody is turned away. The cash waits outside NAV.
    struct MintRequest {
        address payer; //    gets a refund if it can't be filled
        address receiver; // gets the shares
        uint128 usd;
        uint64 requestedAt;
        bool done;
        uint256 minShares;
    }

    MintRequest[] public mintQueue;
    uint256 public mintQueueHead;
    uint256 public queuedMintUsd;
    // USDC a payout couldn't deliver (the receiver is blocked by USDC), kept out of NAV
    // and claimed with claimOwed, so one blocked receiver can't stall the queues.
    mapping(address => uint256) public owed;
    uint256 public owedTotal;

    // --------------------------------------------------------------------- events
    event AgentSet(uint256 indexed slot, address agent);
    event BridgedToCore(address indexed by, uint256 usd);
    event BridgedToEvm(address indexed by, uint256 usd);
    event MovedToPerp(address indexed by, uint256 usd);
    event MovedToSpot(address indexed by, uint256 usd);
    event BridgeLanded(bool toCore, uint256 usd);
    event MintQueued(uint256 indexed id, address indexed payer, address indexed receiver, uint256 usd);
    event MintRefunded(uint256 indexed id, address indexed payer, uint256 usd);
    event BridgeWrittenOff(bool toCore, uint256 usd, uint256 countedUsd);
    event SetAside(address indexed receiver, uint256 usd);
    event OwedClaimed(address indexed receiver, address to, uint256 usd);
    event Checkpoint(uint256 navPerShare, uint256 markPx, uint256 spotPx, bool dailyReset);
    event SeedCommitted(address indexed payer, address indexed receiver, uint256 usd, uint256 totalCommitUsd);
    event Seeded(uint256 totalCommitUsd, uint256 seedFee, uint256 sharesIssued);
    event SeedRefunded(address indexed owner, uint256 usd);
    event SeedWindowReopened(uint256 seedDeadline);
    event Minted(address indexed payer, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost);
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
    event RedeemPaid(uint256 indexed id, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee);
    event BreakerTripped(string reason);
    event BreakerCleared();
    event TrackingWarning(int256 gapBps, bool spot);
    event GuardianProposed(address guardian);
    event GuardianSet(address guardian);
    event MintsPaused(bool paused);
    event WoundDown(uint256 sweptUsd);
    event QuickExemptSet(address indexed account, bool exempt);

    // --------------------------------------------------------------------- errors
    error NotGuardian();
    error NotOperator();
    error Paused();
    error Zero();
    error ZeroAddress();
    error Stale();
    error Frozen();
    error BridgeInFlight();
    error WrongSign();
    error InsufficientCash();
    error NotDue();
    error AlreadyDone();
    error NotOwner();
    error BadNav();
    error ResidualNav();
    error NotSeeded();
    error AlreadySeeded();
    error SeedClosed();
    error BadSlot();
    error NoCoreAccount();
    error TooLittleShares(uint256 shares, uint256 minShares);
    error TooLittlePayout(uint256 payout, uint256 minPayout);
    error QueueTooSmall(uint256 amount);
    error MintTooSmall(uint256 usd);
    error HedgeBacklog(uint256 unhedgedUsd, uint256 capUsd);
    error MarkOffSpot(uint256 markPx, uint256 spotPx);
    error HeartbeatMissed();
    error CommitTooSmall(uint256 usd);
    error FreshShares(uint256 shares);
    error TooManyCommitters();

    constructor(
        string memory name_,
        string memory symbol_,
        address usdc_,
        address treasury_,
        address reader_,
        address coreWriter_,
        address coreDepositWallet_,
        uint32 perpAsset_,
        uint32 perpDexIndex_,
        address guardian_
    ) ERC20(name_, symbol_) {
        if (
            usdc_ == address(0) || treasury_ == address(0) || reader_ == address(0) || coreWriter_ == address(0)
                || coreDepositWallet_ == address(0) || guardian_ == address(0)
        ) revert ZeroAddress();
        usdc = IERC20(usdc_);
        treasury = treasury_;
        reader = IHyperCoreAccountReader(reader_);
        coreWriter = ICoreWriter(coreWriter_);
        coreDepositWallet = ICoreDepositWallet(coreDepositWallet_);
        perpAsset = perpAsset_;
        perpDexIndex = perpDexIndex_;
        guardian = guardian_;
        checkpointNavPerShare = 1e18;
    }

    // ------------------------------------------------------------------ modifiers
    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    modifier onlyOperator() {
        if (!isOperator(msg.sender)) revert NotOperator();
        _;
    }

    /// Operators are the guardian and the approved agents. On HyperEVM they can only
    /// move this contract's own USDC between its own balances and take checkpoints.
    function isOperator(address who) public view returns (bool) {
        if (who == address(0)) return false;
        if (who == guardian) return true;
        for (uint256 i = 0; i < MAX_AGENTS; ++i) {
            if (agents[i] == who) return true;
        }
        return false;
    }

    // ----------------------------------------------------------------- governance
    /// Two-step handover so a typo cannot lose the guardian role.
    function proposeGuardian(address g) external onlyGuardian {
        if (g == address(0)) revert ZeroAddress();
        pendingGuardian = g;
        emit GuardianProposed(g);
    }

    function acceptGuardian() external {
        if (msg.sender != pendingGuardian) revert NotGuardian();
        guardian = msg.sender;
        pendingGuardian = address(0);
        emit GuardianSet(msg.sender);
    }

    function setQuickExempt(address a, bool on) external onlyGuardian {
        quickExempt[a] = on;
        emit QuickExemptSet(a, on);
    }

    /// `a`'s fresh shares: its recent shares, fresh until 15 minutes after the last fresh shares it
    /// received (0 once that has passed, or if exempt).
    /// Fresh shares never exceed the balance: they leave first.
    function quickSharesOf(address a) public view returns (uint256) {
        return quickExempt[a] || block.timestamp >= freshAt[a] + QUICK_SECS ? 0 : freshShares[a];
    }

    /// Mints make the receiver's new shares fresh, except the seed's (minted at a fixed $1 before
    /// the first checkpoint, so there is no price move to catch). A transfer or burn takes fresh
    /// shares first and passes them on as fresh; a zero or small transfer only moves that many, but
    /// any fresh shares arriving restart the receiver's window for the fresh shares it already has.
    function _update(address from, address to, uint256 value) internal override {
        uint256 moved = lastCheckpointAt == 0 ? 0 : value;
        if (from != address(0)) {
            uint256 f = quickSharesOf(from);
            if (f < moved) moved = f;
            freshShares[from] = f - moved;
        }
        super._update(from, to, value);
        if (moved != 0 && to != address(0) && to != address(this) && !quickExempt[to]) {
            freshShares[to] = quickSharesOf(to) + moved;
            freshAt[to] = block.timestamp;
        }
    }

    function setMintsPaused(bool p) external onlyGuardian {
        mintsPaused = p;
        emit MintsPaused(p);
    }

    /// Approve a trade-only API wallet for this contract's HyperCore account (Bounce's
    /// addAgent). The wallet can place and cancel orders but cannot withdraw. Slot names
    /// are AGENT_0..AGENT_2; approving a new wallet in a slot replaces the old one, and
    /// address(0) revokes it. The account must exist on HyperCore first, which it does
    /// once it has received USDC (the seed's first bridge, or a dust deposit at deploy).
    function setAgent(uint256 slot, address agent) external onlyGuardian {
        if (slot >= MAX_AGENTS) revert BadSlot();
        if (agent != address(0) && !reader.coreUserExists(address(this))) revert NoCoreAccount();
        agents[slot] = agent;
        coreWriter.sendRawAction(CoreActions.addApiWallet(agent, _agentName(slot)));
        emit AgentSet(slot, agent);
    }

    function _agentName(uint256 slot) internal pure returns (string memory) {
        if (slot == 0) return "AGENT_0";
        if (slot == 1) return "AGENT_1";
        return "AGENT_2";
    }

    // ---------------------------------------------------------------- money moves
    /// USDC from this contract on HyperEVM to its own HyperCore spot balance, through
    /// Circle's CoreDepositWallet (hyper-evm-lib bridgeToCore for USDC). Only idle cash
    /// can go: seed commitments stay put until the seed executes.
    function bridgeToCore(uint256 usd) external onlyOperator nonReentrant {
        if (usd == 0) revert Zero();
        IHyperCoreAccountReader.AccountState memory s = _beforeBridge();
        if (usd > idleUsd()) revert InsufficientCash();
        usdc.forceApprove(address(coreDepositWallet), usd);
        coreDepositWallet.deposit(usd, CoreActions.SPOT_DEX);
        usdc.forceApprove(address(coreDepositWallet), 0);
        toCoreInFlightUsd = usd;
        toCoreSpotBase = s.spotUsdcUsd;
        bridgeSentAt = block.timestamp;
        _freeze(s.l1Block);
        emit BridgedToCore(msg.sender, usd);
    }

    /// HyperCore spot USDC back to this contract on HyperEVM (sendAsset to USDC's system
    /// address). Used to refill the 10% buffer and to pay the redeem queue.
    function bridgeToEvm(uint256 usd) external onlyOperator nonReentrant {
        if (usd == 0) revert Zero();
        IHyperCoreAccountReader.AccountState memory s = _beforeBridge();
        if (usd > s.spotUsdcUsd) revert InsufficientCash();
        toEvmInFlightUsd = usd;
        toEvmSpotBase = s.spotUsdcUsd;
        toEvmIdleBase = idleUsd();
        bridgeSentAt = block.timestamp;
        coreWriter.sendRawAction(
            CoreActions.sendUsdc(CoreActions.USDC_SYSTEM_ADDRESS, CoreActions.SPOT_DEX, CoreActions.SPOT_DEX, usd)
        );
        _freeze(s.l1Block);
        emit BridgedToEvm(msg.sender, usd);
    }

    /// Spot USDC to this account's perp dex (margin for the short), to itself.
    function moveToPerp(uint256 usd) external onlyOperator nonReentrant {
        if (usd == 0) revert Zero();
        _noBridgeInFlight(_settleBridges(state()));
        coreWriter.sendRawAction(CoreActions.sendUsdc(address(this), CoreActions.SPOT_DEX, perpDexIndex, usd));
        _freeze(state().l1Block);
        emit MovedToPerp(msg.sender, usd);
    }

    /// Perp dex USDC back to this account's spot balance, to itself.
    function moveToSpot(uint256 usd) external onlyOperator nonReentrant {
        if (usd == 0) revert Zero();
        _noBridgeInFlight(_settleBridges(state()));
        coreWriter.sendRawAction(CoreActions.sendUsdc(address(this), perpDexIndex, CoreActions.SPOT_DEX, usd));
        _freeze(state().l1Block);
        emit MovedToSpot(msg.sender, usd);
    }

    function _freeze(uint64 l1Block) internal {
        uint256 t = block.timestamp + FREEZE_SECONDS;
        if (t > frozenUntilTime) frozenUntilTime = t;
        uint64 b = l1Block + FREEZE_L1_BLOCKS;
        if (b > frozenUntilL1Block) frozenUntilL1Block = b;
    }

    function isFrozen() public view returns (bool) {
        return _frozen(state());
    }

    /// Frozen for the fixed window after any money move, and for as long as a bridge
    /// has not landed.
    function _frozen(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        if (block.timestamp < frozenUntilTime || s.l1Block < frozenUntilL1Block) return true;
        return (toCoreInFlightUsd != 0 && !_toCoreLanded(s)) || (toEvmInFlightUsd != 0 && !_toEvmLanded(s) && !_toEvmDropped(s));
    }

    /// As _frozen, but first clears a bridge that has landed, so a later balance change
    /// (a sale, the next move) can't make it look in flight again. Every function that
    /// moves idle cash or Core spot calls this (or _settleBridges) first.
    function _frozenNow(IHyperCoreAccountReader.AccountState memory s) internal returns (bool) {
        _settleBridges(s);
        return _frozen(s);
    }

    function _toCoreLanded(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        return s.spotUsdcUsd >= toCoreSpotBase + toCoreInFlightUsd;
    }

    /// Landed only when idle cash rose AND spot was debited. A gift to idle cash
    /// before Core debits spot must not lift the freeze: NAV would count the gift
    /// and the still-undebited spot money, and a mint would price off both.
    function _toEvmLanded(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        return idleUsd() >= toEvmIdleBase + toEvmInFlightUsd && s.spotUsdcUsd + toEvmInFlightUsd <= toEvmSpotBase;
    }

    /// Core dropped the send (a CoreWriter action that fails doesn't revert here): the
    /// fixed freeze is over and nothing left spot. Nothing is in flight, so the token
    /// carries on instead of waiting an hour for the guardian.
    function _toEvmDropped(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        // Wait out a slow bridge's debit (sim tail ~2 minutes) before calling it
        // dropped, and never call it dropped when idle cash rose by the full amount:
        // that is indistinguishable from a gift masking an undebited send.
        return block.timestamp >= bridgeSentAt + DROPPED_BRIDGE_AFTER && block.timestamp >= frozenUntilTime
            && s.l1Block >= frozenUntilL1Block && s.spotUsdcUsd >= toEvmSpotBase
            && idleUsd() < toEvmIdleBase + toEvmInFlightUsd;
    }

    /// USDC between the two chains, counted in NAV. To Core: what spot hasn't received
    /// yet. To HyperEVM: what has left spot and not reached idle cash yet (before Core
    /// runs the action, the money is still in spot and counted there). A gift to either
    /// balance can only make this read low, never high.
    function _inFlightUsd(IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256 usd) {
        uint256 a = toCoreInFlightUsd;
        if (a != 0) {
            uint256 got = s.spotUsdcUsd > toCoreSpotBase ? s.spotUsdcUsd - toCoreSpotBase : 0;
            usd += got >= a ? 0 : a - got;
        }
        uint256 b = toEvmInFlightUsd;
        if (b != 0) {
            uint256 left = toEvmSpotBase > s.spotUsdcUsd ? toEvmSpotBase - s.spotUsdcUsd : 0;
            if (left > b) left = b;
            uint256 idle = idleUsd();
            uint256 arrived = idle > toEvmIdleBase ? idle - toEvmIdleBase : 0;
            usd += left > arrived ? left - arrived : 0;
        }
    }

    function _settleBridges(IHyperCoreAccountReader.AccountState memory s)
        internal
        returns (IHyperCoreAccountReader.AccountState memory)
    {
        uint256 a = toCoreInFlightUsd;
        if (a != 0 && _toCoreLanded(s)) {
            toCoreInFlightUsd = 0;
            emit BridgeLanded(true, a);
        }
        uint256 b = toEvmInFlightUsd;
        if (b != 0 && (_toEvmLanded(s) || _toEvmDropped(s))) {
            toEvmInFlightUsd = 0;
            emit BridgeLanded(false, b);
        }
        return s;
    }

    function _noBridgeInFlight(IHyperCoreAccountReader.AccountState memory) internal view {
        if (toCoreInFlightUsd != 0 || toEvmInFlightUsd != 0) revert BridgeInFlight();
    }

    /// A bridge needs the last move done (frozen window over) and no bridge in flight,
    /// so the balances it is checked against start still.
    function _beforeBridge() internal returns (IHyperCoreAccountReader.AccountState memory s) {
        s = state();
        _fresh(s);
        _settleBridges(s);
        _noBridgeInFlight(s);
        if (_frozen(s)) revert Frozen();
    }

    /// A bridge that still hasn't landed an hour on (Core dropped the action, or the
    /// transfer failed): the guardian writes it off so the token can trade again. NAV
    /// stops counting it; if it lands later, NAV goes up by that much.
    function writeOffBridge() external onlyGuardian nonReentrant {
        if (bridgeSentAt == 0 || block.timestamp < bridgeSentAt + STUCK_TRANSFER_AFTER) revert NotDue();
        IHyperCoreAccountReader.AccountState memory s = state();
        _settleBridges(s);
        uint256 counted = _inFlightUsd(s);
        if (toCoreInFlightUsd != 0) {
            emit BridgeWrittenOff(true, toCoreInFlightUsd, counted);
            toCoreInFlightUsd = 0;
        }
        if (toEvmInFlightUsd != 0) {
            emit BridgeWrittenOff(false, toEvmInFlightUsd, counted);
            toEvmInFlightUsd = 0;
        }
    }


    // ----------------------------------------------------------------- accounting
    /// The reader's answer, or false if it reverted.
    function _tryState() internal view returns (bool ok, IHyperCoreAccountReader.AccountState memory s) {
        try reader.accountState(address(this), perpAsset, perpDexIndex) returns (
            IHyperCoreAccountReader.AccountState memory st
        ) {
            return (true, st);
        } catch {}
    }

    function state() public view returns (IHyperCoreAccountReader.AccountState memory) {
        return reader.accountState(address(this), perpAsset, perpDexIndex);
    }

    function _fresh(IHyperCoreAccountReader.AccountState memory s) internal view {
        if (!_freshOk(s)) revert Stale();
    }

    function _freshOk(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        return s.coreTime != 0 && s.coreTime + STALE_LIMIT >= block.timestamp && s.markPx != 0;
    }

    /// Fee in bps, rounded up so a charge never rounds to nothing.
    function _fee(uint256 amount, uint256 bps) internal pure returns (uint256) {
        return (amount * bps + 9999) / 10000;
    }

    /// a * 1e30 / b, the NAV-per-share scale conversion used throughout.
    function _scale30(uint256 a, uint256 b) internal pure returns (uint256) {
        return Math.mulDiv(a, 1e30, b);
    }

    function _abs(int256 x) internal pure returns (uint256) {
        return x < 0 ? uint256(-x) : uint256(x);
    }

    /// Gross USD value of shares at a NAV per share.
    function _gross(uint256 shares, uint256 navShare) internal pure returns (uint256) {
        return Math.mulDiv(shares, navShare, 1e30);
    }

    /// Pay, or set the money aside for `to` if USDC won't deliver it (a blocked receiver),
    /// so a queue never stops behind one payout.
    function _pay(address to, uint256 usd) internal {
        if (usd > 0 && !usdc.trySafeTransfer(to, usd)) {
            owed[to] += usd;
            owedTotal += usd;
            emit SetAside(to, usd);
        }
    }

    /// Collect USDC set aside for you when a payout couldn't reach you.
    function claimOwed(address to) external nonReentrant returns (uint256 usd) {
        usd = owed[msg.sender];
        if (usd == 0) revert Zero();
        owed[msg.sender] = 0;
        owedTotal -= usd;
        usdc.safeTransfer(to, usd);
        emit OwedClaimed(msg.sender, to, usd);
    }

    /// Fresh state, not frozen: the guard most trading entry points share.
    function _liveState() internal returns (IHyperCoreAccountReader.AccountState memory s) {
        s = state();
        _fresh(s);
        if (_frozenNow(s)) revert Frozen();
    }

    /// As _liveState, for trades at NAV: also needs the perp mark near the spot price,
    /// so a pushed mark can't price a mint or a sale (no spot pair configured: skipped).
    function _livePrice() internal returns (IHyperCoreAccountReader.AccountState memory s) {
        s = _liveState();
        if (!_markOk(s)) revert MarkOffSpot(s.markPx, s.spotPx);
    }

    function _markOk(IHyperCoreAccountReader.AccountState memory s) internal pure returns (bool) {
        uint256 sp = s.spotPx;
        if (sp == 0) return true;
        uint256 d = s.markPx > sp ? s.markPx - sp : sp - s.markPx;
        return d * 10000 <= sp * MAX_MARK_DEV_BPS;
    }

    /// Pull USDC in and measure what actually arrived (fee-on-transfer safe).
    function _pull(address from, uint256 usd) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(from, address(this), usd);
        got = usdc.balanceOf(address(this)) - before;
    }

    /// USDC on HyperEVM that belongs to holders: the balance minus seed money still
    /// waiting for the seed to execute.
    function idleUsd() public view returns (uint256) {
        uint256 bal = usdc.balanceOf(address(this));
        uint256 held = seedCommitUsd + queuedMintUsd + owedTotal;
        return bal > held ? bal - held : 0;
    }

    function _totalAssets(IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256) {
        // Floored at zero like Bounce's HyperliquidHandler: a perp account cannot owe more
        // than it holds on Hyperliquid (it is liquidated first).
        uint256 perp = s.perpAccountValueUsd > 0 ? uint256(s.perpAccountValueUsd) : 0;
        return idleUsd() + _inFlightUsd(s) + s.spotUsdcUsd + perp;
    }

    function totalAssetsUsd() public view returns (uint256) {
        return _totalAssets(state());
    }


    function _navPerShare(IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256) {
        uint256 supply = totalSupply();
        uint256 nav = _totalAssets(s);
        if (supply == 0) {
            if (nav == 0) return 1e18;
            // Value with no shares must never be gifted to the next buyer.
            revert ResidualNav();
        }
        if (nav == 0) revert BadNav();
        return _scale30(nav, supply);
    }

    /// USD per share, 1e18 = $1. Shares have 18 decimals, USDC 6.
    function navPerShare() public view returns (uint256) {
        return _navPerShare(state());
    }

    /// NAV per share for other contracts to price the token by (a basket, a lender), with
    /// whether it can be trusted right now: seeded, a fresh Core read, the mark near spot,
    /// and no money move or bridge in flight (NAV is only indicative then, as Bounce marks with isFrozen).
    /// Never reverts.
    function navPerShareChecked() external view returns (uint256 usdWad, bool ok) {
        if (!seeded || totalSupply() == 0) return (0, false);
        (bool read, IHyperCoreAccountReader.AccountState memory s) = _tryState();
        if (!read) return (0, false);
        uint256 nav = _totalAssets(s);
        if (nav == 0) return (0, false);
        usdWad = _scale30(nav, totalSupply());
        ok = _freshOk(s) && !_frozen(s) && _markOk(s);
    }

    function _leverageBps(IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256) {
        uint256 nav = _totalAssets(s);
        if (nav == 0) return 0;
        int256 n = s.signedNotionalUsd;
        uint256 absN = _abs(n);
        return Math.mulDiv(absN, 10000, nav);
    }

    function _queuedGrossEstimate(uint256 navShare) internal view returns (uint256) {
        return Math.mulDiv(queuedShares, navShare, 1e30, Math.Rounding.Ceil);
    }

    /// Cash an instant sale may use: idle USDC above what the queue is owed. The queue
    /// is always paid first.
    function _availableForInstant(uint256 navShare) internal view returns (uint256) {
        uint256 idle = idleUsd();
        uint256 queueOwed = _queuedGrossEstimate(navShare);
        return idle > queueOwed ? idle - queueOwed : 0;
    }

    function _resetPending() internal view returns (bool) {
        uint256 day = block.timestamp / 1 days;
        return block.timestamp % 1 days >= RESET_HOUR_SECS && lastResetDay != day;
    }

    // -------------------------------------------------------------------- seeding
    function commitSeed(uint256 usd) external nonReentrant returns (uint256 total) {
        return _commitSeed(msg.sender, usd);
    }

    /// Commit for someone else. Shares go to the receiver when the seed executes.
    /// Baskets hold only already-live i tokens, so this is for seeding on another's behalf.
    function commitSeedFor(address receiver, uint256 usd) external nonReentrant returns (uint256 total) {
        if (receiver == address(0)) revert ZeroAddress();
        return _commitSeed(receiver, usd);
    }

    function _commitSeed(address receiver, uint256 usd) internal returns (uint256 total) {
        if (seeded || woundDown) revert AlreadySeeded();
        if (seedDeadline != 0 && block.timestamp > seedDeadline) revert SeedClosed();
        if (usd < MIN_SEED_COMMIT_USD) revert CommitTooSmall(usd);
        bool isNew = seedCommitOf[receiver] == 0;
        if (isNew && seedCommitters.length >= MAX_SEED_COMMITTERS) revert TooManyCommitters();
        uint256 got = _pull(msg.sender, usd);
        if (got < MIN_SEED_COMMIT_USD) revert CommitTooSmall(got);
        // The window starts at the first commitment, not at deployment.
        if (seedDeadline == 0) seedDeadline = block.timestamp + SEED_WINDOW;
        if (isNew) seedCommitters.push(receiver);
        seedCommitOf[receiver] += got;
        seedCommitUsd += got;
        total = seedCommitUsd;
        emit SeedCommitted(msg.sender, receiver, got, total);
    }

    /// Once $200 is committed, anyone can execute the seed. Shares are issued at $1.00
    /// after the 1% seed fee, pro rata, in this call. No order is placed here: the money
    /// is idle cash, and the agents bridge it and open the short, as they do for any mint.
    function executeSeed() external nonReentrant returns (uint256 sharesIssued) {
        if (seeded || woundDown) revert AlreadySeeded();
        uint256 total = seedCommitUsd;
        // Deadline means deadline, same as BasketSeeder: after it, refunds only.
        if (seedDeadline != 0 && block.timestamp > seedDeadline) revert SeedClosed();
        if (total < SEED_TARGET_USD) revert NotDue();
        if (totalSupply() != 0) revert ResidualNav();
        uint256 fee = _fee(total, SEED_FEE_BPS);
        uint256 net = total - fee;
        seedCommitUsd = 0;
        seeded = true;
        uint256 n = seedCommitters.length;
        for (uint256 i = 0; i < n; ++i) {
            address who = seedCommitters[i];
            uint256 commit = seedCommitOf[who];
            if (commit == 0) continue;
            seedCommitOf[who] = 0;
            uint256 shares = Math.mulDiv(net, commit, total) * 1e12;
            sharesIssued += shares;
            if (shares > 0) _mint(who, shares);
        }
        usdc.safeTransfer(treasury, fee);
        // The heartbeat starts now; tracking starts at the first at-1x checkpoint.
        lastCheckpointAt = block.timestamp;
        emit Seeded(total, fee, sharesIssued);
    }

    /// Guardian may reopen the window once after an expiry that left nothing committed.
    function reopenSeedWindow() external onlyGuardian {
        if (seeded || woundDown) revert AlreadySeeded();
        if (seedWindowReopened || seedCommitUsd != 0) revert SeedClosed();
        if (seedDeadline == 0 || block.timestamp <= seedDeadline) revert SeedClosed();
        seedWindowReopened = true;
        seedDeadline = block.timestamp + SEED_WINDOW;
        emit SeedWindowReopened(seedDeadline);
    }

    /// Full refund if the target is not met by the deadline.
    function refundSeed() external nonReentrant returns (uint256 usd) {
        if (seeded) revert AlreadySeeded();
        if (seedDeadline == 0 || block.timestamp <= seedDeadline) revert SeedClosed();
        usd = seedCommitOf[msg.sender];
        if (usd == 0) revert Zero();
        seedCommitOf[msg.sender] = 0;
        seedCommitUsd -= usd;
        usdc.safeTransfer(msg.sender, usd);
        emit SeedRefunded(msg.sender, usd);
    }

    function seedCommitterCount() external view returns (uint256) {
        return seedCommitters.length;
    }

    // ----------------------------------------------------------------------- mint
    /// Mint at NAV (LiquidV/Bounce). 0.05% stays in the token to pay for the hedge trade.
    /// The USDC lands as idle cash; the agents bridge it and grow the short.
    function mint(uint256 usd, uint256 minShares, address receiver) external nonReentrant returns (uint256 shares) {
        if (receiver == address(0)) revert ZeroAddress();
        if (!seeded) revert NotSeeded();
        if (woundDown || mintsPaused || breakerTripped) revert Paused();
        if (block.timestamp > lastCheckpointAt + HEARTBEAT) revert HeartbeatMissed();
        IHyperCoreAccountReader.AccountState memory s = _livePrice();
        (shares,) = _mintFor(msg.sender, false, receiver, usd, minShares, s, true);
    }

    /// One mint at the NAV of `s`. `held`: the USDC is already here (a queued buy), and
    /// joins idle cash only now. Strict reverts with the reason; otherwise returns
    /// why = 1 (too few shares, too small) or 2 (unhedged cash cap) and changes nothing.
    function _mintFor(
        address payer,
        bool held,
        address receiver,
        uint256 usd,
        uint256 minShares,
        IHyperCoreAccountReader.AccountState memory s,
        bool strict
    ) internal returns (uint256 shares, uint8 why) {
        if (s.signedNotionalUsd > 0) revert WrongSign();
        if (usd < MIN_MINT_USD) revert MintTooSmall(usd);
        uint256 navBefore = _navPerShare(s); // before this cash counts in NAV
        uint256 got = usd;
        if (held) {
            queuedMintUsd -= usd;
        } else {
            got = _pull(payer, usd);
            if (got < MIN_MINT_USD) revert MintTooSmall(got);
        }
        uint256 tradeCost = _fee(got, TRADE_COST_BPS);
        shares = _scale30(got - tradeCost, navBefore);
        if (shares == 0 || shares < minShares) {
            if (strict) {
                if (shares == 0) revert Zero();
                revert TooLittleShares(shares, minShares);
            }
            queuedMintUsd += usd;
            return (0, 1);
        }
        // Cap on NAV the short does not cover, this cash included: a mint far larger
        // than the hedge would leave holders under-hedged until the agents trade. No
        // fixed floor, so a $200 token can't take $2,300 unhedged.
        uint256 nav = _totalAssets(s);
        uint256 absN = _abs(s.signedNotionalUsd);
        uint256 unhedged = nav > absN ? nav - absN : 0;
        uint256 cap = nav * MAX_UNHEDGED_BPS / 10000;
        if (unhedged > cap) {
            if (strict) revert HedgeBacklog(unhedged, cap);
            queuedMintUsd += usd;
            return (0, 2);
        }
        _mint(receiver, shares);
        keptFeesPerShare += _scale30(tradeCost, totalSupply());
        emit Minted(payer, receiver, got, shares, tradeCost);
    }

    /// Buy now if the price can be trusted; if money is moving between the chains, wait
    /// in the buy queue instead of failing, and be filled at NAV once it lands (anyone,
    /// and the agents every round, can call processMints). minShares still protects the
    /// buyer: a queued buy that would get fewer shares is refunded. Routers that need
    /// shares in the same transaction keep using mint().
    function mintOrQueue(uint256 usd, uint256 minShares, address receiver)
        external
        nonReentrant
        returns (uint256 shares, uint256 queueId)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (!seeded) revert NotSeeded();
        if (woundDown || mintsPaused || breakerTripped) revert Paused();
        if (block.timestamp > lastCheckpointAt + HEARTBEAT) revert HeartbeatMissed();
        IHyperCoreAccountReader.AccountState memory s = state();
        _fresh(s);
        if (!_frozenNow(s) && _markOk(s) && mintQueueHead == mintQueue.length) {
            (shares,) = _mintFor(msg.sender, false, receiver, usd, minShares, s, true);
            return (shares, type(uint256).max);
        }
        // Behind a transfer, a mark off spot, or earlier queued buys (first come, first filled).
        if (usd < MIN_QUEUE_GROSS_USD) revert QueueTooSmall(usd);
        uint256 got = _pull(msg.sender, usd);
        if (got < MIN_QUEUE_GROSS_USD) revert QueueTooSmall(got);
        queuedMintUsd += got;
        queueId = mintQueue.length;
        mintQueue.push(MintRequest(msg.sender, receiver, uint128(got), uint64(block.timestamp), false, minShares));
        emit MintQueued(queueId, msg.sender, receiver, got);
    }

    /// Fill queued buys at the current NAV, oldest first. Anyone can call it once nothing
    /// is moving between the chains. A buy that can no longer be filled as asked (mints
    /// paused, breaker, missed heartbeat, fewer shares than its minimum) is refunded; one
    /// that would push unhedged cash past the cap waits for the agents to hedge.
    function processMints(uint256 n) external nonReentrant returns (uint256 filled) {
        IHyperCoreAccountReader.AccountState memory s = _livePrice();
        uint256 h = mintQueueHead;
        uint256 end = mintQueue.length;
        if (end > h + MAX_QUEUE_SCAN) end = h + MAX_QUEUE_SCAN;
        for (; h < end && filled < n; ++h) {
            MintRequest storage r = mintQueue[h];
            if (r.done) continue;
            uint256 usd = r.usd;
            bool refund = woundDown || mintsPaused || breakerTripped || block.timestamp > lastCheckpointAt + HEARTBEAT;
            if (!refund) {
                if (s.signedNotionalUsd > 0) break; // wrong-sign position: wait for the agents
                (, uint8 why) = _mintFor(r.payer, true, r.receiver, usd, r.minShares, s, false);
                if (why == 2) break; // unhedged cash cap: keep the order, wait for the hedge
                if (why == 0) {
                    r.done = true;
                    ++filled;
                    continue;
                }
            }
            r.done = true;
            queuedMintUsd -= usd;
            _pay(r.payer, usd);
            emit MintRefunded(h, r.payer, usd);
        }
        while (h < mintQueue.length && mintQueue[h].done) ++h;
        mintQueueHead = h;
    }

    /// Take back a queued buy that hasn't been filled after an hour.
    function cancelMint(uint256 id) external nonReentrant {
        MintRequest storage r = mintQueue[id];
        if (r.payer != msg.sender) revert NotOwner();
        if (r.done) revert AlreadyDone();
        if (block.timestamp < r.requestedAt + MINT_CANCEL_AFTER) revert NotDue();
        r.done = true;
        queuedMintUsd -= r.usd;
        usdc.safeTransfer(msg.sender, r.usd);
        emit MintRefunded(id, msg.sender, r.usd);
    }

    function mintQueueLength() external view returns (uint256) {
        return mintQueue.length;
    }

    // --------------------------------------------------------------------- redeem
    function quoteRedeem(uint256 shares)
        public
        view
        returns (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 payout)
    {
        return _quote(msg.sender, shares, state());
    }

    function _quote(address owner, uint256 shares, IHyperCoreAccountReader.AccountState memory s)
        internal
        view
        returns (uint256 gross, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 payout)
    {
        uint256 navShare = _navPerShare(s);
        gross = _gross(shares, navShare);
        exitFee = _fee(gross, EXIT_FEE_BPS);
        tradeCost = _fee(gross, TRADE_COST_BPS);
        // Fresh shares sold at once pay 0.25% more, kept for the holders who stay: a trade that
        // quick mostly profits from a move the agents haven't hedged yet, at their cost.
        uint256 q = quickSharesOf(owner);
        if (q > 0) tradeCost += _fee(_gross(q < shares ? q : shares, navShare), QUICK_BPS);
        // Free while the sale leaves at least half the 10% cash target; from there it
        // rises to 1% as the sale empties the cash (LiquidV: a fee only when the vault is
        // short of free cash). Before 20 Dec it started at the target itself, so 8 in 10
        // sales paid some fee.
        uint256 half = _totalAssets(s) * CASH_TARGET_BPS / 20000;
        uint256 avail = _availableForInstant(navShare);
        uint256 cashAfter = avail > gross ? avail - gross : 0;
        if (half > 0 && cashAfter < half) {
            uint256 feeBps = LOW_CASH_MAX_BPS * (half - cashAfter) / half;
            lowCashFee = _fee(gross, feeBps);
        }
        uint256 fees = exitFee + lowCashFee + tradeCost;
        payout = gross > fees ? gross - fees : 0;
    }

    /// Instant sale at NAV from cash above what the queue is owed. Reverts if cash
    /// cannot cover it: use redeemUpTo or requestRedeem instead.
    function redeem(uint256 shares, uint256 minPayout, address receiver)
        external
        nonReentrant
        returns (uint256 payout)
    {
        if (receiver == address(0)) revert ZeroAddress();
        IHyperCoreAccountReader.AccountState memory s = _livePrice();
        return _redeemInstant(msg.sender, shares, minPayout, receiver, s);
    }

    function _redeemInstant(
        address owner,
        uint256 shares,
        uint256 minPayout,
        address receiver,
        IHyperCoreAccountReader.AccountState memory s
    ) internal returns (uint256 payout) {
        if (shares == 0) revert Zero();
        (, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost, uint256 pay) = _quote(owner, shares, s);
        payout = pay;
        if (payout < minPayout) revert TooLittlePayout(payout, minPayout);
        // The whole low-cash fee stays in the token for the holders who remain (owner's choice,
        // 20 Dec 2026, as LiquidV keeps it in the vault); only the exit fee goes to the treasury.
        if (payout + exitFee > _availableForInstant(_navPerShare(s))) revert InsufficientCash();
        _burn(owner, shares);
        uint256 left = totalSupply();
        if (left > 0) keptFeesPerShare += _scale30(lowCashFee + tradeCost, left);
        _pay(treasury, exitFee);
        _pay(receiver, payout);
        emit Redeemed(owner, receiver, shares, payout, exitFee, lowCashFee, tradeCost);
    }

    /// Redeem what cash covers now and queue the rest for the caller.
    function redeemUpTo(uint256 shares, uint256 minPayout, address receiver)
        external
        nonReentrant
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued)
    {
        return _redeemUpTo(shares, minPayout, receiver, receiver);
    }

    /// Payout to one address (the zap router, so the basket fee is taken once) and the
    /// queued claim to another (the seller), who owns it and can cancel it.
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
        if (!seeded) revert NotSeeded();
        (bool ok, IHyperCoreAccountReader.AccountState memory s) = _tryState();
        ok = ok && _freshOk(s) && !_frozenNow(s) && _markOk(s) && _totalAssets(s) != 0;
        // No trustworthy price right now (stale, frozen, mark off spot, reader down): queue the whole
        // amount so a basket sale still exits, and price it when it is paid.
        if (!ok) {
            if (minPayout > 0) revert TooLittlePayout(0, minPayout);
            _queueRedeem(msg.sender, queueReceiver, queueReceiver, shares, false);
            return (0, 0, shares);
        }
        uint256 navShare = _navPerShare(s);
        // Pay at once from cash above half the target (no low-cash fee), queue the rest at
        // the 0.15% queue charges: a big sale waits a round for part of its money instead of
        // paying up to 1% (LiquidV: large exits settle at what the positions close for).
        uint256 avail = _availableForInstant(navShare);
        uint256 half = _totalAssets(s) * CASH_TARGET_BPS / 20000;
        uint256 maxShares = _scale30(avail > half ? avail - half : 0, navShare);
        // When cash is the limit, a 2% haircut keeps the outflow check exact against
        // the low-cash fee and rounding.
        sharesRedeemed = shares <= maxShares ? shares : maxShares * 9800 / 10000;
        if (sharesRedeemed > 0) payout = _redeemInstant(msg.sender, sharesRedeemed, 0, receiver, s);
        uint256 remainder = shares - sharesRedeemed;
        if (remainder > 0) {
            // Queue any remainder of a share or more, so the last holders can leave in
            // one go (the $10 minimum is for requestRedeem alone). Under a share, hand
            // it to the seller rather than strand it with the caller (the router).
            if (remainder >= 1e18) {
                sharesQueued = remainder;
                _queueRedeem(msg.sender, queueReceiver, queueReceiver, remainder, false);
            } else {
                _transfer(msg.sender, queueReceiver, remainder);
            }
        }
        if (payout < minPayout) revert TooLittlePayout(payout, minPayout);
    }

    /// Join the queue (LiquidV requestRedeem). Paid at NAV when processed, FIFO.
    function requestRedeem(uint256 shares, address receiver) external nonReentrant returns (uint256 id) {
        if (receiver == address(0)) revert ZeroAddress();
        if (!seeded) revert NotSeeded();
        return _queueRedeem(msg.sender, msg.sender, receiver, shares, true);
    }

    /// `from` gives the shares; `claimOwner` can cancel and gets them back; `receiver`
    /// gets the payout. For a zap sale the claim belongs to the seller, not the router.
    function _queueRedeem(address from, address claimOwner, address receiver, uint256 shares, bool checkSize)
        internal
        returns (uint256 id)
    {
        if (shares == 0) revert Zero();
        // Minimum size so dust cannot clog the queue. A stale reader never blocks the
        // way out: the share floor ($1 at launch) still applies.
        if (shares < 1e18) revert QueueTooSmall(shares);
        if (checkSize) {
            try this.navPerShare() returns (uint256 navShare) {
                uint256 gross = _gross(shares, navShare);
                if (gross < MIN_QUEUE_GROSS_USD) revert QueueTooSmall(gross);
            } catch {}
        }
        // Queued sales are paid as soon as cash allows, so fresh shares could skip the quick-resale
        // charge this way: they wait 15 minutes or sell at once, with the charge.
        uint256 fresh = quickSharesOf(from);
        if (fresh > 0) revert FreshShares(fresh);
        _transfer(from, address(this), shares);
        queuedShares += shares;
        id = redeemQueue.length;
        redeemQueue.push(RedeemRequest(claimOwner, receiver, shares, uint64(block.timestamp), false, false));
        emit RedeemQueued(id, claimOwner, receiver, shares);
    }

    /// Take queued shares back to the claim's owner.
    function cancelRedeem(uint256 id) external nonReentrant {
        RedeemRequest storage r = redeemQueue[id];
        if (r.done || r.cancelled) revert AlreadyDone();
        if (msg.sender != r.owner) revert NotOwner();
        r.cancelled = true;
        queuedShares -= r.shares;
        _transfer(address(this), r.owner, r.shares);
        emit RedeemCancelled(id, r.owner, r.shares);
        _advanceQueueHead();
    }

    /// Pay up to n entries from the head of the queue at the current NAV, from idle
    /// cash. Anyone can call it (LiquidV processRedemptions). Stops at the first entry
    /// cash cannot cover, so the order is strictly first in, first out. Fees: 0.1% exit
    /// to the treasury and 0.05% closing kept in the token.
    function processRedemptions(uint256 n) external nonReentrant returns (uint256 paid) {
        IHyperCoreAccountReader.AccountState memory s = _livePrice();
        uint256 navShare = _navPerShare(s);
        uint256 end = queueHead + MAX_QUEUE_SCAN;
        if (end > redeemQueue.length) end = redeemQueue.length;
        uint256 closingTotal;
        for (uint256 i = queueHead; i < end && paid < n; ++i) {
            RedeemRequest storage r = redeemQueue[i];
            if (r.done || r.cancelled) continue;
            uint256 gross = _gross(r.shares, navShare);
            uint256 exitFee = _fee(gross, EXIT_FEE_BPS);
            uint256 closing = _fee(gross, CLOSING_FEE_BPS);
            uint256 payout = gross > exitFee + closing ? gross - exitFee - closing : 0;
            if (payout + exitFee > idleUsd()) break;
            r.done = true;
            queuedShares -= r.shares;
            _burn(address(this), r.shares);
            closingTotal += closing;
            _pay(treasury, exitFee);
            _pay(r.receiver, payout);
            emit RedeemPaid(i, r.receiver, r.shares, payout, exitFee);
            ++paid;
        }
        // Batch pricing: every entry was priced at the same NAV, so the kept closing
        // fees belong to the shares left after the whole batch. Crediting per entry
        // against the shrinking supply undercounts and fakes a tracking gap.
        uint256 left = totalSupply();
        if (left > 0 && closingTotal > 0) keptFeesPerShare += _scale30(closingTotal, left);
        _advanceQueueHead();
    }

    function _advanceQueueHead() internal {
        uint256 h = queueHead;
        uint256 end = h + MAX_QUEUE_SCAN;
        uint256 len = redeemQueue.length;
        if (end > len) end = len;
        while (h < end && (redeemQueue[h].done || redeemQueue[h].cancelled)) ++h;
        queueHead = h;
    }

    function queueLength() external view returns (uint256) {
        return redeemQueue.length;
    }

    function redeemRequest(uint256 id) external view returns (RedeemRequest memory) {
        return redeemQueue[id];
    }

    // ------------------------------------------------------------ tracking, reset
    /// Agents call this after hedging, at ~1x (short within max(1% of NAV, $12) of NAV). It restarts the tracking stretch, proves
    /// the agents are alive (the mint heartbeat) and, after 21:00 UTC, marks the daily
    /// reset done. A tracking gap past 0.5% since the last checkpoint trips the breaker
    /// instead of being wiped by the new checkpoint.
    function checkpoint() external onlyOperator nonReentrant {
        if (!seeded) revert NotSeeded();
        IHyperCoreAccountReader.AccountState memory s = _liveState();
        if (s.signedNotionalUsd > 0) revert WrongSign();
        if (!_nearOneX(s)) revert NotDue();
        if (_checkGap(s)) return; // tripped: keep the old checkpoint as evidence
        bool reset = _resetPending();
        if (reset) lastResetDay = block.timestamp / 1 days;
        _takeCheckpoint(s);
        emit Checkpoint(checkpointNavPerShare, s.markPx, s.spotPx, reset);
    }

    /// Short within max(1% of NAV, $12) of NAV. A pure 1% rule cannot be met by a small
    /// token: at $200 of NAV, 1% is $2 and Hyperliquid's smallest order is $10, so the
    /// agents could never land inside it, the daily reset would never be marked and mints
    /// would pause after 26 hours. Above $1,200 of NAV the 1% rule is the binding one.
    function _nearOneX(IHyperCoreAccountReader.AccountState memory s) internal view returns (bool) {
        uint256 nav = _totalAssets(s);
        if (nav == 0) return false;
        uint256 absN = _abs(s.signedNotionalUsd);
        uint256 diff = absN > nav ? absN - nav : nav - absN;
        return diff <= Math.max(nav * CHECKPOINT_GAP_BPS / 10000, CHECKPOINT_MIN_GAP_USD);
    }

    function _takeCheckpoint(IHyperCoreAccountReader.AccountState memory s) internal {
        keptFeesPerShare = 0;
        checkpointNavPerShare = _trackingNavPerShare(s);
        checkpointMarkPx = s.markPx;
        checkpointSpotPx = s.spotPx;
        lastCheckpointAt = block.timestamp;
    }

    /// NAV per share with the fees kept since the checkpoint taken out, for tracking only.
    function _trackingNavPerShare(IHyperCoreAccountReader.AccountState memory s) internal view returns (uint256) {
        uint256 supply = totalSupply();
        if (supply == 0) return 1e18;
        uint256 ps = _scale30(_totalAssets(s), supply);
        return ps > keptFeesPerShare ? ps - keptFeesPerShare : 0;
    }

    function _returnBps(uint256 nowPx, uint256 thenPx) internal pure returns (int256) {
        if (thenPx == 0) return 0;
        return (int256(nowPx) - int256(thenPx)) * 10000 / int256(thenPx);
    }

    function _gap(IHyperCoreAccountReader.AccountState memory s, uint256 refPx, uint256 nowPx)
        internal
        view
        returns (int256)
    {
        if (refPx == 0 || checkpointNavPerShare == 0) return 0;
        return _returnBps(_trackingNavPerShare(s), checkpointNavPerShare) + _returnBps(nowPx, refPx);
    }

    /// Token return plus perp mark return since the checkpoint; ~0 when -1x holds.
    function trackingGapBps() public view returns (int256) {
        IHyperCoreAccountReader.AccountState memory s = state();
        return _gap(s, checkpointMarkPx, s.markPx);
    }

    function _isUsTradingDay() internal view returns (bool) {
        uint256 dow = (block.timestamp / 1 days + 4) % 7; // 0 = Sunday
        return dow >= 1 && dow <= 5;
    }

    function _checkGap(IHyperCoreAccountReader.AccountState memory s) internal returns (bool tripped) {
        int256 gap = _gap(s, checkpointMarkPx, s.markPx);
        uint256 absGap = _abs(gap);
        if (_isUsTradingDay() && checkpointSpotPx > 0 && s.spotPx > 0) {
            int256 spotGap = _gap(s, checkpointSpotPx, s.spotPx);
            uint256 absSpot = _abs(spotGap);
            if (absSpot > SPOT_WARN_BPS) emit TrackingWarning(spotGap, true);
        }
        if (absGap > TRACK_BREAKER_BPS) {
            emit TrackingWarning(gap, false);
            _trip("tracking");
            return true;
        }
        if (absGap > TRACK_WARN_BPS) emit TrackingWarning(gap, false);
    }

    /// Anyone can check tracking. Skipped while frozen, because a money move in flight
    /// shows up as a false gap for a few blocks.
    function checkTracking() external returns (int256 gap) {
        (bool read, IHyperCoreAccountReader.AccountState memory s) = _tryState();
        if (!read) {
            _trip("reader revert");
            return 0;
        }
        if (!_freshOk(s)) {
            _trip("stale");
            return 0;
        }
        if (_frozenNow(s)) revert Frozen();
        gap = _gap(s, checkpointMarkPx, s.markPx);
        _checkGap(s);
    }

    // -------------------------------------------------------------------- breaker
    function _trip(string memory reason) internal {
        if (!breakerTripped) {
            breakerTripped = true;
            emit BreakerTripped(reason);
        }
    }

    /// Anyone can trip the breaker; it never reverts on the failures it exists for.
    /// Tripping pauses mints only. Sales and the queue stay open, and the agents cut
    /// the short back toward 1x (LiquidV's breaker works the same way).
    function tripBreaker() external {
        if (!seeded) revert NotSeeded();
        (bool read, IHyperCoreAccountReader.AccountState memory s) = _tryState();
        if (!read) return _trip("reader revert");
        if (!_freshOk(s)) return _trip("stale");
        if (s.signedNotionalUsd > 0) return _trip("wrong sign");
        if (_frozenNow(s)) revert Frozen(); // NAV is mid-move; leverage would be wrong
        if (_totalAssets(s) == 0) {
            if (totalSupply() != 0) return _trip("bad nav");
            revert NotDue();
        }
        if (_leverageBps(s) > BREAKER_BPS) return _trip("leverage");
        revert NotDue();
    }

    /// Guardian clears the breaker once the reading is fresh, the short is on the right
    /// side and leverage is back in the band. Restarts tracking from here.
    function clearBreaker() external onlyGuardian {
        IHyperCoreAccountReader.AccountState memory s = _liveState();
        if (s.signedNotionalUsd > 0) revert WrongSign();
        uint256 lev = _leverageBps(s);
        if (lev < BAND_LOW_BPS || lev > BAND_HIGH_BPS) revert NotDue();
        breakerTripped = false;
        _takeCheckpoint(s);
        emit BreakerCleared();
    }

    // ------------------------------------------------------------------ wind down
    /// Once every share is gone and nothing is queued, sweep idle USDC to the treasury
    /// and stop mints for good. Callable again after the agents bridge the rest back.
    function windDown() external onlyGuardian nonReentrant returns (uint256 swept) {
        if (totalSupply() != 0 || queuedShares != 0 || seedCommitUsd != 0 || queuedMintUsd != 0) revert NotDue();
        _noBridgeInFlight(_settleBridges(state()));
        woundDown = true;
        mintsPaused = true;
        swept = idleUsd(); // what's set aside for blocked receivers stays theirs
        _pay(treasury, swept);
        emit WoundDown(swept);
    }
}
