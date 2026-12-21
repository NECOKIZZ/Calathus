// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TestStock} from "./TestStock.sol";

interface ISpotPxReader {
    function spotPx(uint32 spotIndex) external view returns (uint64 px, uint64 time);
}

interface IV3SwapCallback {
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
}

/// @title TestPool: a dollar/TestStock pool for HyperEVM testnet (TESTNET ONLY).
/// @notice Speaks the Uniswap v3 swap interface the ZapRouter uses (token0, token1, swap with a
/// pay-in callback, exact input only). It trades at the price the keeper pushes to the
/// PushedHyperCoreReader for this stock (Hyperliquid testnet's perp oracle price), less a fee:
/// a dollar buy mints the TestStock, a sale burns it and pays dollars from what earlier buys left
/// here. So the pool never runs out of stock, and a sale fails only if the price rose past what
/// buyers paid in and nobody has topped the pool up. The price limit argument is ignored.
contract TestPool is Ownable {
    using SafeERC20 for IERC20;

    address public immutable token0;
    address public immutable token1;
    IERC20 public immutable usd;
    TestStock public immutable stock;
    ISpotPxReader public immutable reader;
    uint32 public immutable spotIndex;
    uint8 public immutable pxDecimals; // the pushed price has this many decimals
    uint16 public immutable feeBps;
    uint32 public immutable maxAge; //    seconds; an older price makes swaps revert
    uint256 private immutable _scale; //  10 ** (stock decimals - usd decimals)

    event Swap(address indexed recipient, bool usdIn, uint256 amountIn, uint256 amountOut, uint64 px);

    error ExactInputOnly();
    error StalePrice();
    error NotPaid();
    error BadConfig();

    constructor(
        address owner_,
        IERC20 usd_,
        TestStock stock_,
        ISpotPxReader reader_,
        uint32 spotIndex_,
        uint8 pxDecimals_,
        uint16 feeBps_,
        uint32 maxAge_
    ) Ownable(owner_) {
        uint8 ud = IERC20Metadata(address(usd_)).decimals();
        uint8 sd = stock_.decimals();
        if (sd < ud || feeBps_ >= 10_000 || maxAge_ == 0 || pxDecimals_ > 18) revert BadConfig();
        usd = usd_;
        stock = stock_;
        reader = reader_;
        spotIndex = spotIndex_;
        pxDecimals = pxDecimals_;
        feeBps = feeBps_;
        maxAge = maxAge_;
        _scale = 10 ** (sd - ud);
        (token0, token1) = address(usd_) < address(stock_) ? (address(usd_), address(stock_)) : (address(stock_), address(usd_));
    }

    /// Current price in dollar units (pxDecimals) and its time; reverts when stale.
    function price() public view returns (uint64 px) {
        uint64 t;
        (px, t) = reader.spotPx(spotIndex);
        if (px == 0 || block.timestamp > uint256(t) + maxAge) revert StalePrice();
    }

    function quote(bool usdIn, uint256 amountIn) public view returns (uint256 out) {
        uint256 net = amountIn * (10_000 - feeBps) / 10_000;
        uint256 px = price();
        out = usdIn ? net * _scale * (10 ** pxDecimals) / px : net * px / (10 ** pxDecimals) / _scale;
    }

    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1)
    {
        if (amountSpecified <= 0) revert ExactInputOnly();
        uint256 amountIn = uint256(amountSpecified);
        address tin = zeroForOne ? token0 : token1;
        bool usdIn = tin == address(usd);
        uint256 out = quote(usdIn, amountIn);
        if (usdIn) stock.mint(recipient, out);
        else usd.safeTransfer(recipient, out);
        if (zeroForOne) (amount0, amount1) = (int256(amountIn), -int256(out));
        else (amount0, amount1) = (-int256(out), int256(amountIn));
        uint256 before = IERC20(tin).balanceOf(address(this));
        IV3SwapCallback(msg.sender).uniswapV3SwapCallback(amount0, amount1, data);
        if (IERC20(tin).balanceOf(address(this)) < before + amountIn) revert NotPaid();
        if (!usdIn) stock.burn(amountIn);
        emit Swap(recipient, usdIn, amountIn, out, uint64(price()));
    }

    /// Takes dollars out (the owner can also top the pool up with a plain transfer).
    function withdraw(address to, uint256 amount) external onlyOwner {
        usd.safeTransfer(to, amount);
    }
}
