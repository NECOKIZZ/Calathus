// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BasketFactory} from "./BasketFactory.sol";
import {BasketVault} from "./BasketVault.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

/// Wrapped native gas token (WHYPE on Elysium): WETH9's interface.
interface IWrappedNative {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @title FillDesk: buy or create baskets with HYPE or dollars where stocks have no on-chain pool.
/// @notice On Elysium the stocks trade on Hyperliquid, not in Elysium pools, so the zap router can't buy
/// them in one transaction (docs/CHAINS.md, Elysium, "Still to do"). The desk splits a buy in two:
///   1. You open an order and pay: HYPE (wrapped here), or an allowlisted dollar token such as USDC.
///   2. A filler (a keeper the owner approves) delivers the stocks in kind. The basket is minted to
///      you (a buy) or created with you as its creator (a seed), and the filler is paid your money.
/// The filler is held to the factory's price adapter: the stocks it delivers must be worth at least what
/// you paid, less fees and at most `fillDiscountBps` (capped at 1%). It can't fill below that, can't
/// take your money without delivering, and can't touch an order you cancelled. Until it fills, you can
/// cancel at any time and get back exactly what you paid, as HYPE if you paid in HYPE.
/// Fees match the zap router: 0.25% basket fee plus the basket creator's fee on a buy; 1% on a seed,
/// half to Calathus and half back to you as the creator.
contract FillDesk is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant BASKET_FEE_BPS = 25; //       0.25% on buys
    uint16 public constant SEED_FEE_BPS = 100; //        1% on seeds, half to the creator
    uint16 public constant MAX_FILL_DISCOUNT_BPS = 100; // a filler may undercut the adapter by 1% at most
    uint256 public constant MIN_ORDER_USD = 1e18; //      $1
    /// An order can be filled for this long after it opens, and no longer: a filler can't sit on an
    /// order and fill it later at a price that has since gone stale or moved its way. After that the
    /// owner, or anyone for them, takes the money back with `refundExpired` (cancel works too).
    uint64 public constant ORDER_TTL = 1 days;

    enum PayKind {
        NONE,
        DOLLAR, // worth $1 per whole token (USDC, USDG)
        PRICED //  priced by the factory's adapter (WHYPE)
    }

    enum Status {
        NONE,
        OPEN,
        FILLED,
        CANCELLED
    }

    struct Order {
        address owner;
        address payToken;
        uint256 pay; //        raw units paid in
        address basket; //     the basket bought; zero for a seed until it's filled
        uint256 minShares;
        uint64 openedAt;
        bool native; //        paid in HYPE: refunds go back as HYPE
        bool seed; //          creates a basket
        Status status;
    }

    BasketFactory public immutable factory;
    address public immutable wrappedNative;
    address public feeTo;
    uint16 public fillDiscountBps;
    mapping(address => bool) public isFiller;
    mapping(address => PayKind) public payKind;

    Order[] private _orders;
    mapping(uint256 => BasketFactory.NewBasket) private _seedParams;

    event FillerSet(address indexed filler, bool ok);
    event PayTokenSet(address indexed token, PayKind kind);
    event FillDiscountSet(uint16 bps);
    event FeeToSet(address feeTo);
    event Opened(uint256 indexed id, address indexed owner, address indexed basket, address payToken, uint256 pay, bool seed);
    event Filled(uint256 indexed id, address indexed filler, address indexed basket, uint256 shares, uint256 stocksUsd, uint256 paidUsd);
    event Cancelled(uint256 indexed id);
    event OrderExpired(uint256 indexed id);

    error BadPayToken(address token);
    error TooSmall(uint256 usd);
    error NotBasket(address basket);
    error NotFiller();
    error NotOpen(uint256 id);
    error NotOwner(uint256 id);
    error DiscountTooHigh(uint16 bps);
    error NoPrice(address token);
    error UnderDelivered(uint256 stocksUsd, uint256 minUsd);
    error TooFewShares(uint256 shares, uint256 minShares);
    error SeedTooSmall(uint256 payUsd, uint256 requiredUsd);
    error BadTransfer(address token, uint256 expected, uint256 received);
    error LengthMismatch();
    error NativeRefundFailed();
    error ZeroAddress();
    error Expired(uint256 id);
    error NotExpired(uint256 id);

