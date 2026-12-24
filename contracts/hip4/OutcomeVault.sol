// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ICoreWriter, ICoreDepositWallet, CoreActions} from "../interfaces/ICoreWriter.sol";
import {IOutcomeReader} from "../interfaces/IOutcomeReader.sol";

/// @title OutcomeVault: one side of one HIP-4 outcome market, as an ERC-20 on HyperEVM.
/// @notice docs/HIP4.md has the design; it follows the "Calathus HIP-4 spec v0.1".
///
/// CUSTODY. Each vault is its own HyperCore account (its address) and holds only its own side's
/// shares. 1 token (1e6 units) is backed by 1 share. Nobody can send shares or USDC anywhere
/// else: the only Core actions this contract can make are an immediate-or-cancel order on its
/// own side and USDC between its own HyperCore spot balance and this contract.
///
/// MINT AND REDEEM. Requests queue in this contract. Anyone may call `poke`, which runs one batch
/// at a time, the way Resolve runs its lanes:
///   1. Buys and sells that both accept the mid price trade with each other at mid, on HyperEVM,
///      with no HyperCore fee and no wait.
///   2. What is left goes to HyperCore as ONE immediate-or-cancel order, within 1% of the best
///      price just read and inside every included request's own limit.
///   3. After the order has had time to run, the fill is measured from this account's balances
///      (shares and USDC), never from what the order said. Only measured shares are minted.
///   4. Whatever did not fill is returned at once: USDC to buyers, tokens to sellers.
/// A request the price kept out of 3 batches is returned in full. Nothing waits in a queue.
///
/// SETTLEMENT. HyperCore settles the side to USDC by itself. Once 0x814 reads settled and the
/// shares are gone, anyone calls `finalizeSettlement`; the vault measures what landed, brings it to
/// HyperEVM and pays it per token through `redeemSettled`, with no fee and no deadline.
///
/// HARD LIMITS (spec): fixed settlement time at most 14 days out at listing (the factory checks),
/// a bid and an ask at every buy, the 1% band, 1 to 250 USDC per buy, refund after 3 batches, a
/// cap on the side's size, buys stop 30 minutes before settlement. Spread and depth are not
/// limits: the app shows them on the risk card.
contract OutcomeVault is ERC20, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ units
    uint256 internal constant UNIT = 1e6; // token units per share
    uint256 internal constant WEI_PER_SHARE = 1e5; // Core wei per share (measured on testnet)
    uint256 internal constant UNITS_PER_WEI = UNIT / WEI_PER_SHARE; // 10
    uint256 internal constant PX_ONE = 1e8; // Core outcome prices have 8 decimals
    uint256 internal constant PX_TICK = 1e3; // orders are priced to 5 decimals
    uint256 internal constant USDC_TO_CORE = 100; // 6 -> 8 decimals
    uint64 internal constant ASSET_OFFSET = 100_000_000;

    // ----------------------------------------------------------- hard limits
    uint256 public constant MIN_BUY_USD = 1e6;
    uint256 public constant MAX_BUY_USD = 250e6;
    uint256 public constant BAND_BPS = 100; // 1% from the best price
    uint256 public constant MAX_TRIES = 3;
    uint256 public constant BUY_CUTOFF = 30 minutes;
    uint256 public constant SELL_CUTOFF = 5 minutes; // no Core order may be in flight at settlement
    uint256 public constant BATCH_MAX = 16;
    uint256 public constant SCAN_MAX = 48;
    uint256 public constant DUST_USD = 10_000; // 1 cent
    uint256 public constant FEE_BPS = 30; // 0.30% of the USDC that changes hands, buys and sells
    uint256 public constant FILL_WAIT_SECS = 20; // Resolve waits at least 20 s before measuring
    uint64 public constant FILL_WAIT_L1 = 10;
    uint256 public constant LANDING_GRACE = 2 minutes;
    uint256 public constant STUCK_AFTER = 6 hours; // a bridge still short after this is taken as lost, so the vault moves on
    uint256 public constant MAX_SPREAD_PX = 5e6; // priceChecked: a bid counts only with an ask within 5 cents
    uint256 public constant ACTIVATION_SLACK_USD = 1e6; // Core may keep $1 to open a new account
    uint8 internal constant STATUS_TRADING = 1;
    uint8 internal constant STATUS_SETTLED = 2; // 2 right after settlement, 3 later (measured)

    enum Phase {
        IDLE,
        BRIDGE_IN,
        ORDER,
        BRIDGE_OUT
    }

    enum ReqState {
        OPEN,
        IN_BATCH,
        DONE
    }

    struct Request {
        address owner;
        bool isBuy;
        ReqState state;
        uint8 tries;
        uint64 limitPx; // 8 decimals: highest price for a buy, lowest for a sale
        uint128 amount; // USDC (6) left for a buy, token units left for a sale
    }

    // --------------------------------------------------------------- config
    address public factory;
    IERC20 public usdc;
    ICoreWriter public coreWriter;
    ICoreDepositWallet public depositWallet;
    IOutcomeReader public reader;
    address public treasury;
    uint32 public outcome;
    uint8 public side;
    uint32 public encoding;
    uint64 public settleTime;
    uint256 public capUsd;
    bool public buysPaused;
    string private _tokenName;
    string private _tokenSymbol;

    // ---------------------------------------------------------------- queue
    Request[] public requests;
    uint256 public head;
    uint256 public escrowBuyUsd; // USDC held for open buys
    uint256 public evmBooked; // USDC this contract knows it holds; anything above is in flight or a gift

    // ---------------------------------------------------------------- batch
    Phase public phase;
    bool public batchIsBuy;
    bool public settling; // the batch is the settlement payout
    uint256[] internal batchIds;
    uint256[] internal batchAmts; // per request: USDC budget (buys) or token units (sales) in the Core leg
    uint256 public batchTotal; // USDC budget or token units
    uint256 public batchFeeReserve; // buys: USDC kept on HyperEVM for fees
    uint64 public batchPx;
    uint256 public coreUsdcBase; // 8 decimals
    uint256 public coreSharesBase; // Core wei
    uint256 public sentAt;
    uint64 public sentL1;
    uint256 public outUsd; // USDC on its way back to HyperEVM
    uint256 public outDebitBase; // Core USDC before the send, to see the debit
    uint256 public batchUsd; // buys: USDC spent; sales: USDC received
    uint256 public batchUnits; // buys: units minted; sales: units sold

    // ----------------------------------------------------------- settlement
    bool public settled;
    uint256 public payoutPerUnitWad; // USDC (6 dec) per token unit, times 1e18
    uint256 public settlementPool; // USDC still owed to holders

    // USDC a payout couldn't deliver (USDC blocks the receiver), still counted in evmBooked
    // and claimed with claimOwed, so one blocked receiver can't stall poke for everyone.
    mapping(address => uint256) public owed;

    event Requested(uint256 indexed id, address indexed owner, bool isBuy, uint256 amount, uint64 limitPx);
    event Cancelled(uint256 indexed id, address indexed owner, uint256 amount);
    event Returned(uint256 indexed id, address indexed owner, uint256 amount);
    event Crossed(uint256 units, uint64 midPx, uint256 usd);
    event BatchStarted(bool isBuy, uint256 requests, uint256 total);
    event OrderSent(bool isBuy, uint64 limitPx, uint64 shares);
    event Filled(bool isBuy, uint256 units, uint256 usd);
    event Minted(uint256 indexed id, address indexed owner, uint256 units, uint256 usd, uint256 fee);
    event Redeemed(uint256 indexed id, address indexed owner, uint256 units, uint256 usd, uint256 fee);
    event BridgedIn(uint256 usd);
    event BridgedOut(uint256 usd);
    event SettlementFinalized(uint256 poolUsd, uint256 supply);
    event RedeemedSettled(address indexed owner, uint256 units, uint256 usd);
    event BuysPaused(bool paused);
    event SetAside(address indexed receiver, uint256 usd);
    event OwedClaimed(address indexed receiver, address to, uint256 usd);
    event BridgeLost(bool toCore, uint256 usd);

    error NotFactory();
    error AlreadyInitialized();
    error BadAmount();
    error BadPrice();
    error BuysClosed();
    error SalesClosed();
    error CapReached(uint256 capUsd);
    error NotOwner();
    error NotOpen();
    error NotSettled();
    error AlreadySettled();
    error Busy();
    error NoBook();

    /// The implementation itself can never be initialized: only its clones are markets.
    constructor() ERC20("", "") {
        factory = address(1);
    }

    function initialize(
        address usdc_,
        address coreWriter_,
        address depositWallet_,
        address reader_,
        address treasury_,
        uint32 outcome_,
        uint8 side_,
        uint64 settleTime_,
        uint256 capUsd_,
        string calldata name_,
        string calldata symbol_
    ) external {
        if (factory != address(0)) revert AlreadyInitialized();
        if (side_ > 1) revert BadAmount();
        factory = msg.sender;
        usdc = IERC20(usdc_);
        coreWriter = ICoreWriter(coreWriter_);
        depositWallet = ICoreDepositWallet(depositWallet_);
        reader = IOutcomeReader(reader_);
        treasury = treasury_;
        outcome = outcome_;
        side = side_;
        encoding = outcome_ * 10 + side_;
        settleTime = settleTime_;
        capUsd = capUsd_;
        _tokenName = name_;
        _tokenSymbol = symbol_;
    }

    function name() public view override returns (string memory) {
        return _tokenName;
    }

    function symbol() public view override returns (string memory) {
        return _tokenSymbol;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function assetId() public view returns (uint32) {
        return uint32(ASSET_OFFSET + encoding);
    }

    function setBuysPaused(bool p) external {
        if (msg.sender != factory) revert NotFactory();
        buysPaused = p;
        emit BuysPaused(p);
    }

    // ------------------------------------------------------------- requests
    /// Ask to mint with `usd` USDC at no more than `maxPx` (8 decimals) per share. The tokens, or
    /// the USDC back, arrive when the batch that includes this request finishes (about a minute).
    function requestMint(uint256 usd, uint64 maxPx) external nonReentrant returns (uint256 id) {
        if (usd < MIN_BUY_USD || usd > MAX_BUY_USD) revert BadAmount();
        if (maxPx == 0 || maxPx >= PX_ONE) revert BadPrice();
        if (buysPaused || settled || block.timestamp + BUY_CUTOFF >= settleTime) revert BuysClosed();
        (, uint64 ask) = _bbo();
        if (ask == 0) revert NoBook();
        if (totalSupply() * ask / PX_ONE + escrowBuyUsd + usd > capUsd) revert CapReached(capUsd);
        usdc.safeTransferFrom(msg.sender, address(this), usd);
        evmBooked += usd;
        escrowBuyUsd += usd;
        id = _push(msg.sender, true, maxPx, usd);
    }

    /// Ask to redeem `units` tokens for USDC at no less than `minPx` (8 decimals) per share. The
    /// tokens wait in this contract; whatever doesn't sell comes back.
    function requestRedeem(uint256 units, uint64 minPx) external nonReentrant returns (uint256 id) {
        if (units == 0 || units > type(uint128).max) revert BadAmount();
        if (minPx >= PX_ONE) revert BadPrice();
        if (settled || block.timestamp + SELL_CUTOFF >= settleTime) revert SalesClosed();
        _transfer(msg.sender, address(this), units);
        id = _push(msg.sender, false, minPx, units);
    }

    /// Take back an open request that no batch has picked up yet.
    function cancel(uint256 id) external nonReentrant {
        Request storage r = requests[id];
        if (r.owner != msg.sender) revert NotOwner();
        if (r.state != ReqState.OPEN) revert NotOpen();
        uint256 amt = r.amount;
        _close(r);
        emit Cancelled(id, msg.sender, amt);
    }

    function _push(address owner_, bool isBuy, uint64 px, uint256 amount) internal returns (uint256 id) {
        id = requests.length;
        requests.push(Request(owner_, isBuy, ReqState.OPEN, 0, px, uint128(amount)));
        emit Requested(id, owner_, isBuy, amount, px);
    }

    /// Give a request back whatever it still holds and mark it done.
    function _close(Request storage r) internal {
        uint256 amt = r.amount;
        r.amount = 0;
        r.state = ReqState.DONE;
        if (amt == 0) return;
        if (r.isBuy) {
            escrowBuyUsd -= amt;
            _payUsd(r.owner, amt);
        } else {
            _transfer(address(this), r.owner, amt);
        }
    }

    /// Pay, or set the money aside for `to` if USDC won't deliver it. Set-aside USDC stays in
    /// evmBooked (it is still here) until claimed.
    function _payUsd(address to, uint256 usd) internal {
        if (usd == 0) return;
        if (usdc.trySafeTransfer(to, usd)) {
            evmBooked -= usd;
        } else {
            owed[to] += usd;
            emit SetAside(to, usd);
        }
    }

    /// Collect USDC set aside for you when a payout couldn't reach you.
    function claimOwed(address to) external nonReentrant returns (uint256 usd) {
        usd = owed[msg.sender];
        if (usd == 0) revert BadAmount();
        owed[msg.sender] = 0;
        evmBooked -= usd;
        usdc.safeTransfer(to, usd);
        emit OwedClaimed(msg.sender, to, usd);
    }

    // ----------------------------------------------------------------- poke
    /// Move the current batch one step on, or start the next one. Anyone may call it; it takes no
    /// price, size or result from the caller.
    function poke() external nonReentrant returns (Phase) {
        Phase p = phase;
        if (p == Phase.IDLE) {
            _startBatch();
        } else if (p == Phase.BRIDGE_IN) {
            _afterBridgeIn();
        } else if (p == Phase.ORDER) {
            _afterOrder();
        } else {
            _afterBridgeOut();
        }
        return phase;
    }

    /// True when `poke` has something to do now: a keeper can call this first.
    function pokeDue() external view returns (bool) {
        Phase p = phase;
        if (p == Phase.IDLE) return !settled && _hasOpen();
        if (p == Phase.BRIDGE_IN) return _bridgeInLanded() || block.timestamp >= sentAt + LANDING_GRACE;
        if (p == Phase.ORDER) return _orderDone();
        return _bridgeOutLanded() || _bridgeOutDropped() || block.timestamp >= sentAt + STUCK_AFTER;
    }

    function _hasOpen() internal view returns (bool) {
        uint256 n = requests.length;
        uint256 end = head + SCAN_MAX < n ? head + SCAN_MAX : n;
        for (uint256 i = head; i < end; i++) {
            if (requests[i].state == ReqState.OPEN) return true;
        }
        return false;
    }

    function _bbo() internal view returns (uint64 bid, uint64 ask) {
        (bid, ask) = reader.outcomeBbo(encoding);
    }

    function _trading() internal view returns (bool) {
        (uint8 s,) = reader.outcomeStatus(outcome);
        return s == STATUS_TRADING;
    }

    function _startBatch() internal {
        if (settled) revert AlreadySettled();
        _advanceHead();
        bool trading = _trading();
        (uint64 bid, uint64 ask) = trading ? _bbo() : (uint64(0), uint64(0));
        bool buysOk = trading && !buysPaused && bid != 0 && ask != 0 && block.timestamp + BUY_CUTOFF < settleTime;
        bool salesOk = trading && bid != 0 && block.timestamp + SELL_CUTOFF < settleTime;

        // Sort the open requests into those the prices let in and those they keep out.
        uint256[] memory buys = new uint256[](BATCH_MAX);
        uint256[] memory sales = new uint256[](BATCH_MAX);
        uint256 nb;
        uint256 ns;
        uint256 n = requests.length;
        uint256 end = head + SCAN_MAX < n ? head + SCAN_MAX : n;
        for (uint256 i = head; i < end; i++) {
            Request storage r = requests[i];
            if (r.state != ReqState.OPEN) continue;
            bool closed = r.isBuy ? !buysOk : !salesOk;
            // A closed side (cutoff, no book, not trading) returns at once only when that can't
            // change: past the cutoff or no longer trading. A missing quote counts as a try.
            bool fits = !closed && (r.isBuy ? r.limitPx >= ask : r.limitPx <= bid);
            if (fits && r.isBuy && nb < BATCH_MAX) {
                buys[nb++] = i;
            } else if (fits && !r.isBuy && ns < BATCH_MAX) {
                sales[ns++] = i;
            } else if (!fits) {
                bool final_ = !trading || (r.isBuy ? block.timestamp + BUY_CUTOFF >= settleTime || buysPaused
                    : block.timestamp + SELL_CUTOFF >= settleTime);
                if (final_ || ++r.tries >= MAX_TRIES) {
                    uint256 amt = r.amount;
                    _close(r);
                    emit Returned(i, r.owner, amt);
                }
            }
        }

        if (nb != 0 && ns != 0) _cross(buys, nb, sales, ns, (uint64(bid) + ask) / 2);

        // One direction is left at most; it goes to HyperCore.
        if (_legFrom(buys, nb, true)) {
            _bridgeIn();
        } else if (_legFrom(sales, ns, false)) {
            _sendOrder(bid, ask);
        }
    }

    function _advanceHead() internal {
        uint256 n = requests.length;
        uint256 h = head;
        while (h < n && requests[h].state == ReqState.DONE) h++;
        head = h;
    }

    /// Buys and sales that both accept mid trade with each other at mid, on HyperEVM.
    function _cross(uint256[] memory buys, uint256 nb, uint256[] memory sales, uint256 ns, uint64 mid) internal {
        uint256 budget;
        for (uint256 i; i < nb; i++) budget += _budget(requests[buys[i]].amount);
        uint256 offered;
        for (uint256 i; i < ns; i++) offered += requests[sales[i]].amount;
        uint256 units = budget * PX_ONE / mid;
        if (units > offered) units = offered;
        if (units == 0) return;
        if (units * mid / PX_ONE == 0) return;
        uint256 fees;
        uint256 paid;

        // Buyers: each takes a share of the units in proportion to its budget.
        uint256 left = units;
        for (uint256 i; i < nb; i++) {
            Request storage r = requests[buys[i]];
            uint256 b = _budget(r.amount);
            uint256 u = i + 1 == nb ? left : units * b / budget;
            if (u > left) u = left;
            left -= u;
            uint256 pay = (u * mid + PX_ONE - 1) / PX_ONE;
            uint256 fee = _feeUp(pay);
            if (pay + fee > r.amount) pay = r.amount - fee; // rounding guard
            r.amount -= uint128(pay + fee);
            escrowBuyUsd -= pay + fee;
            fees += fee;
            paid += pay;
            _transfer(address(this), r.owner, u);
            emit Minted(buys[i], r.owner, u, pay, fee);
        }

        // Sellers: each sells a share of the units in proportion to what it offered, and takes
        // the same share of what the buyers paid.
        left = units;
        uint256 leftUsd = paid;
        for (uint256 i; i < ns; i++) {
            Request storage r = requests[sales[i]];
            uint256 u = i + 1 == ns ? left : units * r.amount / offered;
            if (u > left) u = left;
            left -= u;
            uint256 got = i + 1 == ns ? leftUsd : paid * u / units;
            if (got > leftUsd) got = leftUsd;
            leftUsd -= got;
            uint256 fee = _feeUp(got);
            r.amount -= uint128(u);
            fees += fee;
            _payUsd(r.owner, got - fee);
            emit Redeemed(sales[i], r.owner, u, got, fee);
        }
        _payUsd(treasury, fees);
        emit Crossed(units, mid, paid);
    }

    /// The USDC a buy can spend on shares once its fee is set aside.
    function _budget(uint256 usd) internal pure returns (uint256) {
        return usd * 10_000 / (10_000 + FEE_BPS);
    }

    function _feeUp(uint256 usd) internal pure returns (uint256) {
        return (usd * FEE_BPS + 9_999) / 10_000;
    }

    /// Put the requests still holding something into the batch. Returns false when none do.
    function _legFrom(uint256[] memory ids, uint256 n, bool isBuy) internal returns (bool) {
        delete batchIds;
        delete batchAmts;
        uint256 total;
        uint256 reserve;
        for (uint256 i; i < n; i++) {
            Request storage r = requests[ids[i]];
            if (r.amount == 0) {
                r.state = ReqState.DONE;
                continue;
            }
            if (isBuy && r.amount < DUST_USD) {
                uint256 amt = r.amount;
                _close(r); // crossing left only cents: hand them back
                emit Returned(ids[i], r.owner, amt);
                continue;
            }
            uint256 a = isBuy ? _budget(r.amount) : r.amount;
            if (isBuy) {
                reserve += r.amount - a;
                escrowBuyUsd -= r.amount; // now the batch's money
            }
            r.state = ReqState.IN_BATCH;
            batchIds.push(ids[i]);
            batchAmts.push(a);
            total += a;
        }
        if (batchIds.length == 0) return false;
        batchIsBuy = isBuy;
        batchTotal = total;
        batchFeeReserve = reserve;
        batchUsd = 0;
        batchUnits = 0;
        emit BatchStarted(isBuy, batchIds.length, total);
        return true;
    }

    // ------------------------------------------------------------------ buys
    function _bridgeIn() internal {
        uint256 usd = batchTotal;
        coreUsdcBase = reader.spotUsdc(address(this));
        coreSharesBase = reader.outcomeShares(address(this), encoding);
        usdc.forceApprove(address(depositWallet), usd);
        depositWallet.deposit(usd, CoreActions.SPOT_DEX);
        usdc.forceApprove(address(depositWallet), 0);
        evmBooked -= usd;
        sentAt = block.timestamp;
        phase = Phase.BRIDGE_IN;
        emit BridgedIn(usd);
    }

    function _arrived8() internal view returns (uint256) {
        uint256 now8 = reader.spotUsdc(address(this));
        return now8 > coreUsdcBase ? now8 - coreUsdcBase : 0;
    }

    function _bridgeInLanded() internal view returns (bool) {
        return _arrived8() >= batchTotal * USDC_TO_CORE;
    }

    function _afterBridgeIn() internal {
        uint256 arrived8 = _arrived8();
        uint256 want8 = batchTotal * USDC_TO_CORE;
        if (arrived8 < want8) {
            // A new Core account can cost $1 to open; after the grace period take what landed.
            // A deposit HyperCore never credits used to wedge the vault for good (settlement
            // included); after STUCK_AFTER whatever landed is taken, even nothing, the
            // shortfall is the batch's loss in proportion, and the fee reserve goes back.
            bool late = block.timestamp >= sentAt + LANDING_GRACE;
            bool stuck = block.timestamp >= sentAt + STUCK_AFTER;
            if (!stuck && (!late || arrived8 == 0 || arrived8 + ACTIVATION_SLACK_USD * USDC_TO_CORE < want8)) {
                revert Busy();
            }
            uint256 lost = (want8 - arrived8 + USDC_TO_CORE - 1) / USDC_TO_CORE;
            if (stuck) emit BridgeLost(true, lost);
            batchTotal -= lost;
            _shrinkAmts(lost);
        }
        (uint64 bid, uint64 ask) = _bbo();
        if (!_trading() || bid == 0 || ask == 0 || block.timestamp + BUY_CUTOFF >= settleTime) {
            _measureAndReturn(); // nothing ordered: the whole budget goes back
            return;
        }
        _sendOrder(bid, ask);
    }

    /// Spread a shortfall over the batch's budgets in proportion.
    function _shrinkAmts(uint256 lost) internal {
        uint256 total = batchTotal + lost;
        uint256 left = lost;
        uint256 n = batchAmts.length;
        for (uint256 i; i < n; i++) {
            uint256 cut = i + 1 == n ? left : lost * batchAmts[i] / total;
            if (cut > batchAmts[i]) cut = batchAmts[i];
            batchAmts[i] -= cut;
            requests[batchIds[i]].amount -= uint128(cut); // the loss is theirs, in proportion
            left -= cut;
        }
    }

    // ------------------------------------------------------------------ order
    function _sendOrder(uint64 bid, uint64 ask) internal {
        bool isBuy = batchIsBuy;
        uint256 px;
        uint256 shares;
        if (isBuy) {
            px = uint256(ask) * (10_000 + BAND_BPS) / 10_000;
            for (uint256 i; i < batchIds.length; i++) {
                uint256 lim = requests[batchIds[i]].limitPx;
                if (lim < px) px = lim;
            }
            px = px / PX_TICK * PX_TICK; // round down: never above anyone's limit
            if (px >= PX_ONE) px = PX_ONE - PX_TICK;
            if (px != 0) shares = batchTotal * PX_ONE / px / UNIT;
        } else {
            px = uint256(bid) * (10_000 - BAND_BPS) / 10_000;
            for (uint256 i; i < batchIds.length; i++) {
                uint256 lim = requests[batchIds[i]].limitPx;
                if (lim > px) px = lim;
            }
            px = (px + PX_TICK - 1) / PX_TICK * PX_TICK; // round up: never below anyone's limit
            if (px == 0) px = PX_TICK;
            shares = batchTotal / UNIT;
            uint256 held = reader.outcomeShares(address(this), encoding) / WEI_PER_SHARE;
            if (shares > held) shares = held;
        }
        coreUsdcBase = reader.spotUsdc(address(this));
        coreSharesBase = reader.outcomeShares(address(this), encoding);
        sentAt = block.timestamp;
        sentL1 = reader.l1Block();
        batchPx = uint64(px);
        phase = Phase.ORDER;
        if (shares == 0 || px == 0) return; // nothing to send; measuring finds no fill
        coreWriter.sendRawAction(
            CoreActions.limitOrder(assetId(), isBuy, uint64(px), uint64(shares * PX_ONE), CoreActions.TIF_IOC, 0)
        );
        emit OrderSent(isBuy, uint64(px), uint64(shares));
    }

    function _orderDone() internal view returns (bool) {
        return block.timestamp >= sentAt + FILL_WAIT_SECS && reader.l1Block() >= sentL1 + FILL_WAIT_L1;
    }

    function _afterOrder() internal {
        if (!_orderDone()) revert Busy();
        _measureAndReturn();
    }

    /// Measure the fill from balances, mint or burn what filled, return the rest, and start
    /// bringing the USDC to HyperEVM.
    function _measureAndReturn() internal {
        uint256 sharesNow = reader.outcomeShares(address(this), encoding);
        uint256 usdc8 = reader.spotUsdc(address(this));
        uint256 n = batchIds.length;
        uint256 total = batchTotal;
        if (batchIsBuy) {
            uint256 gotUnits = sharesNow > coreSharesBase ? (sharesNow - coreSharesBase) * UNITS_PER_WEI : 0;
            uint256 spent8 = coreUsdcBase > usdc8 ? coreUsdcBase - usdc8 : 0;
            uint256 spent = (spent8 + USDC_TO_CORE - 1) / USDC_TO_CORE;
            if (spent > total) spent = total;
            batchUsd = spent;
            batchUnits = gotUnits;
            uint256 leftUnits = gotUnits;
            for (uint256 i; i < n; i++) {
                uint256 a = batchAmts[i];
                uint256 u = i + 1 == n ? leftUnits : (total == 0 ? 0 : gotUnits * a / total);
                if (u > leftUnits) u = leftUnits;
                leftUnits -= u;
                if (u != 0) _mint(requests[batchIds[i]].owner, u);
            }
            emit Filled(true, gotUnits, spent);
            _sendOut(total - spent);
        } else {
            uint256 soldUnits = coreSharesBase > sharesNow ? (coreSharesBase - sharesNow) * UNITS_PER_WEI : 0;
            if (soldUnits > total) soldUnits = total;
            uint256 got = usdc8 > coreUsdcBase ? (usdc8 - coreUsdcBase) / USDC_TO_CORE : 0;
            batchUsd = got;
            batchUnits = soldUnits;
            uint256 left = soldUnits;
            for (uint256 i; i < n; i++) {
                uint256 a = batchAmts[i];
                uint256 u = i + 1 == n ? left : soldUnits * a / total;
                if (u > left) u = left;
                left -= u;
                batchAmts[i] = u; // from here on: what this seller sold
                if (a > u) _transfer(address(this), requests[batchIds[i]].owner, a - u);
            }
            if (soldUnits != 0) _burn(address(this), soldUnits);
            emit Filled(false, soldUnits, got);
            _sendOut(got);
        }
    }

    // ------------------------------------------------------------ bridge out
    function _sendOut(uint256 usd) internal {
        outUsd = usd;
        if (usd == 0) {
            _finishBatch();
            return;
        }
        outDebitBase = reader.spotUsdc(address(this));
        sentAt = block.timestamp;
        phase = Phase.BRIDGE_OUT;
        coreWriter.sendRawAction(
            CoreActions.sendUsdc(CoreActions.USDC_SYSTEM_ADDRESS, CoreActions.SPOT_DEX, CoreActions.SPOT_DEX, usd)
        );
        emit BridgedOut(usd);
    }

    function _bridgeOutLanded() internal view returns (bool) {
        return usdc.balanceOf(address(this)) >= evmBooked + outUsd;
    }

    /// Core dropped the send (a failed CoreWriter action doesn't revert): nothing left spot.
    function _bridgeOutDropped() internal view returns (bool) {
        return block.timestamp >= sentAt + LANDING_GRACE
            && reader.spotUsdc(address(this)) + outUsd * USDC_TO_CORE > outDebitBase;
    }

    function _afterBridgeOut() internal {
        if (_bridgeOutLanded()) {
            evmBooked += outUsd;
            _finishBatch();
        } else if (_bridgeOutDropped()) {
            uint256 usd = outUsd;
            outUsd = 0;
            _sendOut(usd); // try again
        } else if (block.timestamp >= sentAt + STUCK_AFTER) {
            // Debited on Core and still not here: pay out what arrived, so the queue and
            // settlement don't wait forever on it.
            uint256 bal = usdc.balanceOf(address(this));
            uint256 arrived = bal > evmBooked ? bal - evmBooked : 0;
            if (arrived < outUsd) {
                emit BridgeLost(false, outUsd - arrived);
                outUsd = arrived;
            }
            evmBooked += outUsd;
            _finishBatch();
        } else {
            revert Busy();
        }
    }

    /// Pay out the batch: buyers get back what wasn't spent, sellers get their proceeds.
    function _finishBatch() internal {
        uint256 n = batchIds.length;
        if (settling) {
            settling = false;
            settled = true;
            uint256 supply = totalSupply();
            settlementPool = outUsd;
            payoutPerUnitWad = supply == 0 ? 0 : outUsd * 1e18 / supply;
            emit SettlementFinalized(outUsd, supply);
        } else if (batchIsBuy) {
            uint256 total = batchTotal;
            uint256 spent = batchUsd;
            uint256 fees;
            for (uint256 i; i < n; i++) {
                Request storage r = requests[batchIds[i]];
                uint256 s = total == 0 ? 0 : (spent * batchAmts[i] + total - 1) / total;
                uint256 fee = _feeUp(s);
                uint256 held = r.amount; // the whole request was committed
                uint256 back = held > s + fee ? held - s - fee : 0;
                if (s + fee > held) fee = held > s ? held - s : 0;
                fees += fee;
                uint256 units = total == 0 ? 0 : batchUnits * batchAmts[i] / total;
                emit Minted(batchIds[i], r.owner, units, s, fee);
                r.amount = 0;
                r.state = ReqState.DONE;
                _payUsd(r.owner, back);
            }
            _payUsd(treasury, fees);
        } else {
            uint256 sold = batchUnits;
            uint256 got = outUsd;
            uint256 fees;
            uint256 left = got;
            for (uint256 i; i < n; i++) {
                Request storage r = requests[batchIds[i]];
                uint256 u = batchAmts[i];
                uint256 p = i + 1 == n ? left : (sold == 0 ? 0 : got * u / sold);
                if (p > left) p = left;
                left -= p;
                uint256 fee = _feeUp(p);
                if (fee > p) fee = p;
                fees += fee;
                r.amount = 0;
                r.state = ReqState.DONE;
                _payUsd(r.owner, p - fee);
                emit Redeemed(batchIds[i], r.owner, u, p, fee);
            }
            _payUsd(treasury, fees);
        }
        delete batchIds;
        delete batchAmts;
        batchTotal = 0;
        batchFeeReserve = 0;
        outUsd = 0;
        phase = Phase.IDLE;
    }

    // ------------------------------------------------------------ settlement
    /// Once HyperCore has settled this outcome and the shares are gone, return every open request,
    /// measure what landed and bring it to HyperEVM. Anyone may call it.
    function finalizeSettlement() external nonReentrant {
        if (settled || settling) revert AlreadySettled();
        if (phase != Phase.IDLE) revert Busy();
        (uint8 s,) = reader.outcomeStatus(outcome);
        if (s < STATUS_SETTLED || block.timestamp < settleTime || _sharesLeft()) revert NotSettled();
        uint256 n = requests.length;
        for (uint256 i = head; i < n; i++) {
            Request storage r = requests[i];
            if (r.state == ReqState.OPEN) {
                uint256 amt = r.amount;
                _close(r);
                emit Returned(i, r.owner, amt);
            }
        }
        head = n;
        settling = true;
        batchIsBuy = false;
        uint256 pool = reader.spotUsdc(address(this)) / USDC_TO_CORE;
        _sendOut(pool); // with 0 it finishes at once
    }

    /// Once an outcome has settled, HyperCore removes its shares and spotBalance reverts for them
    /// (measured on testnet 22 Dec 2026). Shares still readable and above 0 mean not paid yet.
    function _sharesLeft() internal view returns (bool) {
        try reader.outcomeShares(address(this), encoding) returns (uint256 w) {
            return w != 0;
        } catch {
            return false;
        }
    }

    /// After settlement: burn tokens for their fixed share of the USDC HyperCore paid. No fee,
    /// no deadline.
    function redeemSettled(uint256 units) external nonReentrant returns (uint256 usd) {
        if (!settled) revert NotSettled();
        if (units == 0) revert BadAmount();
        usd = units * payoutPerUnitWad / 1e18;
        _burn(msg.sender, units);
        if (usd > settlementPool) usd = settlementPool;
        settlementPool -= usd;
        _payUsd(msg.sender, usd);
        emit RedeemedSettled(msg.sender, units, usd);
    }

    // ----------------------------------------------------------------- views
    /// Price of one whole token for a basket or the app: the best bid before settlement (what the
    /// share sells for), the fixed payout after. ok is false while settling, or unless the book
    /// has both sides within 5 cents: a lone bid can be moved by one order (audit 23 Dec: a bid
    /// pushed 0.01 -> 0.89 marked the token at 0.89), and an ask beside it makes that a price
    /// someone can sell into.
    function priceChecked() external view returns (uint256 usdWad, bool ok) {
        // USDC units per token unit, both 6 decimals, so the wad is also dollars per whole token
        if (settled) return (payoutPerUnitWad, true);
        if (settling) return (0, false);
        try reader.outcomeBbo(encoding) returns (uint64 bid, uint64 ask) {
            return (uint256(bid) * 1e10, bid != 0 && ask > bid && ask - bid <= MAX_SPREAD_PX);
        } catch {
            return (0, false);
        }
    }

    function requestCount() external view returns (uint256) {
        return requests.length;
    }

    function batch() external view returns (uint256[] memory ids, uint256[] memory amts) {
        return (batchIds, batchAmts);
    }
}
