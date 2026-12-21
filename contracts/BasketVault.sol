// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

interface IBasketFactoryView {
    function mintable(address token) external view returns (bool);
    function rebalancer() external view returns (address);
}

/// @title BasketVault: one basket of tokenized stocks. Its ERC-20 share IS the basket (spec v1 §3).
/// @notice Minting and redeeming are IN KIND and never read a price:
///   - mint(shares): put in each token in the basket's current proportions (rounded up);
///   - redeem(shares): get your share of every token (rounded down).
/// So the value of one share can only stay the same or grow from rounding, never shrink.
///
/// A paused or blocking token (bStocks have a pause manager and a per-address blocklist) never
/// blocks a redemption: its part is set aside for the receiver and claimed later with `claimOwed`.
/// Mints wait while any token is delisted, paused or refuses the transfer.
///
/// Holdings are tracked here (`held`), not read from balances, so tokens sent straight to the vault
/// change nothing. The other way round is handled too: some issuers can take tokens out of any address
/// (Robinhood Stock Tokens have `adminBurn`). If the vault ever holds less than it thinks, `held` is cut
/// to what's really there before any mint or redemption, so every holder shares the loss pro rata
/// and redemptions keep working.
contract BasketVault is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Mode {
        RIDER, //       let it run: quantities never change after creation
        REBALANCER //   keep the weights: traded back toward them by the factory's rebalancer (`rebalance`)
    }

    /// shares minted to a dead address at creation, so the supply can never return to zero
    uint256 public constant DEAD_SHARES = 1e15;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    address public immutable factory;
    address public immutable creator;
    Mode public immutable mode;
    uint16 public immutable creatorFeeBps; // charged by the zap router on zaps in (0–50 bps)
    /// @notice The creator's case for this basket, in their own words, written once at creation.
    string public thesis;

    address[] private _tokens;
    uint16[] private _weights; //            declared at creation (bps); informational for a Rider
    mapping(address => uint256) public held;
    /// receiver => token => amount set aside because the transfer failed at redemption
    mapping(address => mapping(address => uint256)) public owed;
    mapping(address => uint256) public owedTotal;
    bool public seeded;

    event Seeded(address indexed creator, uint256 shares, uint256[] amounts);
    event Minted(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts);
    event Redeemed(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts);
    event SetAside(address indexed receiver, address indexed token, uint256 amount);
    event OwedClaimed(address indexed receiver, address indexed token, address to, uint256 amount);
    event Shortfall(address indexed token, uint256 recorded, uint256 actual);

    error NotFactory();
    error AlreadySeeded();
    error NotSeeded();
    error ZeroShares();
    error LengthMismatch();
    error TooMuch(uint256 index, uint256 need, uint256 max);
    error TooLittle(uint256 index, uint256 got, uint256 min);
    error NotMintable(address token);
    error BadTransfer(address token, uint256 expected, uint256 received);
    error NothingOwed();
    error NotRebalancer();

    constructor(
        string memory name_,
        string memory symbol_,
        address[] memory tokens_,
        uint16[] memory weights_,
        address creator_,
        uint16 creatorFeeBps_,
        Mode mode_,
        string memory thesis_
    ) ERC20(name_, symbol_) {
        factory = msg.sender;
        thesis = thesis_;
        _tokens = tokens_;
        _weights = weights_;
        creator = creator_;
        creatorFeeBps = creatorFeeBps_;
        mode = mode_;
    }

    // ------------------------------------------------------------------ creation
    /// @notice Called once by the factory after it moved the seed in (and checked it arrived). The shares
    /// go to `to`: the creator when they seed alone, or the shared-seeding contract, which splits them
    /// among everyone who committed.
    function seed(uint256[] calldata amounts, uint256 shares, address to) external {
        if (msg.sender != factory) revert NotFactory();
        if (seeded) revert AlreadySeeded();
        if (amounts.length != _tokens.length) revert LengthMismatch();
        if (shares <= DEAD_SHARES) revert ZeroShares();
        for (uint256 i; i < amounts.length; ++i) {
            held[_tokens[i]] = amounts[i];
        }
        seeded = true;
        _mint(DEAD, DEAD_SHARES);
        _mint(to, shares - DEAD_SHARES);
        emit Seeded(creator, shares, amounts);
    }

    // ------------------------------------------------------------------ in kind
    /// @notice Tokens needed to mint `shares` (rounded up, in the basket's current proportions).
    function previewMint(uint256 shares) public view returns (uint256[] memory amounts) {
        uint256 supply = totalSupply();
        uint256 n = _tokens.length;
        amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            amounts[i] = Math.mulDiv(held[_tokens[i]], shares, supply, Math.Rounding.Ceil);
        }
    }

    /// @notice Tokens paid for redeeming `shares` (rounded down).
    function previewRedeem(uint256 shares) public view returns (uint256[] memory amounts) {
        uint256 supply = totalSupply();
        uint256 n = _tokens.length;
        amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            amounts[i] = Math.mulDiv(held[_tokens[i]], shares, supply);
        }
    }

    /// @notice Mint `shares` by putting in the basket's tokens. `maxAmounts` caps what you pay per token.
    function mint(uint256 shares, address receiver, uint256[] calldata maxAmounts)
        external
        nonReentrant
        returns (uint256[] memory amounts)
    {
        if (!seeded) revert NotSeeded();
        if (shares == 0) revert ZeroShares();
        uint256 n = _tokens.length;
        if (maxAmounts.length != n) revert LengthMismatch();
        _syncAll();
        amounts = previewMint(shares);
        for (uint256 i; i < n; ++i) {
            address t = _tokens[i];
            if (!IBasketFactoryView(factory).mintable(t)) revert NotMintable(t);
            if (amounts[i] > maxAmounts[i]) revert TooMuch(i, amounts[i], maxAmounts[i]);
        }
        for (uint256 i; i < n; ++i) {
            address t = _tokens[i];
            uint256 before = IERC20(t).balanceOf(address(this));
            IERC20(t).safeTransferFrom(msg.sender, address(this), amounts[i]);
            uint256 got = IERC20(t).balanceOf(address(this)) - before;
            if (got != amounts[i]) revert BadTransfer(t, amounts[i], got); // no fee-on-transfer tokens
            held[t] += amounts[i];
        }
        _mint(receiver, shares);
        emit Minted(msg.sender, receiver, shares, amounts);
    }

    /// @notice Burn `shares` and receive your part of every token. A token that can't be sent right
    /// now (paused, or the receiver is blocked) is set aside for the receiver: see `claimOwed`.
    function redeem(uint256 shares, address receiver, uint256[] calldata minAmounts)
        external
        nonReentrant
        returns (uint256[] memory amounts)
    {
        if (shares == 0) revert ZeroShares();
        uint256 n = _tokens.length;
        if (minAmounts.length != n) revert LengthMismatch();
        _syncAll();
        amounts = previewRedeem(shares);
        for (uint256 i; i < n; ++i) {
            if (amounts[i] < minAmounts[i]) revert TooLittle(i, amounts[i], minAmounts[i]);
        }
        _burn(msg.sender, shares);
        for (uint256 i; i < n; ++i) {
            uint256 a = amounts[i];
            if (a == 0) continue;
            address t = _tokens[i];
            held[t] -= a;
            if (!IERC20(t).trySafeTransfer(receiver, a)) {
                owed[receiver][t] += a;
                owedTotal[t] += a;
                emit SetAside(receiver, t, a);
            }
        }
        emit Redeemed(msg.sender, receiver, shares, amounts);
    }

    /// @notice Collect a token that was set aside at redemption, once it can move again.
    function claimOwed(address token, address to) external nonReentrant returns (uint256 amount) {
        amount = owed[msg.sender][token];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender][token] = 0;
        owedTotal[token] -= amount;
        IERC20(token).safeTransfer(to, amount);
        emit OwedClaimed(msg.sender, token, to, amount);
    }

    /// @notice Anyone can record a shortfall (tokens taken out of the vault by the issuer).
    function sync() external nonReentrant {
        _syncAll();
    }

    /// Cuts `held` down to what the vault really has (never up: donations are ignored).
    function _syncAll() private {
        uint256 n = _tokens.length;
        for (uint256 i; i < n; ++i) {
            address t = _tokens[i];
            uint256 bal = IERC20(t).balanceOf(address(this));
            uint256 reserved = owedTotal[t];
            uint256 room = bal > reserved ? bal - reserved : 0;
            if (room < held[t]) {
                emit Shortfall(t, held[t], room);
                held[t] = room;
            }
        }
    }

    // ------------------------------------------------------------------ rebalance (Balanced only)
    /// @notice Trade a Balanced basket back toward its weights, in kind: `buyAmount` of one holding comes
    /// in, `sellAmount` of another goes out. Only the factory's rebalancer may call it, and only on a
    /// Balanced basket: Wild baskets never trade. The rebalancer (BasketRebalancer) holds every trade to
    /// the price adapter: both holdings out of their band, nothing past a target, and what comes in worth
    /// what goes out less a capped discount. Minting and redeeming still never read a price.
    function rebalance(uint256 sellIndex, uint256 buyIndex, uint256 sellAmount, uint256 buyAmount)
        external
        nonReentrant
    {
        if (mode != Mode.REBALANCER || msg.sender != IBasketFactoryView(factory).rebalancer()) revert NotRebalancer();
        address sold = _tokens[sellIndex];
        address bought = _tokens[buyIndex];
        held[sold] -= sellAmount; // never more than the basket holds
        held[bought] += buyAmount;
        IERC20(bought).safeTransferFrom(msg.sender, address(this), buyAmount);
        IERC20(sold).safeTransfer(msg.sender, sellAmount); // BasketRebalancer logs the trade (Traded)
    }

    // ------------------------------------------------------------------ views
    function tokens() external view returns (address[] memory) {
        return _tokens;
    }

    function weights() external view returns (uint16[] memory) {
        return _weights;
    }

    function holdings() external view returns (uint256[] memory amounts) {
        uint256 n = _tokens.length;
        amounts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            amounts[i] = held[_tokens[i]];
        }
    }

    function tokenCount() external view returns (uint256) {
        return _tokens.length;
    }
}
