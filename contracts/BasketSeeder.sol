// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BasketFactory} from "./BasketFactory.sol";

interface IRouterForSeeder {
    function feeTo() external view returns (address);
    function seedCreate(
        BasketFactory.NewBasket calldata p,
        uint256 usdIn,
        uint16[] calldata firstBps,
        uint256 minShares,
        address creator,
        uint256[] calldata preBought,
        uint256 fixedRequiredUsd18
    ) external returns (address basket);
}

interface IInverseSeedable {
    function seeded() external view returns (bool);
    function commitSeedFor(address receiver, uint256 usd) external returns (uint256);
    function executeSeed() external returns (uint256);
}

/// @title BasketSeeder: several people seed a new basket together (SPEC section 5).
/// @notice How it works, and why:
/// - OPEN. Whoever opens a seed is the basket's creator. The basket is checked against every
///   creation rule first (factory.previewCreate), so money never goes into a basket that could not
///   be created, and its seed target is fixed in dollars now. The creator's opening commitment must
///   be at least 10% of the target and stays locked until the seed fills or is refunded, so a
///   creator has real money in what they ask others to back (owner's rule, 19 Dec 2026).
/// - COMMIT. Anyone adds dollars, at least $1 each, up to 256 committers so the payout loop stays
///   inside a block. Others may take their money back before the seed fills; the creator may take
///   back only what is above the locked 10%.
/// - FILL. Once commitments reach the target, anyone can fill it, as LiquidV lets anyone process its
///   queue. Each not-yet-live inverse token in the basket is seeded first from its slice of the
///   money (the slice is at least $200 by the seed-target rule), which pays that i token's own 1%
///   seed fee. The rest pays the basket's 1% seed fee, half to the creator and half to the treasury,
///   and the router buys the other legs and creates the basket. Every committer gets shares in
///   proportion to what they put in: one price for all. A fill reverts if the seed comes out worth
///   less than 98% of the dollars spent at the factory's prices, so a filler cannot let the seed be
///   bought at a bad price.
/// - REFUND. If the seed has not filled 7 days after it opened, everyone takes back exactly what they
///   put in, the creator included.
/// Bootstrapping, compared: LiquidV puts in every seed itself and refunds a trader token that never
/// bonds; Bounce's factory buys the first slice of every token and burns those shares. Calathus's
/// basket vault already burns its first 0.001 share at creation (BasketVault.DEAD_SHARES) for the
/// same reason Bounce does, and the refund-if-it-never-fills rule follows LiquidV.
contract BasketSeeder is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant SEED_WINDOW = 7 days;
    uint256 public constant CREATOR_MIN_BPS = 1000; // creator opens with at least 10% of the target
    uint256 public constant SEED_FEE_BPS = 100; // 1% at fill, half creator, half treasury
    uint256 public constant MAX_COMMITTERS = 256;
    uint256 public constant MIN_VALUE_BPS = 9800; // the seed must come out worth >= 98% of the dollars spent
    uint256 public constant INITIAL_SHARE_USD18 = 10e18; // a new basket's share starts at $10

    IERC20 public immutable usd;
    uint256 internal immutable usdUnit; // 10 ** usd decimals
    BasketFactory public immutable factory;
    IRouterForSeeder public immutable router;

    enum Status {
        None,
        Open,
        Filled,
        Refunding
    }

    struct Round {
        address creator;
        Status status;
        uint64 deadline;
        uint256 targetUsd; //          in the dollar token's units, fixed at open
        uint256 requiredUsd18; //      the factory's required seed at open, USD 18 decimals
        uint256 totalUsd;
        uint256 creatorLockedUsd;
        address basket;
    }

    BasketFactory.NewBasket[] internal _params;
    Round[] public rounds;
    mapping(uint256 => address[]) internal _committers;
    mapping(uint256 => mapping(address => uint256)) public commitOf;
    mapping(uint256 => mapping(address => uint256)) internal _slot; // 1-based index in _committers

    event SeedOpened(uint256 indexed id, address indexed creator, uint256 targetUsd, uint256 deadline, string name);
    event Committed(uint256 indexed id, address indexed who, uint256 usd, uint256 totalUsd);
    event Withdrawn(uint256 indexed id, address indexed who, uint256 usd, uint256 totalUsd);
    event SeedFilled(uint256 indexed id, address indexed basket, uint256 totalUsd, uint256 seedFeeUsd, uint256 shares);
    event Refunded(uint256 indexed id, address indexed who, uint256 usd);

    error BadRound();
    error NotOpen();
    error Closed();
    error TooSmall(uint256 usd, uint256 min);
    error TooManyCommitters();
    error Locked(uint256 lockedUsd);
    error NotFull(uint256 totalUsd, uint256 targetUsd);
    error NotExpired();
    error NothingToRefund();

    constructor(IERC20 usd_, BasketFactory factory_, IRouterForSeeder router_) {
        usd = usd_;
        usdUnit = 10 ** IERC20Metadata(address(usd_)).decimals();
        factory = factory_;
        router = router_;
    }

    // ------------------------------------------------------------------ open
    /// Open a shared seed for a new basket and make the first commitment (at least 10% of the target).
    /// `p.seedAmounts` needs one entry per token; the values are ignored.
    function open(BasketFactory.NewBasket calldata p, uint256 firstCommitUsd)
        external
        nonReentrant
        returns (uint256 id)
    {
        uint256 required18 = factory.previewCreate(p);
        // USD 18 decimals -> dollar token units, rounded up so the target is never short.
        uint256 target = Math.mulDiv(required18, usdUnit, 1e18, Math.Rounding.Ceil);
        uint256 minFirst = Math.mulDiv(target, CREATOR_MIN_BPS, 10_000, Math.Rounding.Ceil);
        if (firstCommitUsd < minFirst) revert TooSmall(firstCommitUsd, minFirst);
        id = rounds.length;
        rounds.push(
            Round({
                creator: msg.sender,
                status: Status.Open,
                deadline: uint64(block.timestamp + SEED_WINDOW),
                targetUsd: target,
                requiredUsd18: required18,
                totalUsd: 0,
                creatorLockedUsd: 0,
                basket: address(0)
            })
        );
        _params.push(p);
        uint256 got = _commit(id, msg.sender, firstCommitUsd);
        rounds[id].creatorLockedUsd = got;
        emit SeedOpened(id, msg.sender, target, block.timestamp + SEED_WINDOW, p.name);
    }

    // ---------------------------------------------------------------- commit
    function commit(uint256 id, uint256 amount) external nonReentrant returns (uint256 total) {
        _commit(id, msg.sender, amount);
        total = rounds[id].totalUsd;
    }

    function _commit(uint256 id, address who, uint256 amount) internal returns (uint256 got) {
        Round storage r = _round(id);
        if (r.status != Status.Open) revert NotOpen();
        if (block.timestamp > r.deadline) revert Closed();
        if (amount < usdUnit) revert TooSmall(amount, usdUnit);
        if (_slot[id][who] == 0) {
            if (_committers[id].length >= MAX_COMMITTERS) revert TooManyCommitters();
            _committers[id].push(who);
            _slot[id][who] = _committers[id].length;
        }
        uint256 before = usd.balanceOf(address(this));
        usd.safeTransferFrom(who, address(this), amount);
        got = usd.balanceOf(address(this)) - before;
        if (got < usdUnit) revert TooSmall(got, usdUnit);
        commitOf[id][who] += got;
        r.totalUsd += got;
        emit Committed(id, who, got, r.totalUsd);
    }

    /// Take money back before the seed fills. The creator's locked 10% stays until fill or refund.
    function withdraw(uint256 id, uint256 amount) external nonReentrant {
        Round storage r = _round(id);
        if (r.status != Status.Open) revert NotOpen();
        if (block.timestamp > r.deadline) revert Closed(); // after the deadline, refund() pays everyone
        uint256 mine = commitOf[id][msg.sender];
        uint256 locked = msg.sender == r.creator ? r.creatorLockedUsd : 0;
        if (amount == 0 || amount + locked > mine) revert Locked(locked);
        uint256 left = mine - amount;
        if (left != 0 && left < usdUnit) revert TooSmall(left, usdUnit);
        commitOf[id][msg.sender] = left;
        r.totalUsd -= amount;
        if (left == 0) _removeCommitter(id, msg.sender);
        usd.safeTransfer(msg.sender, amount);
        emit Withdrawn(id, msg.sender, amount, r.totalUsd);
    }

    /// Free the slot, so dust committers who leave cannot use up the 256 places.
    function _removeCommitter(uint256 id, address who) internal {
        address[] storage list = _committers[id];
        uint256 idx = _slot[id][who] - 1;
        address last = list[list.length - 1];
        list[idx] = last;
        _slot[id][last] = idx + 1;
        list.pop();
        _slot[id][who] = 0;
    }

    // ------------------------------------------------------------------ fill
    /// Fill a seed that has reached its target. Anyone may call. `firstBps` is the router's split
    /// between each stock's two pools (10_000 = all through the first).
    function fill(uint256 id, uint16[] calldata firstBps) external nonReentrant returns (address basket) {
        Round storage r = _round(id);
        if (r.status != Status.Open) revert NotOpen();
        if (r.totalUsd < r.targetUsd) revert NotFull(r.totalUsd, r.targetUsd);
        BasketFactory.NewBasket memory p = _params[id];
        uint256 n = p.tokens.length;
        uint256 total = r.totalUsd;

        // 1. Seed each new inverse token from its slice; those shares go into the basket as that leg.
        uint256[] memory pre = new uint256[](n);
        uint256 sliceSum;
        for (uint256 i; i < n; ++i) {
            address t = p.tokens[i];
            if (!factory.isInverse(t) || factory.inverseLive(t)) continue;
            uint256 slice = total * p.weightsBps[i] / 10_000;
            sliceSum += slice;
            uint256 before = IERC20(t).balanceOf(address(this));
            usd.forceApprove(t, slice);
            IInverseSeedable(t).commitSeedFor(address(this), slice);
            usd.forceApprove(t, 0);
            if (!IInverseSeedable(t).seeded()) IInverseSeedable(t).executeSeed();
            pre[i] = IERC20(t).balanceOf(address(this)) - before;
            IERC20(t).forceApprove(address(router), pre[i]);
        }

        // 2. The basket's 1% seed fee on the rest (an inverse slice paid its i token's own 1%).
        uint256 rest = total - sliceSum;
        uint256 fee = rest * SEED_FEE_BPS / 10_000;
        uint256 toRouter = rest - fee;

        // 3. Buy the other legs and create the basket; it must be worth >= 98% of what was spent.
        uint256 spentUsd = toRouter + sliceSum - sliceSum / 100;
        uint256 minShares = Math.mulDiv(spentUsd * MIN_VALUE_BPS / 10_000, 1e18 * 1e18 / usdUnit, INITIAL_SHARE_USD18);
        usd.forceApprove(address(router), toRouter);
        basket = router.seedCreate(p, toRouter, firstBps, minShares, r.creator, pre, r.requiredUsd18);
        usd.forceApprove(address(router), 0);
        for (uint256 i; i < n; ++i) {
            if (pre[i] != 0) IERC20(p.tokens[i]).forceApprove(address(router), 0);
        }
        r.status = Status.Filled;
        r.basket = basket;

        // 4. Fees, then shares to everyone in proportion to what they put in.
        uint256 creatorFee = fee / 2;
        if (creatorFee != 0) usd.safeTransfer(r.creator, creatorFee);
        if (fee - creatorFee != 0) usd.safeTransfer(router.feeTo(), fee - creatorFee);
        uint256 shares = IERC20(basket).balanceOf(address(this));
        address[] storage list = _committers[id];
        uint256 paid;
        for (uint256 i; i < list.length; ++i) {
            address who = list[i];
            uint256 s = Math.mulDiv(shares, commitOf[id][who], total);
            paid += s;
            IERC20(basket).safeTransfer(who, s);
        }
        // Rounding dust (a few wei of shares, any unspent dollars) goes to the creator.
        if (shares > paid) IERC20(basket).safeTransfer(r.creator, shares - paid);
        emit SeedFilled(id, basket, total, fee, shares);
    }

    // ---------------------------------------------------------------- refund
    /// After the deadline, an unfilled seed pays everyone back in full, the creator included.
    function refund(uint256 id) external nonReentrant returns (uint256 amount) {
        Round storage r = _round(id);
        if (r.status == Status.Filled) revert NotOpen();
        if (r.status == Status.Open) {
            if (block.timestamp <= r.deadline) revert NotExpired();
            r.status = Status.Refunding;
        }
        amount = commitOf[id][msg.sender];
        if (amount == 0) revert NothingToRefund();
        commitOf[id][msg.sender] = 0;
        r.totalUsd -= amount;
        usd.safeTransfer(msg.sender, amount);
        emit Refunded(id, msg.sender, amount);
    }

    // ----------------------------------------------------------------- views
    function _round(uint256 id) internal view returns (Round storage r) {
        if (id >= rounds.length) revert BadRound();
        r = rounds[id];
    }

    function roundCount() external view returns (uint256) {
        return rounds.length;
    }

    function committers(uint256 id) external view returns (address[] memory) {
        return _committers[id];
    }

    function params(uint256 id) external view returns (BasketFactory.NewBasket memory) {
        return _params[id];
    }
}
