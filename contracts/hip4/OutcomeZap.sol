// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {BasketVault} from "../BasketVault.sol";
import {BasketFactory} from "../BasketFactory.sol";
import {ZapRouter} from "../ZapRouter.sol";

/// The slice of an OutcomeVault the desk uses.
interface IOutcomeVaultZap {
    function usdc() external view returns (IERC20);
    function requestMint(uint256 usd, uint64 maxPx) external returns (uint256 id);
    function requestRedeem(uint256 units, uint64 minPx) external returns (uint256 id);
    function cancel(uint256 id) external;
    function requests(uint256 id)
        external
        view
        returns (address owner, bool isBuy, uint8 state, uint8 tries, uint64 limitPx, uint128 amount);
}

/// One order's own account at the outcome vaults. Each batch mints to, and pays, whoever asked, so
/// with an account per order what a batch delivers is that order's alone. Only the desk that
/// cloned it can move anything.
contract OutcomeOrderAccount {
    using SafeERC20 for IERC20;

    address public desk;

    error NotDesk();

    function init() external {
        if (desk != address(0)) revert NotDesk();
        desk = msg.sender;
    }

    modifier onlyDesk() {
        if (msg.sender != desk) revert NotDesk();
        _;
    }

    function mint(address vault, IERC20 usd, uint256 amount, uint64 maxPx) external onlyDesk returns (uint256 id) {
        usd.forceApprove(vault, amount);
        id = IOutcomeVaultZap(vault).requestMint(amount, maxPx);
        usd.forceApprove(vault, 0);
    }

    function redeem(address vault, uint256 units, uint64 minPx) external onlyDesk returns (uint256 id) {
        id = IOutcomeVaultZap(vault).requestRedeem(units, minPx);
    }

    function cancel(address vault, uint256 id) external onlyDesk {
        IOutcomeVaultZap(vault).cancel(id);
    }

    function sweep(IERC20 token, address to) external onlyDesk returns (uint256 amount) {
        amount = token.balanceOf(address(this));
        if (amount != 0) token.safeTransfer(to, amount);
    }
}

