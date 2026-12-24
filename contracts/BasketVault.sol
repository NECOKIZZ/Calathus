// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

interface IBasketFactoryView {
    function mintable(address token) external view returns (bool);
    function rebalancer() external view returns (address);
    function isOutcome(address token) external view returns (bool);
    function priceAdapter() external view returns (IPriceAdapter);
}

/// The settlement side of an outcome token (contracts/hip4/OutcomeVault.sol).
interface ISettledOutcome {
    function settled() external view returns (bool);
    function payoutPerUnitWad() external view returns (uint256);
    function usdc() external view returns (address);
    function redeemSettled(uint256 units) external returns (uint256 usd);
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

    // Each basket is a minimal clone (EIP-1167) of one implementation the factory deploys once, so
    // creating a basket costs a few hundred thousand gas instead of deploying the whole vault: these
    // are set once by `initialize`, not in a constructor.
    address public factory;
    address public creator;
    Mode public mode;
    uint16 public creatorFeeBps; // charged by the zap router on zaps in (0–50 bps)
    string private _name;
    string private _symbol;
    /// @notice The creator's case for this basket, in their own words, written once at creation.
    string public thesis;

    address[] private _tokens;
    uint16[] private _weights; //            declared at creation (bps); informational for a Rider
    mapping(address => uint256) public held;
    /// receiver => token => amount set aside because the transfer failed at redemption
    mapping(address => mapping(address => uint256)) public owed;
    mapping(address => uint256) public owedTotal;
    bool public seeded;
    /// USDC, once a settled outcome token has been turned into it (`settleOutcome`); zero before.
    /// It joins the holdings with a weight of 0 and waits for the next rebalance to spread it.
    address public cash;

    event Seeded(address indexed creator, uint256 shares, uint256[] amounts);
    event Minted(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts);
    event Redeemed(address indexed by, address indexed receiver, uint256 shares, uint256[] amounts);
    event SetAside(address indexed receiver, address indexed token, uint256 amount);
    event OwedClaimed(address indexed receiver, address indexed token, address to, uint256 amount);
    event Shortfall(address indexed token, uint256 recorded, uint256 actual);
    event OutcomeSettled(address indexed token, uint256 units, uint256 usd);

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
    error UnderPriced(uint256 inUsd, uint256 outUsd);
    error NoPrice(address token);
    error NotOutcome(address token);
    error NotSettled(address token);

    error AlreadyInitialized();

    /// The implementation itself can never be initialized: only its clones are baskets.
    constructor() ERC20("", "") {
        factory = address(this);
    }

    /// @notice Called once, by the factory, in the same transaction that clones this vault.
    function initialize(
        string calldata name_,
        string calldata symbol_,
        address[] calldata tokens_,
        uint16[] calldata weights_,
        address creator_,
        uint16 creatorFeeBps_,
        Mode mode_,
        string calldata thesis_
    ) external {
        if (factory != address(0)) revert AlreadyInitialized();
        factory = msg.sender;
        _name = name_;
        _symbol = symbol_;
        thesis = thesis_;
        _tokens = tokens_;
        _weights = weights_;
        creator = creator_;
        creatorFeeBps = creatorFeeBps_;
        mode = mode_;
    }

    function name() public view override returns (string memory) {
        return _name;
    }

