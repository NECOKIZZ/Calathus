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

/// @title BasketRebalancer: keeps Balanced baskets at their weights, and keeps the keeper honest.
/// @notice The factory names this contract as its rebalancer; it is the only address that may trade a
/// Balanced basket (BasketVault.rebalance). A keeper the owner approves brings the underweight stock and
/// takes the overweight one, in kind. Every trade is checked here, at the factory's price adapter:
///   - both holdings are out of their band (more than 2 weight points from target);
///   - neither crosses its target afterwards, so a trade only ever moves the basket toward its weights;
///   - what comes in is worth at least what goes out, less `discountBps` (at most 1%): the keeper's pay;
///   - every holding has a fresh price, and the stock bought is still allowlisted.
/// The basket's settled cash (USDC from a settled outcome, weight 0, `BasketVault.cash`) counts at $1 and
/// may be sold down to nothing whatever its size: it only ever waits to be spread over the holdings.
/// Outcome tokens are priced by the factory's adapter (OutcomePriceAdapter, at the best bid); with no bid
/// the basket waits, as it does for any holding without a fresh price.
/// The most a trade can cost holders is that discount on the part traded. The keeper sources the stocks
/// however it likes (a DEX on Robinhood Chain, Hyperliquid and the bridge on Elysium).
contract BasketRebalancer is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant BAND_BPS = 200; //           trade only a holding more than 2 points off target
    uint16 public constant MAX_DISCOUNT_BPS = 100; //   1%

    BasketFactory public immutable factory;
    uint16 public discountBps;
    mapping(address => bool) public isKeeper;

    event KeeperSet(address indexed keeper, bool ok);
    event DiscountSet(uint16 bps);
    event Traded(
        address indexed basket, address indexed keeper, address sold, uint256 soldAmount, address bought, uint256 boughtAmount
    );

    error NotKeeper();
    error NotBasket(address basket);
    error NotBalanced();
    error BadLegs();
    error NotMintable(address token);
    error NoPrice(address token);
    error NotOutOfBand();
    error Overshoot();
    error UnderPriced(uint256 boughtUsd, uint256 minUsd);
    error DiscountTooHigh(uint16 bps);

    constructor(address owner_, BasketFactory factory_, uint16 discountBps_) Ownable(owner_) {
        factory = factory_;
        _setDiscount(discountBps_);
    }

    function setKeeper(address keeper, bool ok) external onlyOwner {
        isKeeper[keeper] = ok;
        emit KeeperSet(keeper, ok);
    }

    function setDiscountBps(uint16 bps) external onlyOwner {
        _setDiscount(bps);
    }

    /// @notice Trade `basket` toward its weights: the keeper puts in `buyAmount` of holding `buyIndex`
    /// (approve this contract first) and gets `sellAmount` of holding `sellIndex`.
    function rebalance(address basket, uint256 sellIndex, uint256 buyIndex, uint256 sellAmount, uint256 buyAmount)
        external
        nonReentrant
    {
        if (!isKeeper[msg.sender]) revert NotKeeper();
        if (!factory.isBasket(basket)) revert NotBasket(basket);
        BasketVault(basket).sync(); // record any issuer burn first, so the check values what is really held
        check(basket, sellIndex, buyIndex, sellAmount, buyAmount);
        BasketVault v = BasketVault(basket);
        address[] memory ts = v.tokens();
        address bought = ts[buyIndex];
        address sold = ts[sellIndex];
        IERC20(bought).safeTransferFrom(msg.sender, address(this), buyAmount);
        IERC20(bought).forceApprove(basket, buyAmount);
        uint256 before = IERC20(sold).balanceOf(address(this));
        v.rebalance(sellIndex, buyIndex, sellAmount, buyAmount);
        IERC20(bought).forceApprove(basket, 0);
        IERC20(sold).safeTransfer(msg.sender, IERC20(sold).balanceOf(address(this)) - before);
        emit Traded(basket, msg.sender, sold, sellAmount, bought, buyAmount);
    }

    /// @notice Every check `rebalance` makes; reverts with the reason, so the keeper can test a trade.
    function check(address basket, uint256 sellIndex, uint256 buyIndex, uint256 sellAmount, uint256 buyAmount)
        public
        view
    {
        if (!factory.isBasket(basket)) revert NotBasket(basket);
        BasketVault v = BasketVault(basket);
        if (v.mode() != BasketVault.Mode.REBALANCER) revert NotBalanced();
        address[] memory ts = v.tokens();
        uint256 n = ts.length;
        if (sellIndex >= n || buyIndex >= n || sellIndex == buyIndex || sellAmount == 0 || buyAmount == 0) {
            revert BadLegs();
        }
        if (sellAmount > v.held(ts[sellIndex])) revert BadLegs();
        if (!factory.mintable(ts[buyIndex])) revert NotMintable(ts[buyIndex]);

        IPriceAdapter pa = factory.priceAdapter();
        address cash = v.cash();
        uint256 total;
        uint256[] memory value = new uint256[](n);
        uint256 sellPx;
        uint256 buyPx;
        for (uint256 i; i < n; ++i) {
            (uint256 px, bool ok) = ts[i] == cash ? (uint256(1e18), true) : pa.priceOf(ts[i]);
            if (!ok || px == 0) revert NoPrice(ts[i]);
            value[i] = Math.mulDiv(v.held(ts[i]), px, 10 ** IERC20Metadata(ts[i]).decimals());
            total += value[i];
            if (i == sellIndex) sellPx = px;
            if (i == buyIndex) buyPx = px;
        }
        uint256 outUsd = Math.mulDiv(sellAmount, sellPx, 10 ** IERC20Metadata(ts[sellIndex]).decimals());
        uint256 inUsd = Math.mulDiv(buyAmount, buyPx, 10 ** IERC20Metadata(ts[buyIndex]).decimals());
        uint256 minIn = Math.mulDiv(outUsd, 10_000 - discountBps, 10_000, Math.Rounding.Ceil);
        if (inUsd < minIn) revert UnderPriced(inUsd, minIn);

        uint16[] memory w = v.weights();
        uint256 ws = w[sellIndex];
        uint256 wb = w[buyIndex];
        // settled cash (weight 0) is sold whenever there is any; every other holding only out of band
        if (ws != 0 && value[sellIndex] * 10_000 <= (ws + BAND_BPS) * total) revert NotOutOfBand();
        if (wb <= BAND_BPS || value[buyIndex] * 10_000 >= (wb - BAND_BPS) * total) revert NotOutOfBand();
        uint256 after_ = total - outUsd + inUsd;
        if ((value[sellIndex] - outUsd) * 10_000 < ws * after_) revert Overshoot();
        if ((value[buyIndex] + inUsd) * 10_000 > wb * after_) revert Overshoot();
    }

    function _setDiscount(uint16 bps) private {
        if (bps > MAX_DISCOUNT_BPS) revert DiscountTooHigh(bps);
        discountBps = bps;
        emit DiscountSet(bps);
    }
}