/// @title OutcomeZap: buy, create and sell baskets that hold outcome tokens, with dollars.
/// @notice An outcome token can't be bought or sold at once: its vault trades on Hyperliquid in the
/// next batch, about a minute later. So a dollar order on a basket with outcome legs goes in two steps:
///   1. now: the outcome legs' dollars (or, for a sale, the outcome tokens the basket paid out) go to
///      their vaults as requests, from an account of the order's own; the rest waits here;
///   2. about a minute later: anyone (the keeper) calls `fill`. The outcome tokens (or their USDC)
///      come back, and the router finishes the order with them in kind: the shares, the new basket
///      or the dollars go to the owner.
/// If a leg didn't fill, or the router refuses (prices moved past the owner's minimum), `fill`
/// gives the owner back everything the order holds instead. The owner can take an order back while
/// its requests still wait for a batch.
contract OutcomeZap is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Kind {
        BUY,
        CREATE,
        SELL
    }

    enum State {
        WAITING,
        FILLED,
        REFUNDED
    }

    struct Order {
        address owner;
        Kind kind;
        State state;
        uint64 at;
        address account;
        address basket; //     the basket bought or sold; for CREATE, the new basket once filled
        uint256 usdHeld; //    dollars waiting here: the legs bought later, or a sale's proceeds so far
        uint256 min; //        shares for BUY and CREATE
        uint256 result; //     shares bought, or dollars paid, once filled
    }

    struct Leg {
        address token; //     the outcome vault
        uint256 id; //        the request at that vault
    }

    uint8 private constant REQ_DONE = 2;

    ZapRouter public immutable router;
    BasketFactory public immutable factory;
    IERC20 public immutable usd;
    address public immutable accountImpl;

    Order[] private _orders;
    mapping(uint256 => Leg[]) private _legs;
    mapping(uint256 => uint256[]) private _split; //   BUY: the split, outcome legs zeroed
    mapping(uint256 => uint16[]) private _firstBps;
    mapping(uint256 => bytes) private _create; //       CREATE: the basket, abi-encoded

    event Ordered(uint256 indexed id, address indexed owner, Kind kind, address basket, uint256 amount);
    event Filled(uint256 indexed id, address indexed owner, uint256 result);
    event Refunded(uint256 indexed id, address indexed owner);

    error NoOutcomeLeg();
    error BadLength();
    error NotBasket(address basket);
    error NotWaiting();
    error NotReady();
    error NotOwner();
    error WrongDollar(address vault);
    error ZeroAmount();

    constructor(ZapRouter router_, BasketFactory factory_) {
        router = router_;
        factory = factory_;
        usd = router_.usd();
        accountImpl = address(new OutcomeOrderAccount());
    }

    // ------------------------------------------------------------------ orders
    /// @notice Buy `basket` shares with `usdIn` dollars. `split` divides the dollars across its tokens,
    /// as for a zap; `pxLimit` is, per outcome leg, the most to pay a share (8 decimals, 0 elsewhere).
    function buy(
        address basket,
        uint256 usdIn,
        uint256[] calldata split,
        uint16[] calldata firstBps,
        uint64[] calldata pxLimit,
        uint256 minShares
    ) external nonReentrant returns (uint256 id) {
        if (!factory.isBasket(basket)) revert NotBasket(basket);
        if (usdIn == 0) revert ZeroAmount();
        address[] memory tokens = BasketVault(basket).tokens();
        uint256 n = tokens.length;
        if (split.length != n || firstBps.length != n || pxLimit.length != n) revert BadLength();
        usd.safeTransferFrom(msg.sender, address(this), usdIn);

        uint256 total;
        for (uint256 i; i < n; ++i) total += split[i];
        uint256[] memory rest = split;
        uint256[] memory parts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            if (factory.isOutcome(tokens[i]) && split[i] != 0) {
                parts[i] = usdIn * split[i] / total;
                rest[i] = 0;
            }
        }
        id = _open(Kind.BUY, basket, minShares);
        uint256 out = _mintLegs(id, tokens, parts, pxLimit);
        _orders[id].usdHeld = usdIn - out;
        _split[id] = rest;
        _firstBps[id] = firstBps;
        emit Ordered(id, msg.sender, Kind.BUY, basket, usdIn);
    }

    /// @notice Create a basket with `usdIn` dollars: each outcome leg gets its weight's share of the
    /// dollars, minted first; the router buys the rest and creates the basket for you at `fill`.
    function create(
        BasketFactory.NewBasket calldata p,
        uint256 usdIn,
        uint16[] calldata firstBps,
        uint64[] calldata pxLimit,
        uint256 minShares
    ) external nonReentrant returns (uint256 id) {
        uint256 n = p.tokens.length;
        if (usdIn == 0) revert ZeroAmount();
        if (p.weightsBps.length != n || firstBps.length != n || pxLimit.length != n) revert BadLength();
        usd.safeTransferFrom(msg.sender, address(this), usdIn);
        uint256[] memory parts = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            if (factory.isOutcome(p.tokens[i])) parts[i] = usdIn * p.weightsBps[i] / 10_000;
        }
        id = _open(Kind.CREATE, address(0), minShares);
        uint256 out = _mintLegs(id, p.tokens, parts, pxLimit);
        _orders[id].usdHeld = usdIn - out;
        _create[id] = abi.encode(p, firstBps);
        emit Ordered(id, msg.sender, Kind.CREATE, address(0), usdIn);
    }

    /// @notice Sell `shares` of `basket` for dollars. The stocks are sold now (at least `minUsdNow`
    /// for them); the outcome tokens go to their vaults at no less than `pxLimit` a share and pay at
    /// `fill`. With no outcome tokens to sell, it pays at once.
    function sell(
        address basket,
        uint256 shares,
        uint16[] calldata firstBps,
        uint64[] calldata pxLimit,
        uint256 minUsdNow
    ) external nonReentrant returns (uint256 id) {
        if (!factory.isBasket(basket)) revert NotBasket(basket);
        if (shares == 0) revert ZeroAmount();
        address[] memory tokens = BasketVault(basket).tokens();
        uint256 n = tokens.length;
        if (firstBps.length != n || pxLimit.length != n) revert BadLength();
        IERC20(basket).safeTransferFrom(msg.sender, address(this), shares);

        uint256[] memory before = new uint256[](n);
        for (uint256 i; i < n; ++i) before[i] = IERC20(tokens[i]).balanceOf(address(this));
        uint256 usdBefore = usd.balanceOf(address(this));
        IERC20(basket).forceApprove(address(router), shares);
        router.zapOut(basket, shares, firstBps, minUsdNow, address(this));
        uint256 got = usd.balanceOf(address(this)) - usdBefore;

        id = _open(Kind.SELL, basket, 0);
        Order storage o = _orders[id];
        o.usdHeld = got;
        for (uint256 i; i < n; ++i) {
            if (!factory.isOutcome(tokens[i])) continue;
            uint256 units = IERC20(tokens[i]).balanceOf(address(this)) - before[i];
            if (units == 0) continue;
            IERC20(tokens[i]).safeTransfer(o.account, units);
            _legs[id].push(Leg(tokens[i], OutcomeOrderAccount(o.account).redeem(tokens[i], units, pxLimit[i])));
        }
        emit Ordered(id, msg.sender, Kind.SELL, basket, shares);
        if (_legs[id].length == 0) _payout(id);
    }

    // ------------------------------------------------------------------ fill
    /// @notice Whether every outcome request of the order has been through its batch.
    function ready(uint256 id) public view returns (bool) {
        Leg[] storage ls = _legs[id];
        for (uint256 i; i < ls.length; ++i) {
            (,, uint8 st,,,) = IOutcomeVaultZap(ls[i].token).requests(ls[i].id);
            if (st != REQ_DONE) return false;
        }
        return true;
    }

    /// @notice Finish an order once its outcome requests are through their batches. Anyone may call it.
    function fill(uint256 id) external nonReentrant {
        Order storage o = _orders[id];
        if (o.state != State.WAITING) revert NotWaiting();
        if (!ready(id)) revert NotReady();
        if (o.kind == Kind.SELL) {
            _payout(id);
            return;
        }

        // the outcome tokens and any USDC the batch didn't spend come here from the order's account
        OutcomeOrderAccount acct = OutcomeOrderAccount(o.account);
        Leg[] storage ls = _legs[id];
        uint256[] memory units = new uint256[](ls.length);
        bool missing;
        for (uint256 i; i < ls.length; ++i) {
            units[i] = acct.sweep(IERC20(ls[i].token), address(this));
            if (units[i] == 0) missing = true;
        }
        o.usdHeld += acct.sweep(usd, address(this));
        if (missing) {
            _refund(id, ls, units);
            return;
        }

        uint256 usdBefore = usd.balanceOf(address(this));
        if (o.kind == Kind.BUY) {
            address[] memory tokens = BasketVault(o.basket).tokens();
            uint256[] memory inKind = _inKind(tokens, ls, units);
            _approveAll(tokens, inKind, o.usdHeld);
            try router.zapInWith(o.basket, o.usdHeld, _split[id], _firstBps[id], o.min, o.owner, inKind) returns (
                uint256 shares
            ) {
                o.result = shares;
            } catch {
                _approveAll(tokens, new uint256[](tokens.length), 0);
                _refund(id, ls, units);
                return;
            }
            _approveAll(tokens, new uint256[](tokens.length), 0);
        } else {
            (BasketFactory.NewBasket memory p, uint16[] memory firstBps) =
                abi.decode(_create[id], (BasketFactory.NewBasket, uint16[]));
            uint256[] memory inKind = _inKind(p.tokens, ls, units);
            _approveAll(p.tokens, inKind, o.usdHeld);
            try router.zapCreateWith(p, o.usdHeld, firstBps, o.min, inKind, o.owner) returns (address basket) {
                o.basket = basket;
                o.result = IERC20(basket).balanceOf(o.owner);
            } catch {
                _approveAll(p.tokens, new uint256[](p.tokens.length), 0);
                _refund(id, ls, units);
                return;
            }
            _approveAll(p.tokens, new uint256[](p.tokens.length), 0);
        }
        // the router hands back what it didn't spend: pass it on
        uint256 spent = usdBefore - usd.balanceOf(address(this));
        uint256 change = o.usdHeld > spent ? o.usdHeld - spent : 0;
        o.usdHeld = 0;
        o.state = State.FILLED;
        if (change != 0) usd.safeTransfer(o.owner, change);
        emit Filled(id, o.owner, o.result);
    }

    /// @notice Take an order back while its outcome requests still wait for a batch: everything it
    /// holds goes back to its owner. A request already in a batch can't be stopped; wait for `fill`.
    function cancel(uint256 id) external nonReentrant {
        Order storage o = _orders[id];
        if (o.owner != msg.sender) revert NotOwner();
        if (o.state != State.WAITING) revert NotWaiting();
        OutcomeOrderAccount acct = OutcomeOrderAccount(o.account);
        Leg[] storage ls = _legs[id];
        for (uint256 i; i < ls.length; ++i) {
            (,, uint8 st,,,) = IOutcomeVaultZap(ls[i].token).requests(ls[i].id);
            if (st != REQ_DONE) acct.cancel(ls[i].token, ls[i].id); // reverts while in a batch
        }
        uint256[] memory units = new uint256[](ls.length);
        for (uint256 i; i < ls.length; ++i) units[i] = acct.sweep(IERC20(ls[i].token), address(this));
        o.usdHeld += acct.sweep(usd, address(this));
        _refund(id, ls, units);
    }

    // ------------------------------------------------------------------ views
    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function order(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    function legsOf(uint256 id) external view returns (Leg[] memory) {
        return _legs[id];
    }

    // ------------------------------------------------------------------ inside
    function _open(Kind kind, address basket, uint256 min) private returns (uint256 id) {
        address account = Clones.clone(accountImpl);
        OutcomeOrderAccount(account).init();
        id = _orders.length;
        _orders.push(Order(msg.sender, kind, State.WAITING, uint64(block.timestamp), account, basket, 0, min, 0));
    }

    /// Send each outcome leg's dollars to its vault from the order's account; `out` is the dollars sent.
    function _mintLegs(uint256 id, address[] memory tokens, uint256[] memory parts, uint64[] calldata pxLimit)
        private
        returns (uint256 out)
    {
        address account = _orders[id].account;
        for (uint256 i; i < tokens.length; ++i) {
            if (parts[i] == 0) continue;
            if (IOutcomeVaultZap(tokens[i]).usdc() != usd) revert WrongDollar(tokens[i]);
            usd.safeTransfer(account, parts[i]);
            _legs[id].push(Leg(tokens[i], OutcomeOrderAccount(account).mint(tokens[i], usd, parts[i], pxLimit[i])));
            out += parts[i];
        }
        if (_legs[id].length == 0) revert NoOutcomeLeg();
    }

    function _inKind(address[] memory tokens, Leg[] storage ls, uint256[] memory units)
        private
        view
        returns (uint256[] memory inKind)
    {
        inKind = new uint256[](tokens.length);
        for (uint256 j; j < ls.length; ++j) {
            for (uint256 i; i < tokens.length; ++i) {
                if (tokens[i] == ls[j].token) inKind[i] += units[j];
            }
        }
    }

    function _approveAll(address[] memory tokens, uint256[] memory amounts, uint256 usdAmount) private {
        for (uint256 i; i < tokens.length; ++i) {
            if (factory.isOutcome(tokens[i])) IERC20(tokens[i]).forceApprove(address(router), amounts[i]);
        }
        usd.forceApprove(address(router), usdAmount);
    }

    /// A sale: the dollars from the stocks plus what the outcome tokens sold for; tokens that didn't
    /// sell go back in kind.
    function _payout(uint256 id) private {
        Order storage o = _orders[id];
        OutcomeOrderAccount acct = OutcomeOrderAccount(o.account);
        Leg[] storage ls = _legs[id];
        for (uint256 i; i < ls.length; ++i) acct.sweep(IERC20(ls[i].token), o.owner);
        uint256 paid = o.usdHeld + acct.sweep(usd, address(this));
        o.usdHeld = 0;
        o.result = paid;
        o.state = State.FILLED;
        if (paid != 0) usd.safeTransfer(o.owner, paid);
        emit Filled(id, o.owner, paid);
    }

    function _refund(uint256 id, Leg[] storage ls, uint256[] memory units) private {
        Order storage o = _orders[id];
        for (uint256 i; i < ls.length; ++i) {
            if (units[i] != 0) IERC20(ls[i].token).safeTransfer(o.owner, units[i]);
        }
        uint256 back = o.usdHeld;
        o.usdHeld = 0;
        o.state = State.REFUNDED;
        if (back != 0) usd.safeTransfer(o.owner, back);
        emit Refunded(id, o.owner);
    }
}