    constructor(address owner_, BasketFactory factory_, address wrappedNative_, address feeTo_) Ownable(owner_) {
        if (address(factory_) == address(0) || wrappedNative_ == address(0) || feeTo_ == address(0)) revert ZeroAddress();
        factory = factory_;
        wrappedNative = wrappedNative_;
        feeTo = feeTo_;
        payKind[wrappedNative_] = PayKind.PRICED;
        emit PayTokenSet(wrappedNative_, PayKind.PRICED);
    }

    receive() external payable {
        if (msg.sender != wrappedNative) revert BadPayToken(msg.sender);
    }

    // ------------------------------------------------------------------ admin
    function setFiller(address filler, bool ok) external onlyOwner {
        isFiller[filler] = ok;
        emit FillerSet(filler, ok);
    }

    function setPayToken(address token, PayKind kind) external onlyOwner {
        payKind[token] = kind;
        emit PayTokenSet(token, kind);
    }

    function setFillDiscountBps(uint16 bps) external onlyOwner {
        if (bps > MAX_FILL_DISCOUNT_BPS) revert DiscountTooHigh(bps);
        fillDiscountBps = bps;
        emit FillDiscountSet(bps);
    }

    function setFeeTo(address feeTo_) external onlyOwner {
        if (feeTo_ == address(0)) revert ZeroAddress();
        feeTo = feeTo_;
        emit FeeToSet(feeTo_);
    }

    // ------------------------------------------------------------------ open
    /// @notice Buy `basket` with HYPE (send it with the call). At least `minShares` or it won't fill.
    function openBuyWithHype(address basket, uint256 minShares) external payable nonReentrant returns (uint256 id) {
        IWrappedNative(wrappedNative).deposit{value: msg.value}();
        id = _openBuy(basket, wrappedNative, msg.value, minShares, true);
    }

    /// @notice Buy `basket` with `amount` of an allowlisted pay token (approve the desk first).
    function openBuy(address basket, address payToken, uint256 amount, uint256 minShares)
        external
        nonReentrant
        returns (uint256 id)
    {
        _pull(payToken, amount);
        id = _openBuy(basket, payToken, amount, minShares, false);
    }

    /// @notice Create a basket with HYPE: `p` as you'd give the factory (`p.seedAmounts` is ignored; the
    /// filler delivers the seed). Checked against every creation rule now, so it can't fail on them later.
    function openSeedWithHype(BasketFactory.NewBasket calldata p) external payable nonReentrant returns (uint256 id) {
        IWrappedNative(wrappedNative).deposit{value: msg.value}();
        id = _openSeed(p, wrappedNative, msg.value, true);
    }

    function openSeed(BasketFactory.NewBasket calldata p, address payToken, uint256 amount)
        external
        nonReentrant
        returns (uint256 id)
    {
        _pull(payToken, amount);
        id = _openSeed(p, payToken, amount, false);
    }

    /// @notice Take your order back before it fills: exactly what you paid, as HYPE if you paid in HYPE.
    function cancel(uint256 id) external nonReentrant {
        Order storage o = _order(id);
        if (o.owner != msg.sender) revert NotOwner(id);
        o.status = Status.CANCELLED;
        _send(o.payToken, o.native, o.owner, o.pay);
        emit Cancelled(id);
    }

    /// @notice Once an order is past `ORDER_TTL` unfilled, anyone can send its money back to its owner,
    /// exactly as paid (as HYPE if paid in HYPE). Nobody else can receive it.
    function refundExpired(uint256 id) external nonReentrant {
        Order storage o = _order(id);
        if (block.timestamp <= uint256(o.openedAt) + ORDER_TTL) revert NotExpired(id);
        o.status = Status.CANCELLED;
        _send(o.payToken, o.native, o.owner, o.pay);
        emit OrderExpired(id);
    }

