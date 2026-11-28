// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BasketVault} from "./BasketVault.sol";

/// Uniswap v3-style pool: Uniswap v3 itself, Aerodrome Slipstream and the other v3 forks share it.
interface IV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

interface IFactoryView {
    function isBasket(address) external view returns (bool);
}

/// @title ZapRouter: buy and sell baskets with the chain's dollar (USDG on Robinhood Chain).
/// @notice Zap in: your dollars, minus fees, are split across the basket's stocks (the split is yours,
/// computed by the app from current prices), each stock is bought in its allowlisted dollar pool, and
/// the basket is minted IN KIND with what the swaps actually delivered. You get the shares that bought,
/// never a quoted number, and at least `minShares` or the whole zap reverts. Any stock left over
/// (the split is never perfect) comes back to you.
/// Zap out: your shares are redeemed in kind and each stock is sold in its pool; you get at least
/// `minUsdOut` or it reverts.
/// Fees (spec §3.4): 0.20% protocol on zaps in and out, plus the basket creator's fee (0–1%) on zaps in.
/// The router never holds anything between transactions, and swaps only against pools the owner set.
contract ZapRouter is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant PROTOCOL_FEE_BPS = 20; // 0.20%
    uint160 internal constant MIN_SQRT_RATIO_PLUS_1 = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_1 = 1461446703485210103287273052203988822378723970341;

    IERC20 public immutable usd;
    address public immutable factory;
    address public feeTo;

    struct Pool {
        address pool;
        bool usdIsToken0;
    }

    mapping(address => Pool) private _pools; // stock token => its dollar pool
    address private _activePool; //            the one pool allowed to call back, during a swap
    uint256 private _activeIn; //              and the most it may ask for

    event PoolSet(address indexed token, address pool);
    event FeeToSet(address feeTo);
    event ZappedIn(address indexed basket, address indexed by, address indexed receiver, uint256 usdIn, uint256 protocolFee, uint256 creatorFee, uint256 shares);
    event ZappedOut(address indexed basket, address indexed by, address indexed receiver, uint256 shares, uint256 usdOut, uint256 protocolFee);

    error NotBasket(address basket);
    error BadPool(address token, address pool);
    error NoPool(address token);
    error BadSplit();
    error TooFewShares(uint256 shares, uint256 minShares);
    error TooLittleOut(uint256 usdOut, uint256 minUsdOut);
    error TokenUnavailable(address token);
    error NotPool();
    error ZeroAmount();

    constructor(address owner_, IERC20 usd_, address factory_, address feeTo_) Ownable(owner_) {
        usd = usd_;
        factory = factory_;
        feeTo = feeTo_;
        emit FeeToSet(feeTo_);
    }

    // ------------------------------------------------------------------ owner
    /// @notice The pool a stock is bought and sold in: a v3-style pool of exactly (stock, dollar).
    /// address(0) turns zaps off for that stock (in-kind minting and redeeming are unaffected).
    function setPool(address token, address pool) external onlyOwner {
        if (pool == address(0)) {
            delete _pools[token];
        } else {
            address t0 = IV3Pool(pool).token0();
            address t1 = IV3Pool(pool).token1();
            bool usd0 = t0 == address(usd) && t1 == token;
            if (!usd0 && !(t1 == address(usd) && t0 == token)) revert BadPool(token, pool);
            _pools[token] = Pool(pool, usd0);
        }
        emit PoolSet(token, pool);
    }

    function setFeeTo(address feeTo_) external onlyOwner {
        feeTo = feeTo_;
        emit FeeToSet(feeTo_);
    }

    function poolOf(address token) external view returns (Pool memory) {
        return _pools[token];
    }

    // ------------------------------------------------------------------ zap in
    /// @param split   how to divide the dollars across the basket's tokens (any units, in the basket's
    ///                token order; the app uses each stock's dollar value per share)
    function zapIn(address basket, uint256 usdIn, uint256[] calldata split, uint256 minShares, address receiver)
        external
        nonReentrant
        returns (uint256 shares)
    {
        if (!IFactoryView(factory).isBasket(basket)) revert NotBasket(basket);
        if (usdIn == 0) revert ZeroAmount();
        BasketVault v = BasketVault(basket);
        address[] memory tokens = v.tokens();
        uint256 n = tokens.length;
        if (split.length != n) revert BadSplit();
        uint256 splitTotal;
        for (uint256 i; i < n; ++i) splitTotal += split[i];
        if (splitTotal == 0) revert BadSplit();

        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        uint256 protocolFee = usdIn * PROTOCOL_FEE_BPS / 10_000;
        uint256 creatorFee = usdIn * v.creatorFeeBps() / 10_000;
        if (protocolFee != 0) usd.safeTransfer(feeTo, protocolFee);
        if (creatorFee != 0) usd.safeTransfer(v.creator(), creatorFee);
        uint256 rest = usdIn - protocolFee - creatorFee;

        // buy each stock with its part
        uint256[] memory bought = new uint256[](n);
        uint256 spent;
        for (uint256 i; i < n; ++i) {
            uint256 part = i == n - 1 ? rest - spent : rest * split[i] / splitTotal;
            spent += part;
            if (part != 0) bought[i] = _swap(tokens[i], true, part);
        }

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
        emit ZappedIn(basket, msg.sender, receiver, usdIn, protocolFee, creatorFee, shares);
    }

    // ------------------------------------------------------------------ zap out
    function zapOut(address basket, uint256 shares, uint256 minUsdOut, address receiver)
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
        uint256[] memory before = new uint256[](n);
        for (uint256 i; i < n; ++i) before[i] = IERC20(tokens[i]).balanceOf(address(this));
        uint256[] memory got = v.redeem(shares, address(this), new uint256[](n));
        uint256 gross;
        for (uint256 i; i < n; ++i) {
            // a paused token is set aside by the vault, not sent: redeem in kind instead
            if (IERC20(tokens[i]).balanceOf(address(this)) - before[i] != got[i]) revert TokenUnavailable(tokens[i]);
            if (got[i] != 0) gross += _swap(tokens[i], false, got[i]);
        }
        uint256 protocolFee = gross * PROTOCOL_FEE_BPS / 10_000;
        usdOut = gross - protocolFee;
        if (usdOut < minUsdOut) revert TooLittleOut(usdOut, minUsdOut);
        if (protocolFee != 0) usd.safeTransfer(feeTo, protocolFee);
        usd.safeTransfer(receiver, usdOut);
        emit ZappedOut(basket, msg.sender, receiver, shares, usdOut, protocolFee);
    }

    // ------------------------------------------------------------------ swaps
    /// Exact-input swap in the stock's pool: dollars for the stock (buy) or the stock for dollars.
    /// @return out what actually arrived, measured by balance
    function _swap(address token, bool buy, uint256 amountIn) private returns (uint256 out) {
        Pool memory p = _pools[token];
        if (p.pool == address(0)) revert NoPool(token);
        address tokenIn = buy ? address(usd) : token;
        IERC20 tokenOut = IERC20(buy ? token : address(usd));
        // token0 -> token1 when what we pay in is token0
        bool zeroForOne = buy ? p.usdIsToken0 : !p.usdIsToken0;
        uint256 beforeOut = tokenOut.balanceOf(address(this));
        _activePool = p.pool;
        _activeIn = amountIn;
        IV3Pool(p.pool).swap(
            address(this),
            zeroForOne,
            int256(amountIn),
            zeroForOne ? MIN_SQRT_RATIO_PLUS_1 : MAX_SQRT_RATIO_MINUS_1,
            abi.encode(tokenIn)
        );
        _activePool = address(0);
        _activeIn = 0;
        out = tokenOut.balanceOf(address(this)) - beforeOut;
    }

    /// The pool asks to be paid what we owe it. Only the pool of the swap in progress may call.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        if (msg.sender != _activePool || _activePool == address(0)) revert NotPool();
        address tokenIn = abi.decode(data, (address));
        uint256 owe = uint256(amount0Delta > 0 ? amount0Delta : amount1Delta);
        if (owe > _activeIn) revert NotPool(); // a pool never gets more than the swap's input
        IERC20(tokenIn).safeTransfer(msg.sender, owe);
    }
}
