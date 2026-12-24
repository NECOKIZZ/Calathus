// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BasketVault} from "./BasketVault.sol";
import {BasketFactory} from "./BasketFactory.sol";

/// Uniswap v3-style pool: Uniswap v3 itself, Aerodrome Slipstream and the other v3 forks share it.
interface IV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

/// The slice of Uniswap v4's PoolManager the router uses.
interface IPoolManager {
    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    struct SwapParams {
        bool zeroForOne;
        int256 amountSpecified; // negative: exact input
        uint160 sqrtPriceLimitX96;
    }

    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
    function extsload(bytes32 slot) external view returns (bytes32);
}

interface IFactoryView {
    function isBasket(address) external view returns (bool);
    function isInverse(address) external view returns (bool);
    function isOutcome(address) external view returns (bool);
}

/// The slice of an inverse token the router uses. Buys mint at NAV, sells
/// redeem at NAV with a queue fallback; neither needs a pool.
interface IInverseToken {
    function mint(uint256 usd, uint256 minShares, address receiver) external returns (uint256 shares);
    function redeemUpToFor(uint256 shares, uint256 minPayout, address payoutReceiver, address queueReceiver)
        external
        returns (uint256 payout, uint256 sharesRedeemed, uint256 sharesQueued);
    function mintsPaused() external view returns (bool);
    function breakerTripped() external view returns (bool);
    function woundDown() external view returns (bool);
    function isFrozen() external view returns (bool);
}

