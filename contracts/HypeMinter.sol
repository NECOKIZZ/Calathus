// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IWHYPE {
    function deposit() external payable;
}

interface IHypeV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

interface IInverseMint {
    function mint(uint256 usd, uint256 minShares, address receiver) external returns (uint256 shares);
}

/// @title HypeMinter: buy an iToken with HYPE on HyperEVM, in one transaction.
/// @notice Your HYPE is wrapped, sold for USDC in one WHYPE/USDC pool the owner set (a Uniswap v3-style
/// pool), and every dollar it fetched buys the iToken at NAV, minted straight to you. You set the least
/// USDC the swap must fetch and the least shares you take; below either, nothing happens and you keep
/// your HYPE. Only iTokens the owner listed can be bought. The minter holds nothing between transactions.
/// While an iToken is moving money between HyperEVM and Hyperliquid its mint is closed for a few
/// seconds, and a HYPE buy simply fails then (pay in USDC to wait in its queue instead).
contract HypeMinter is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint160 internal constant MIN_SQRT_RATIO_PLUS_1 = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_1 = 1461446703485210103287273052203988822378723970341;

    address public immutable whype;
    IERC20 public immutable usdc;
    address public pool;
    bool public usdcIsToken0;
    mapping(address => bool) public listed;

    address private _active;
    uint256 private _activeIn;

    event PoolSet(address pool, bool usdcIsToken0);
    event Listed(address indexed itoken, bool ok);
    event BoughtWithHype(address indexed itoken, address indexed buyer, address indexed receiver, uint256 hype, uint256 usdc, uint256 shares);

    error BadPool();
    error NotListed(address itoken);
    error ZeroAmount();
    error TooLittleUsdc(uint256 got, uint256 min);
    error NotPool();

    constructor(address owner_, address whype_, IERC20 usdc_) Ownable(owner_) {
        whype = whype_;
        usdc = usdc_;
    }

    function setPool(address pool_) external onlyOwner {
        address t0 = IHypeV3Pool(pool_).token0();
        address t1 = IHypeV3Pool(pool_).token1();
        bool zero;
        if (t0 == address(usdc) && t1 == whype) zero = true;
        else if (!(t0 == whype && t1 == address(usdc))) revert BadPool();
        pool = pool_;
        usdcIsToken0 = zero;
        emit PoolSet(pool_, zero);
    }

    function setListed(address itoken, bool ok) external onlyOwner {
        listed[itoken] = ok;
        emit Listed(itoken, ok);
    }

    /// @notice Buy `itoken` with the HYPE sent. `minUsdc`: least USDC the HYPE must fetch;
    /// `minShares`: least iToken shares to receive.
    function buyWithHype(address itoken, uint256 minUsdc, uint256 minShares, address receiver)
        external
        payable
        nonReentrant
        returns (uint256 usdcOut, uint256 shares)
    {
        return _buy(itoken, minUsdc, minShares, receiver, 0);
    }

    /// @notice As `buyWithHype`, with a price limit on the swap (a Uniswap v3 sqrtPriceLimitX96): the swap
    /// stops at that price instead of walking the pool, the HYPE it didn't sell comes back to you, and
    /// `minUsdc` still applies to what it did fetch. Zero means no limit beyond `minUsdc`.
    function buyWithHypeLimit(address itoken, uint256 minUsdc, uint256 minShares, address receiver, uint160 sqrtPriceLimitX96)
        external
        payable
        nonReentrant
        returns (uint256 usdcOut, uint256 shares)
    {
        return _buy(itoken, minUsdc, minShares, receiver, sqrtPriceLimitX96);
    }

    function _buy(address itoken, uint256 minUsdc, uint256 minShares, address receiver, uint160 limit)
        private
        returns (uint256 usdcOut, uint256 shares)
    {
        if (!listed[itoken]) revert NotListed(itoken);
        if (msg.value == 0) revert ZeroAmount();
        if (pool == address(0)) revert BadPool();
        // anything already here (sent by mistake) is not this buyer's: only what this buy leaves goes back
        uint256 whypeBefore = IERC20(whype).balanceOf(address(this));
        IWHYPE(whype).deposit{value: msg.value}();

        uint256 before = usdc.balanceOf(address(this));
        bool zeroForOne = !usdcIsToken0; // paying WHYPE in
        _active = pool;
        _activeIn = msg.value;
        IHypeV3Pool(pool).swap(
            address(this),
            zeroForOne,
            int256(msg.value),
            limit != 0 ? limit : (zeroForOne ? MIN_SQRT_RATIO_PLUS_1 : MAX_SQRT_RATIO_MINUS_1),
            ""
        );
        _active = address(0);
        _activeIn = 0;
        usdcOut = usdc.balanceOf(address(this)) - before;
        if (usdcOut < minUsdc) revert TooLittleUsdc(usdcOut, minUsdc);
        // a partial fill (or a price limit) leaves some of this buyer's WHYPE behind: hand that back
        uint256 bal = IERC20(whype).balanceOf(address(this));
        uint256 left = bal > whypeBefore ? bal - whypeBefore : 0;
        if (left != 0) IERC20(whype).safeTransfer(msg.sender, left);

        usdc.forceApprove(itoken, usdcOut);
        shares = IInverseMint(itoken).mint(usdcOut, minShares, receiver);
        usdc.forceApprove(itoken, 0);
        emit BoughtWithHype(itoken, msg.sender, receiver, msg.value, usdcOut, shares);
    }

    /// The pool of the swap in progress asks to be paid; it never gets more than the HYPE sent.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        if (msg.sender != _active || _active == address(0)) revert NotPool();
        uint256 owe = uint256(amount0Delta > 0 ? amount0Delta : amount1Delta);
        if (owe > _activeIn) revert NotPool();
        IERC20(whype).safeTransfer(msg.sender, owe);
    }
}