    function symbol() public view override returns (string memory) {
        return _symbol;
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
        _syncAll(0);
        amounts = previewMint(shares);
        for (uint256 i; i < n; ++i) {
            address t = _tokens[i];
            if (t != cash && !IBasketFactoryView(factory).mintable(t)) revert NotMintable(t);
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
        return _redeem(shares, receiver, minAmounts, 0);
    }

    /// @notice Redeem, leaving the holdings in `skipMask` (bit i = holding i) untouched: the basket makes
    /// no call to them at all, so a token that reverts, lies about balances or burns all gas can't
    /// block the exit. Unlike a forfeit (Montra composites' skipMask), the skipped part isn't lost: it
    /// is set aside for `receiver` in `owed` and collected with `claimOwed` once the token moves again.
    function redeemLeaving(uint256 shares, address receiver, uint256[] calldata minAmounts, uint256 skipMask)
        external
        nonReentrant
        returns (uint256[] memory amounts)
    {
        if (skipMask >> _tokens.length != 0) revert LengthMismatch();
        return _redeem(shares, receiver, minAmounts, skipMask);
    }

    function _redeem(uint256 shares, address receiver, uint256[] calldata minAmounts, uint256 skipMask)
        private
        returns (uint256[] memory amounts)
    {
        if (shares == 0) revert ZeroShares();
        uint256 n = _tokens.length;
        if (minAmounts.length != n) revert LengthMismatch();
        _syncAll(skipMask);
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
            if ((skipMask >> i) & 1 == 1 || !IERC20(t).trySafeTransfer(receiver, a)) {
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

    // ------------------------------------------------------------------ outcome settlement
    /// @notice Anyone can call this once an outcome token in the basket has settled. A winner is
    /// redeemed for USDC, which stays in the basket as `cash`; a loser pays nothing. Either way the
    /// token leaves the holdings, so mints and redeems never carry a token with no market left. The
    /// cash has a weight of 0: the next rebalance spreads it across the other holdings.
    /// Outcome tokens set aside for a holder at redemption (`owed`) stay theirs to claim and redeem.
    function settleOutcome(address token) external nonReentrant returns (uint256 usd) {
        uint256 n = _tokens.length;
        uint256 at = n;
        for (uint256 i; i < n; ++i) {
            if (_tokens[i] == token) at = i;
        }
        if (at == n || !IBasketFactoryView(factory).isOutcome(token)) revert NotOutcome(token);
        ISettledOutcome o = ISettledOutcome(token);
        if (!o.settled()) revert NotSettled(token);
        _syncAll(0);

        uint256 units = held[token];
        held[token] = 0;
        if (units != 0 && o.payoutPerUnitWad() != 0) {
            IERC20 u = IERC20(o.usdc());
            uint256 before = u.balanceOf(address(this));
            o.redeemSettled(units);
            usd = u.balanceOf(address(this)) - before; // what arrived, not what was promised
            if (cash == address(0)) cash = address(u);
        }

        // take the token out of the holdings; add the cash as a holding the first time it appears
        bool cashListed;
        for (uint256 i; i < n; ++i) {
            if (_tokens[i] == cash && cash != address(0)) cashListed = true;
        }
        if (usd != 0 && !cashListed) {
            _tokens[at] = cash;
            _weights[at] = 0;
        } else {
            _tokens[at] = _tokens[n - 1];
            _weights[at] = _weights[n - 1];
            _tokens.pop();
            _weights.pop();
        }
        if (usd != 0) held[cash] += usd;
        emit OutcomeSettled(token, units, usd);
    }

    /// @notice Anyone can record a shortfall (tokens taken out of the vault by the issuer).
    function sync() external nonReentrant {
        _syncAll(0);
    }

    /// Cuts `held` down to what the vault really has (never up: donations are ignored).
    /// Record issuer burns (a balance below what's held). A holding in `skipMask` isn't read, and one
    /// whose balanceOf reverts is left as it is, so a broken token can't block a redeem.
    function _syncAll(uint256 skipMask) private {
        uint256 n = _tokens.length;
        for (uint256 i; i < n; ++i) {
            if ((skipMask >> i) & 1 == 1) continue;
            address t = _tokens[i];
            uint256 bal;
            try IERC20(t).balanceOf(address(this)) returns (uint256 b) {
                bal = b;
            } catch {
                continue;
            }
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
        if (sellIndex == buyIndex) revert LengthMismatch();
        // a shortfall (an issuer burn) is recorded first, as for mints and redeems, so the trade can
        // never sell what owed claims are waiting on
        _syncAll(0);
        address sold = _tokens[sellIndex];
        address bought = _tokens[buyIndex];
        held[sold] -= sellAmount; // never more than the basket holds
        uint256 before = IERC20(bought).balanceOf(address(this));
        IERC20(bought).safeTransferFrom(msg.sender, address(this), buyAmount);
        uint256 got = IERC20(bought).balanceOf(address(this)) - before;
        if (got != buyAmount) revert BadTransfer(bought, buyAmount, got);
        held[bought] += got;
        // The basket's own floor, whatever the rebalancer checks: what comes in is worth at least 99% of
        // what goes out at the factory's prices (BasketRebalancer's largest discount). A rebalancer set
        // in error can then take at most 1% of the part it trades, not the holding (audit 24 Dec).
        IPriceAdapter pa = IBasketFactoryView(factory).priceAdapter();
        uint256 inUsd = _usd(pa, bought, got);
        uint256 outUsd = _usd(pa, sold, sellAmount);
        if (inUsd * 10_000 < outUsd * 9_900) revert UnderPriced(inUsd, outUsd);
        IERC20(sold).safeTransfer(msg.sender, sellAmount); // BasketRebalancer logs the trade (Traded)
    }

    /// USD (18 decimals) of `amount` of `token` at the adapter; settled cash counts at $1.
    function _usd(IPriceAdapter pa, address token, uint256 amount) private view returns (uint256) {
        uint256 px = 1e18;
        if (token != cash) {
            bool ok;
            (px, ok) = pa.priceOf(token);
            if (!ok || px == 0) revert NoPrice(token);
        }
        return Math.mulDiv(amount, px, 10 ** IERC20Metadata(token).decimals());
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