/// @title ZapRouter: buy, sell and create baskets with the chain's dollar (USDG on Robinhood Chain).
/// @notice Zap in: your dollars, minus fees, are split across the basket's stocks (the split is yours,
/// computed by the app from current prices), each stock is bought in its allowlisted dollar pools, and
/// the basket is minted IN KIND with what the swaps actually delivered. You get the shares that bought,
/// never a quoted number, and at least `minShares` or the whole zap reverts. Any stock left over (the
/// split is never perfect) comes back to you.
/// Zap out: your shares are redeemed in kind and each stock is sold; at least `minUsdOut` or it reverts.
/// Zap create: a new basket whose seed is bought with dollars; you are its creator.
/// Each stock has one or two routes (a Uniswap v3-style pool, or a hookless Uniswap v4 pool), and the
/// caller says how much goes through the first; big orders split across two pools move prices less.
/// Fees (SPEC section 4.4): 0.25% basket fee to Calathus on every zap in and
/// out, fixed: it can be lowered at once (a promotion) and raised again only
/// back up to 0.25%, after 72 hours. The basket creator's fee (0-0.5%, app
/// default 0.25%) is charged on zaps in only. Inverse-token legs mint/redeem at NAV instead of swapping in a pool,
/// and their 0.05% trade-cost charge stays inside the inverse token, so the
/// whole basket fee goes to Calathus. The router holds nothing between transactions except
/// dollars of basket buys waiting for a paused i token (zapInOrQueue), and swaps only along
/// routes the owner set.
contract ZapRouter is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant INITIAL_BASKET_FEE_BPS = 25; // 0.25%
    uint16 public constant MAX_BASKET_FEE_BPS = 25; // fixed at 0.25% each way: never above the launch fee
    uint256 public constant FEE_RAISE_DELAY = 72 hours;
    uint16 public constant SEED_FEE_BPS = 100; // 1% on zap-create, half creator / half treasury
    uint16 public basketFeeBps = INITIAL_BASKET_FEE_BPS;
    uint16 public pendingBasketFeeBps;
    uint256 public basketFeeRaiseEta;
    uint256 public constant MAX_ROUTES = 2;
    uint160 internal constant MIN_SQRT_RATIO_PLUS_1 = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_1 = 1461446703485210103287273052203988822378723970341;
    bytes32 internal constant V4_POOLS_SLOT = bytes32(uint256(6)); // PoolManager's pools mapping

    IERC20 public immutable usd;
    address public immutable factory;
    IPoolManager public immutable poolManager; // address(0) on a chain without Uniswap v4
    address public feeTo;
    /// The shared-seeding contract (BasketSeeder), the only caller of seedCreate.
    address public seeder;
    /// The outcome desk (OutcomeZap): it buys a basket's outcome legs first (they fill a minute later on
    /// Hyperliquid), then brings them here in kind. Only it may create a basket for someone else.
    address public outcomeZap;

    struct Route {
        bool v4;
        bool usdIsToken0;
        address pool; //       v3: the pool; v4: unused
        uint24 fee; //         v4 pool key
        int24 tickSpacing; //  v4 pool key (hooks are always none)
    }

    mapping(address => Route[]) private _routes; // stock token => its dollar routes

    // Basket buys waiting for a paused i token. A basket is minted in kind, so a buy needs
    // every leg, and an i token takes no new money while it is paused (its breaker, mints
    // paused, or money moving between the chains). Instead of failing, the buy waits here
    // and anyone fills it once every leg is open again, at the prices then.
    struct QueuedZap {
        address payer; //    paid, gets change and refunds
        address basket;
        address receiver; // gets the shares
        uint128 usdIn;
        uint64 queuedAt;
        bool done;
        uint256 minShares;
        uint256[] split;
        uint16[] firstBps;
    }

    uint256 public constant ZAP_CANCEL_AFTER = 1 hours;
    QueuedZap[] private _queuedZaps;
    uint256 public queuedZapUsd; //  dollars held for waiting buys
    uint256 public queuedZapHead; // every waiting buy before this one is filled or cancelled
    address private _active; //                     the pool (or PoolManager) allowed to call back, during a swap
    uint256 private _activeIn; //                   and the most it may take
    address private _activeTokenIn; //              the one token it is paid in, set by us, never by the pool
    bool private _activePaid; //                    a swap pays its pool once: a second callback reverts

    event RoutesSet(address indexed token, Route[] routes);
    event FeeToSet(address feeTo);
    event BasketFeeLowered(uint16 feeBps);
    event BasketFeeRaiseQueued(uint16 feeBps, uint256 eta);
    event BasketFeeRaised(uint16 feeBps);
    event ZapOutQueued(address indexed basket, address indexed token, address indexed receiver, uint256 sharesQueued);
    event ZappedIn(address indexed basket, address indexed by, address indexed receiver, uint256 usdIn, uint256 protocolFee, uint256 creatorFee, uint256 shares);
    event ZappedOut(address indexed basket, address indexed by, address indexed receiver, uint256 shares, uint256 usdOut, uint256 protocolFee);
    event ZappedCreate(address indexed basket, address indexed creator, uint256 usdIn, uint256 protocolFee);
    event SeederSet(address seeder);
    event OutcomeZapSet(address outcomeZap);
    event SeedCreated(address indexed basket, address indexed creator, uint256 usdIn);
    event ZapInQueued(uint256 indexed id, address indexed basket, address indexed payer, uint256 usdIn);
    event ZapInFilled(uint256 indexed id, uint256 shares);
    event ZapInCancelled(uint256 indexed id, address indexed payer, uint256 usdIn);

    error NotBasket(address basket);
    error BadRoute(address token);
    error NoPool(address token);
    error BadSplit();
    error TooFewShares(uint256 shares, uint256 minShares);
    error TooLittleOut(uint256 usdOut, uint256 minUsdOut);
    error TokenUnavailable(address token);
    error NotPool();
    error PartialFill(address token, uint256 sold, uint256 given);
    error ZeroAmount();
    error BadFee();
    error FeeRaiseNotDue();
    error ZeroAddress();
    error NotSeeder();
    error NotOutcomeZap();
    error LegsClosed();
    error NotPayer();
    error AlreadyDone();
    error NotDue();

    constructor(address owner_, IERC20 usd_, address factory_, IPoolManager poolManager_, address feeTo_) Ownable(owner_) {
        if (address(usd_) == address(0) || factory_ == address(0) || feeTo_ == address(0)) revert ZeroAddress();
        usd = usd_;
        factory = factory_;
        poolManager = poolManager_;
        feeTo = feeTo_;
        emit FeeToSet(feeTo_);
    }

    // ------------------------------------------------------------------ owner
    /// @notice A stock's dollar routes, deepest first. Each must trade exactly (stock, dollar): a v3-style
    /// pool, or an initialized v4 pool with no hooks. An empty list turns zaps off for that stock (in-kind
    /// minting and redeeming are unaffected).
    function setRoutes(address token, Route[] calldata routes) external onlyOwner {
        if (routes.length > MAX_ROUTES) revert BadRoute(token);
        delete _routes[token];
        for (uint256 i; i < routes.length; ++i) {
            Route memory r = routes[i];
            if (r.v4) {
                if (address(poolManager) == address(0)) revert BadRoute(token);
                r.usdIsToken0 = address(usd) < token;
                r.pool = address(0);
                bytes32 slot0 = poolManager.extsload(keccak256(abi.encode(_poolId(token, r), V4_POOLS_SLOT)));
                if (uint160(uint256(slot0)) == 0) revert BadRoute(token); // not initialized
            } else {
                address t0 = IV3Pool(r.pool).token0();
                address t1 = IV3Pool(r.pool).token1();
                if (t0 == address(usd) && t1 == token) r.usdIsToken0 = true;
                else if (t1 == address(usd) && t0 == token) r.usdIsToken0 = false;
                else revert BadRoute(token);
            }
            _routes[token].push(r);
        }
        emit RoutesSet(token, _routes[token]);
    }

    function setFeeTo(address feeTo_) external onlyOwner {
        if (feeTo_ == address(0)) revert ZeroAddress();
        feeTo = feeTo_;
        emit FeeToSet(feeTo_);
    }

    /// Lowering the basket fee takes effect at once and cancels a queued raise.
    function lowerFee(uint16 feeBps) external onlyOwner {
        if (feeBps >= basketFeeBps) revert BadFee();
        basketFeeBps = feeBps;
        pendingBasketFeeBps = 0;
        basketFeeRaiseEta = 0;
        emit BasketFeeLowered(feeBps);
    }

    /// After a cut, the basket fee can go back up, but only to 0.25% and only after
    /// 72 hours on chain. 0.25% is the owner's fixed rate (19 Dec 2026).
    function queueRaise(uint16 feeBps) external onlyOwner {
        if (feeBps <= basketFeeBps || feeBps > MAX_BASKET_FEE_BPS) revert BadFee();
        pendingBasketFeeBps = feeBps;
        basketFeeRaiseEta = block.timestamp + FEE_RAISE_DELAY;
        emit BasketFeeRaiseQueued(feeBps, basketFeeRaiseEta);
    }

    function executeRaise() external {
        if (pendingBasketFeeBps == 0) revert BadFee();
        if (block.timestamp < basketFeeRaiseEta) revert FeeRaiseNotDue();
        basketFeeBps = pendingBasketFeeBps;
        pendingBasketFeeBps = 0;
        basketFeeRaiseEta = 0;
        emit BasketFeeRaised(basketFeeBps);
    }

    function routesOf(address token) external view returns (Route[] memory) {
        return _routes[token];
    }

    // ------------------------------------------------------------------ zap in
    /// @param split      how to divide the dollars across the basket's tokens (any units, in the basket's
    ///                   token order; the app uses each stock's dollar value per share)
    /// @param firstBps   per token, the share of its dollars that goes through its first route (10000 = all);
    ///                   ignored for a token with one route
    function zapIn(
        address basket,
        uint256 usdIn,
        uint256[] calldata split,
        uint16[] calldata firstBps,
        uint256 minShares,
        address receiver
    ) external nonReentrant returns (uint256 shares) {
        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        return _zapIn(msg.sender, basket, usdIn, split, firstBps, minShares, receiver, new uint256[](0));
    }

    /// Zap in with some legs brought in kind (`inKind`, raw units per token; 0 where the dollars buy
    /// the leg). The dollars buy only the other legs, so a leg in kind needs a 0 in `split`. The
    /// outcome desk uses it: outcome tokens can't be bought at once, so it mints them first.
    function zapInWith(
        address basket,
        uint256 usdIn,
        uint256[] calldata split,
        uint16[] calldata firstBps,
        uint256 minShares,
        address receiver,
        uint256[] calldata inKind
    ) external nonReentrant returns (uint256 shares) {
        address[] memory tokens = BasketVault(basket).tokens();
        if (inKind.length != tokens.length) revert BadSplit();
        _pullInKind(tokens, inKind, split);
        if (usdIn != 0) usd.safeTransferFrom(msg.sender, address(this), usdIn);
        return _zapIn(msg.sender, basket, usdIn, split, firstBps, minShares, receiver, inKind);
    }

    function _pullInKind(address[] memory tokens, uint256[] calldata inKind, uint256[] memory split) private {
        for (uint256 i; i < tokens.length; ++i) {
            if (inKind[i] == 0) continue;
            if (split[i] != 0) revert BadSplit();
            IERC20(tokens[i]).safeTransferFrom(msg.sender, address(this), inKind[i]);
        }
    }

    /// Buy now if every i token in the basket is taking money; if one is paused, wait in the
    /// queue instead of failing (the app shows "waiting for iTSLA to reopen"). The fees, the
    /// prices and minShares all apply when it is filled.
    /// @return shares bought now, 0 if queued
    /// @return id the queued buy, or type(uint256).max when bought at once
    function zapInOrQueue(
        address basket,
        uint256 usdIn,
        uint256[] calldata split,
        uint16[] calldata firstBps,
        uint256 minShares,
        address receiver
    ) external nonReentrant returns (uint256 shares, uint256 id) {
        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        if (legsOpen(basket)) {
            return (_zapIn(msg.sender, basket, usdIn, split, firstBps, minShares, receiver, new uint256[](0)), type(uint256).max);
        }
        if (!IFactoryView(factory).isBasket(basket)) revert NotBasket(basket);
        if (usdIn == 0 || receiver == address(0)) revert ZeroAmount();
        uint256 n = BasketVault(basket).tokens().length;
        if (split.length != n || firstBps.length != n) revert BadSplit();
        id = _queuedZaps.length;
        _queuedZaps.push(
            QueuedZap(msg.sender, basket, receiver, uint128(usdIn), uint64(block.timestamp), false, minShares, split, firstBps)
        );
        queuedZapUsd += usdIn;
        emit ZapInQueued(id, basket, msg.sender, usdIn);
    }

    /// Fill a waiting basket buy once every leg is open. Anyone can call it (a keeper does).
    /// Reverts, leaving the buy queued, if a leg is still closed or the shares come out
    /// under the buyer's minimum.
    function fillQueuedZap(uint256 id) external nonReentrant returns (uint256 shares) {
        QueuedZap storage q = _queuedZaps[id];
        if (q.done) revert AlreadyDone();
        if (!legsOpen(q.basket)) revert LegsClosed();
        q.done = true;
        queuedZapUsd -= q.usdIn;
        shares = _zapIn(q.payer, q.basket, q.usdIn, q.split, q.firstBps, q.minShares, q.receiver, new uint256[](0));
        emit ZapInFilled(id, shares);
        _advanceZapHead();
    }

    /// The buyer can take back a basket buy that is still waiting an hour on.
    function cancelQueuedZap(uint256 id) external nonReentrant {
        QueuedZap storage q = _queuedZaps[id];
        if (q.payer != msg.sender) revert NotPayer();
        if (q.done) revert AlreadyDone();
        if (block.timestamp < q.queuedAt + ZAP_CANCEL_AFTER) revert NotDue();
        q.done = true;
        queuedZapUsd -= q.usdIn;
        usd.safeTransfer(msg.sender, q.usdIn);
        emit ZapInCancelled(id, msg.sender, q.usdIn);
        _advanceZapHead();
    }

    function _advanceZapHead() private {
        uint256 h = queuedZapHead;
        uint256 n = _queuedZaps.length;
        while (h < n && _queuedZaps[h].done) ++h;
        queuedZapHead = h;
    }

    function queuedZapCount() external view returns (uint256) {
        return _queuedZaps.length;
    }

    function queuedZap(uint256 id) external view returns (QueuedZap memory) {
        return _queuedZaps[id];
    }

    /// Whether every i token in the basket is taking new money right now.
    function legsOpen(address basket) public view returns (bool) {
        address[] memory tokens = BasketVault(basket).tokens();
        for (uint256 i; i < tokens.length; ++i) {
            if (!IFactoryView(factory).isInverse(tokens[i])) continue;
            IInverseToken t = IInverseToken(tokens[i]);
            if (t.mintsPaused() || t.breakerTripped() || t.woundDown() || t.isFrozen()) return false;
        }
        return true;
    }

    /// Zap in with dollars already in the router. Change and the fees work as before.
    function _zapIn(
        address payer,
        address basket,
        uint256 usdIn,
        uint256[] memory split,
        uint16[] memory firstBps,
        uint256 minShares,
        address receiver,
        uint256[] memory inKind
    ) private returns (uint256 shares) {
        if (!IFactoryView(factory).isBasket(basket)) revert NotBasket(basket);
        if (usdIn == 0 && inKind.length == 0) revert ZeroAmount();
        BasketVault v = BasketVault(basket);
        address[] memory tokens = v.tokens();
        uint256 n = tokens.length;
        if (split.length != n || firstBps.length != n) revert BadSplit();

        uint256 protocolFee = usdIn * basketFeeBps / 10_000;
        uint256 creatorFee = usdIn * v.creatorFeeBps() / 10_000;
        if (protocolFee != 0) usd.safeTransfer(feeTo, protocolFee);
        if (creatorFee != 0) usd.safeTransfer(v.creator(), creatorFee);
        (uint256[] memory bought, uint256 unspent) = _buyAll(tokens, split, firstBps, usdIn - protocolFee - creatorFee);
        if (unspent != 0) usd.safeTransfer(payer, unspent); // change goes to whoever paid, never strands here
        for (uint256 i; i < inKind.length; ++i) bought[i] += inKind[i];

        // the most shares what was bought covers, at the basket's current proportions
        uint256 supply = v.totalSupply();
        uint256[] memory held = v.holdings();
        shares = type(uint256).max;
        for (uint256 i; i < n; ++i) {
            uint256 s = Math.mulDiv(bought[i], supply, held[i]);
            if (s < shares) shares = s;
        }
        if (shares == 0 || shares < minShares) revert TooFewShares(shares == type(uint256).max ? 0 : shares, minShares);

        for (uint256 i; i < n; ++i) IERC20(tokens[i]).forceApprove(basket, bought[i]);
        uint256[] memory paid = v.mint(shares, receiver, bought);
        for (uint256 i; i < n; ++i) {
            IERC20(tokens[i]).forceApprove(basket, 0);
            uint256 left = bought[i] - paid[i];
            if (left != 0) IERC20(tokens[i]).safeTransfer(receiver, left);
        }
        emit ZappedIn(basket, payer, receiver, usdIn, protocolFee, creatorFee, shares);
    }

    // ------------------------------------------------------------------ zap out
    function zapOut(address basket, uint256 shares, uint16[] calldata firstBps, uint256 minUsdOut, address receiver)
        external
        nonReentrant
        returns (uint256 usdOut)
    {
        if (!IFactoryView(factory).isBasket(basket)) revert NotBasket(basket);
        if (shares == 0) revert ZeroAmount();
        BasketVault v = BasketVault(basket);
        IERC20(basket).safeTransferFrom(msg.sender, address(this), shares);
        address[] memory tokens = v.tokens();
        uint256 n = tokens.length;
        if (firstBps.length != n) revert BadSplit();
        uint256[] memory before = new uint256[](n);
        for (uint256 i; i < n; ++i) before[i] = IERC20(tokens[i]).balanceOf(address(this));
        uint256[] memory got = v.redeem(shares, address(this), new uint256[](n));
        uint256 gross;
        for (uint256 i; i < n; ++i) {
            // a paused token is set aside by the vault, not sent: redeem in kind instead
            if (IERC20(tokens[i]).balanceOf(address(this)) - before[i] != got[i]) revert TokenUnavailable(tokens[i]);
            if (got[i] == 0) continue;
            if (IFactoryView(factory).isOutcome(tokens[i])) {
                // no pool can buy an outcome token back at once: it goes out in kind, and the
                // outcome desk (or the holder, on its page) sells it in the next batch
                IERC20(tokens[i]).safeTransfer(receiver, got[i]);
            } else if (IFactoryView(factory).isInverse(tokens[i])) {
                // Sell back at NAV, cutting the short in the same step; any
                // part cash cannot cover queues for the receiver.
                (uint256 payout,, uint256 queued) =
                    IInverseToken(tokens[i]).redeemUpToFor(got[i], 0, address(this), receiver);
                gross += payout;
                if (queued != 0) emit ZapOutQueued(basket, tokens[i], receiver, queued);
            } else {
                gross += _trade(tokens[i], false, got[i], firstBps[i]);
            }
        }
        uint256 protocolFee = gross * basketFeeBps / 10_000;
        usdOut = gross - protocolFee;
        if (usdOut < minUsdOut) revert TooLittleOut(usdOut, minUsdOut);
        if (protocolFee != 0) usd.safeTransfer(feeTo, protocolFee);
        usd.safeTransfer(receiver, usdOut);
        emit ZappedOut(basket, msg.sender, receiver, shares, usdOut, protocolFee);
    }

    // ------------------------------------------------------------------ zap create
    /// @notice Create a basket with dollars: the seed is bought at the declared weights and the basket is
    /// created for you, under exactly the factory's rules (≥ $10 of seed at its prices, weights, clones).
    /// `p.seedAmounts` is ignored: the seed is what the swaps delivered. You must get at least `minShares`.
    function zapCreate(BasketFactory.NewBasket calldata p, uint256 usdIn, uint16[] calldata firstBps, uint256 minShares)
        external
        nonReentrant
        returns (address basket)
    {
        if (usdIn == 0) revert ZeroAmount();
        return _zapCreate(p, usdIn, firstBps, minShares, new uint256[](p.tokens.length), msg.sender);
    }

    /// Create a basket with some legs brought in kind (the outcome desk's outcome tokens). Only the
    /// outcome desk may name a creator other than itself; anyone else creates for themselves.
    function zapCreateWith(
        BasketFactory.NewBasket calldata p,
        uint256 usdIn,
        uint16[] calldata firstBps,
        uint256 minShares,
        uint256[] calldata inKind,
        address creator
    ) external nonReentrant returns (address basket) {
        if (creator != msg.sender && msg.sender != outcomeZap) revert NotOutcomeZap();
        if (inKind.length != p.tokens.length) revert BadSplit();
        uint256[] memory split = new uint256[](p.tokens.length);
        for (uint256 i; i < split.length; ++i) split[i] = inKind[i] == 0 ? p.weightsBps[i] : 0;
        _pullInKind(p.tokens, inKind, split);
        return _zapCreate(p, usdIn, firstBps, minShares, inKind, creator);
    }

    function _zapCreate(
        BasketFactory.NewBasket calldata p,
        uint256 usdIn,
        uint16[] calldata firstBps,
        uint256 minShares,
        uint256[] memory inKind,
        address creator
    ) private returns (address basket) {
        uint256 n = p.tokens.length;
        if (p.weightsBps.length != n || firstBps.length != n) revert BadSplit();
        uint256 protocolFee;
        uint256[] memory bought = new uint256[](n);
        if (usdIn != 0) {
            usd.safeTransferFrom(msg.sender, address(this), usdIn);
            // Seed fee first (SPEC section 5): 1%, half to the creator, half to
            // the treasury. No basket fee on top of seeding.
            protocolFee = usdIn * SEED_FEE_BPS / 10_000;
            if (protocolFee != 0) {
                usd.safeTransfer(feeTo, protocolFee / 2);
                usd.safeTransfer(creator, protocolFee - protocolFee / 2);
            }
            uint256[] memory split = new uint256[](n);
            for (uint256 i; i < n; ++i) split[i] = inKind[i] == 0 ? p.weightsBps[i] : 0;
            uint256 unspent;
            (bought, unspent) = _buyAll(p.tokens, split, firstBps, usdIn - protocolFee);
            if (unspent != 0) usd.safeTransfer(msg.sender, unspent);
        }
        BasketFactory.NewBasket memory q = p;
        for (uint256 i; i < n; ++i) bought[i] += inKind[i];
        q.seedAmounts = bought;
        for (uint256 i; i < n; ++i) IERC20(p.tokens[i]).forceApprove(factory, bought[i]);
        basket = BasketFactory(factory).createBasketFor(q, creator);
        for (uint256 i; i < n; ++i) IERC20(p.tokens[i]).forceApprove(factory, 0);
        uint256 shares = IERC20(basket).balanceOf(creator);
        if (shares < minShares) revert TooFewShares(shares, minShares);
        emit ZappedCreate(basket, creator, usdIn, protocolFee);
    }

    function setOutcomeZap(address outcomeZap_) external onlyOwner {
        outcomeZap = outcomeZap_;
        emit OutcomeZapSet(outcomeZap_);
    }

    function setSeeder(address seeder_) external onlyOwner {
        seeder = seeder_;
        emit SeederSet(seeder_);
    }

    /// @notice Shared seeding (SPEC section 5): the seeding contract hands over the committed dollars
    /// (after it took the seed fee). The router buys every leg at the declared weights, inverse legs at
    /// NAV (they must already be live), and creates the basket for `creator`, with the shares going to
    /// the seeding contract to split. No fee here: the seeding contract took the 1% seed fee. Only the
    /// seeding contract may call.
    function seedCreate(
        BasketFactory.NewBasket calldata p,
        uint256 usdIn,
        uint16[] calldata firstBps,
        uint256 minShares,
        address creator,
        uint256 fixedRequiredUsd18
    ) external nonReentrant returns (address basket) {
        if (msg.sender != seeder || seeder == address(0)) revert NotSeeder();
        uint256 n = p.tokens.length;
        if (p.weightsBps.length != n || firstBps.length != n) revert BadSplit();
        if (usdIn == 0) revert ZeroAmount();
        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        uint256[] memory split = new uint256[](n);
        for (uint256 i; i < n; ++i) split[i] = p.weightsBps[i];
        (uint256[] memory amounts, uint256 unspent) = _buyAll(p.tokens, split, firstBps, usdIn);
        if (unspent != 0) usd.safeTransfer(msg.sender, unspent); // back to the seeder, which repays the committers pro rata
        BasketFactory.NewBasket memory q = p;
        q.seedAmounts = amounts;
        for (uint256 i; i < n; ++i) IERC20(p.tokens[i]).forceApprove(factory, amounts[i]);
        basket = BasketFactory(factory).createSeededBasket(q, creator, msg.sender, fixedRequiredUsd18);
        for (uint256 i; i < n; ++i) IERC20(p.tokens[i]).forceApprove(factory, 0);
        uint256 shares = IERC20(basket).balanceOf(msg.sender);
        if (shares < minShares) revert TooFewShares(shares, minShares);
        emit SeedCreated(basket, creator, usdIn);
    }

    // ------------------------------------------------------------------ swaps
    /// @return bought per token, and unspent dollars a partial fill left behind. Callers must
    /// return unspent to the payer; it must never strand in the router.
    function _buyAll(address[] memory tokens, uint256[] memory split, uint16[] memory firstBps, uint256 amount)
        private
        returns (uint256[] memory bought, uint256 unspent)
    {
        uint256 usdBefore = usd.balanceOf(address(this));
        uint256 n = tokens.length;
        uint256 total;
        for (uint256 i; i < n; ++i) total += split[i];
        if (total == 0) revert BadSplit();
        bought = new uint256[](n);
        uint256 spent;
        for (uint256 i; i < n; ++i) {
            uint256 part = i == n - 1 ? amount - spent : amount * split[i] / total;
            spent += part;
            if (part == 0) continue;
            if (IFactoryView(factory).isInverse(tokens[i])) {
                uint256 beforeBal = IERC20(tokens[i]).balanceOf(address(this));
                usd.forceApprove(tokens[i], part);
                IInverseToken(tokens[i]).mint(part, 0, address(this));
                usd.forceApprove(tokens[i], 0);
                bought[i] = IERC20(tokens[i]).balanceOf(address(this)) - beforeBal;
            } else {
                bought[i] = _trade(tokens[i], true, part, firstBps[i]);
            }
        }
        uint256 spentActual = usdBefore - usd.balanceOf(address(this));
        unspent = amount > spentActual ? amount - spentActual : 0;
    }

    /// Buy a stock with dollars, or sell it, across its routes. @return out what arrived, by balance
    function _trade(address token, bool buy, uint256 amountIn, uint16 firstBps) private returns (uint256 out) {
        Route[] storage rs = _routes[token];
        if (rs.length == 0) revert NoPool(token);
        if (firstBps > 10_000) revert BadSplit();
        IERC20 tokenOut = IERC20(buy ? token : address(usd));
        uint256 beforeOut = tokenOut.balanceOf(address(this));
        uint256 beforeIn = buy ? 0 : IERC20(token).balanceOf(address(this));
        uint256 first = rs.length == 1 ? amountIn : amountIn * firstBps / 10_000;
        if (first != 0) _swap(token, rs[0], buy, first);
        if (amountIn > first) _swap(token, rs[1], buy, amountIn - first);
        out = tokenOut.balanceOf(address(this)) - beforeOut;
        // A sale sells everything it was given or nothing: stock a pool didn't take would otherwise stay
        // here with no owner (for a League pot sale, inside the League). A buy's unspent dollars are
        // already returned by its caller.
        if (!buy) {
            uint256 sold = beforeIn - IERC20(token).balanceOf(address(this));
            if (sold != amountIn) revert PartialFill(token, sold, amountIn);
        }
    }

    function _swap(address token, Route memory r, bool buy, uint256 amountIn) private {
        address tokenIn = buy ? address(usd) : token;
        // token0 -> token1 when what we pay in is token0
        bool zeroForOne = buy ? r.usdIsToken0 : !r.usdIsToken0;
        uint160 limit = zeroForOne ? MIN_SQRT_RATIO_PLUS_1 : MAX_SQRT_RATIO_MINUS_1;
        _activeIn = amountIn;
        _activeTokenIn = tokenIn;
        _activePaid = false;
        if (r.v4) {
            _active = address(poolManager);
            poolManager.unlock(abi.encode(_key(token, r), zeroForOne, amountIn, limit, tokenIn, buy ? token : address(usd)));
        } else {
            _active = r.pool;
            IV3Pool(r.pool).swap(address(this), zeroForOne, int256(amountIn), limit, "");
        }
        _active = address(0);
        _activeIn = 0;
        _activeTokenIn = address(0);
        _activePaid = false;
    }

    /// v3: the pool asks to be paid what we owe it. Only the pool of the swap in progress may call, only
    /// once per swap, and only in the token we set for that swap: whatever the pool passes in `data` or
    /// how often it calls, it can never take more than the swap's input, in anything but its input token.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        if (msg.sender != _active || _active == address(0) || _active == address(poolManager) || _activePaid) revert NotPool();
        _activePaid = true;
        uint256 owe = uint256(amount0Delta > 0 ? amount0Delta : amount1Delta);
        if (owe > _activeIn) revert NotPool(); // a pool never gets more than the swap's input
        IERC20(_activeTokenIn).safeTransfer(msg.sender, owe);
    }

    /// v4: inside the PoolManager's lock, swap, pay what we owe and take what we bought.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || _active != address(poolManager) || _activePaid) revert NotPool();
        _activePaid = true;
        (IPoolManager.PoolKey memory key, bool zeroForOne, uint256 amountIn, uint160 limit, address tokenIn, address tokenOut) =
            abi.decode(data, (IPoolManager.PoolKey, bool, uint256, uint160, address, address));
        int256 delta = poolManager.swap(key, IPoolManager.SwapParams(zeroForOne, -int256(amountIn), limit), "");
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        (int128 dIn, int128 dOut) = zeroForOne ? (d0, d1) : (d1, d0);
        uint256 owe = uint256(uint128(-dIn));
        if (owe > amountIn) revert NotPool();
        poolManager.sync(tokenIn);
        IERC20(tokenIn).safeTransfer(address(poolManager), owe);
        poolManager.settle();
        if (dOut > 0) poolManager.take(tokenOut, address(this), uint256(uint128(dOut)));
        return "";
    }

    function _key(address token, Route memory r) private view returns (IPoolManager.PoolKey memory k) {
        (address c0, address c1) = address(usd) < token ? (address(usd), token) : (token, address(usd));
        k = IPoolManager.PoolKey(c0, c1, r.fee, r.tickSpacing, address(0));
    }

    function _poolId(address token, Route memory r) private view returns (bytes32) {
        return keccak256(abi.encode(_key(token, r)));
    }
}