    // ------------------------------------------------------------------ fill
    /// @notice Fill a buy: the desk takes the basket's in-kind amounts for `shares` from the filler and
    /// mints the shares to the buyer. The filler gets the buyer's money, less the fees.
    function fillBuy(uint256 id, uint256 shares) external nonReentrant returns (uint256[] memory amounts) {
        if (!isFiller[msg.sender]) revert NotFiller();
        Order storage o = _fillable(id);
        if (o.seed) revert NotOpen(id);
        if (shares < o.minShares || shares == 0) revert TooFewShares(shares, o.minShares);
        o.status = Status.FILLED;

        BasketVault vault = BasketVault(o.basket);
        address[] memory tokens = vault.tokens();
        amounts = vault.previewMint(shares);
        for (uint256 i; i < tokens.length; ++i) {
            _pullExact(tokens[i], amounts[i]);
            IERC20(tokens[i]).forceApprove(address(vault), amounts[i]);
        }
        vault.mint(shares, o.owner, amounts);
        for (uint256 i; i < tokens.length; ++i) IERC20(tokens[i]).forceApprove(address(vault), 0);

        uint256 basketFee = o.pay * BASKET_FEE_BPS / 10_000;
        uint256 creatorFee = o.pay * vault.creatorFeeBps() / 10_000;
        uint256 net = o.pay - basketFee - creatorFee;
        (uint256 stocksUsd, uint256 paidUsd) = _checkValue(tokens, amounts, vault.cash(), o.payToken, net);
        _send(o.payToken, false, feeTo, basketFee);
        _send(o.payToken, false, vault.creator(), creatorFee);
        _send(o.payToken, false, msg.sender, net);
        emit Filled(id, msg.sender, o.basket, shares, stocksUsd, paidUsd);
    }

    /// @notice Fill a seed: the filler delivers `seedAmounts` of each stock, and the factory creates the
    /// basket with the order's owner as creator, under all its rules. The filler gets the money, less
    /// the 1% seed fee.
    function fillSeed(uint256 id, uint256[] calldata seedAmounts) external nonReentrant returns (address basket) {
        if (!isFiller[msg.sender]) revert NotFiller();
        Order storage o = _fillable(id);
        if (!o.seed) revert NotOpen(id);
        o.status = Status.FILLED;

        BasketFactory.NewBasket memory p = _seedParams[id];
        uint256 n = p.tokens.length;
        if (seedAmounts.length != n) revert LengthMismatch();
        p.seedAmounts = seedAmounts;
        for (uint256 i; i < n; ++i) {
            _pullExact(p.tokens[i], seedAmounts[i]);
            IERC20(p.tokens[i]).forceApprove(address(factory), seedAmounts[i]);
        }
        basket = factory.createBasketFor(p, o.owner);
        for (uint256 i; i < n; ++i) IERC20(p.tokens[i]).forceApprove(address(factory), 0);
        o.basket = basket;

        uint256 fee = o.pay * SEED_FEE_BPS / 10_000;
        uint256 net = o.pay - fee;
        (uint256 stocksUsd, uint256 paidUsd) = _checkValue(p.tokens, seedAmounts, address(0), o.payToken, net);
        _send(o.payToken, false, feeTo, fee / 2);
        _send(o.payToken, false, o.owner, fee - fee / 2); // as WHYPE: a fill must never fail on a refund
        _send(o.payToken, false, msg.sender, net);
        emit Filled(id, msg.sender, basket, IERC20(basket).balanceOf(o.owner), stocksUsd, paidUsd);
    }

    // ------------------------------------------------------------------ views
    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function order(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    function seedParams(uint256 id) external view returns (BasketFactory.NewBasket memory) {
        return _seedParams[id];
    }

    /// @notice USD value (18 decimals) of `amount` of a pay token; ok false if it has no usable price.
    function payValue(address token, uint256 amount) public view returns (uint256 usd, bool ok) {
        PayKind k = payKind[token];
        if (k == PayKind.NONE) return (0, false);
        uint256 one = 10 ** IERC20Metadata(token).decimals();
        if (k == PayKind.DOLLAR) return (Math.mulDiv(amount, 1e18, one), true);
        (uint256 px, bool good) = factory.priceAdapter().priceOf(token);
        if (!good || px == 0) return (0, false);
        return (Math.mulDiv(amount, px, one), true);
    }

    // ------------------------------------------------------------------ internals
    function _openBuy(address basket, address payToken, uint256 amount, uint256 minShares, bool native)
        private
        returns (uint256 id)
    {
        if (!factory.isBasket(basket)) revert NotBasket(basket);
        _checkSize(payToken, amount);
        id = _orders.length;
        _orders.push(Order(msg.sender, payToken, amount, basket, minShares, uint64(block.timestamp), native, false, Status.OPEN));
        emit Opened(id, msg.sender, basket, payToken, amount, false);
    }

    function _openSeed(BasketFactory.NewBasket calldata p, address payToken, uint256 amount, bool native)
        private
        returns (uint256 id)
    {
        uint256 usd = _checkSize(payToken, amount);
        // every creation rule now, and enough money for the seed the basket needs
        uint256 required = factory.previewCreate(p);
        uint256 net = usd - usd * SEED_FEE_BPS / 10_000;
        if (net < required) revert SeedTooSmall(net, required);
        id = _orders.length;
        _orders.push(Order(msg.sender, payToken, amount, address(0), 0, uint64(block.timestamp), native, true, Status.OPEN));
        _seedParams[id] = p;
        emit Opened(id, msg.sender, address(0), payToken, amount, true);
    }

    function _checkSize(address payToken, uint256 amount) private view returns (uint256 usd) {
        bool ok;
        (usd, ok) = payValue(payToken, amount);
        if (payKind[payToken] == PayKind.NONE) revert BadPayToken(payToken);
        if (!ok) revert NoPrice(payToken);
        if (usd < MIN_ORDER_USD) revert TooSmall(usd);
    }

    /// The stocks delivered must be worth at least the money the filler gets, less the discount. A
    /// basket's settled cash (USDC, `BasketVault.cash`) counts at $1; outcome tokens and stocks are priced
    /// by the factory's adapter, and a holding with no usable price blocks the fill until it has one.
    function _checkValue(address[] memory tokens, uint256[] memory amounts, address cash, address payToken, uint256 net)
        private
        view
        returns (uint256 stocksUsd, uint256 paidUsd)
    {
        IPriceAdapter pa = factory.priceAdapter();
        for (uint256 i; i < tokens.length; ++i) {
            (uint256 px, bool ok) = cash != address(0) && tokens[i] == cash ? (uint256(1e18), true) : pa.priceOf(tokens[i]);
            if (!ok || px == 0) revert NoPrice(tokens[i]);
            stocksUsd += Math.mulDiv(amounts[i], px, 10 ** IERC20Metadata(tokens[i]).decimals());
        }
        bool good;
        (paidUsd, good) = payValue(payToken, net);
        if (!good) revert NoPrice(payToken);
        uint256 minUsd = Math.mulDiv(paidUsd, 10_000 - fillDiscountBps, 10_000, Math.Rounding.Ceil);
        if (stocksUsd < minUsd) revert UnderDelivered(stocksUsd, minUsd);
    }

    function _fillable(uint256 id) private view returns (Order storage o) {
        o = _order(id);
        if (block.timestamp > uint256(o.openedAt) + ORDER_TTL) revert Expired(id);
    }

    function _order(uint256 id) private view returns (Order storage o) {
        if (id >= _orders.length) revert NotOpen(id);
        o = _orders[id];
        if (o.status != Status.OPEN) revert NotOpen(id);
    }

    function _pull(address token, uint256 amount) private {
        if (payKind[token] == PayKind.NONE) revert BadPayToken(token);
        _pullExact(token, amount);
    }

    function _pullExact(address token, uint256 amount) private {
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = IERC20(token).balanceOf(address(this)) - before;
        if (got != amount) revert BadTransfer(token, amount, got);
    }

    function _send(address token, bool native, address to, uint256 amount) private {
        if (amount == 0) return;
        if (native && token == wrappedNative) {
            IWrappedNative(wrappedNative).withdraw(amount);
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NativeRefundFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
