// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICoreWriter, ICoreDepositWallet, CoreActions} from "../interfaces/ICoreWriter.sol";
import {IOutcomeReader} from "../interfaces/IOutcomeReader.sol";

/// @notice Test stand-in for HyperCore as HIP-4 outcome vaults see it: CoreWriter, Circle's
/// CoreDepositWallet and the outcome reads, with real balances in HyperCore's own units (USDC 8
/// decimals, shares 1e5 wei each, prices 8 decimals). It decodes the real CoreWriter bytes, so the
/// vault is tested against what it will send. Like HyperCore: a deposit shows on Core only after
/// `advance`, a send to HyperEVM arrives only after `advance`, orders run only after `advance`
/// (CoreWriter actions are delayed), and an action that can't be done fails silently.
/// The book is one price level per side with a size, like a thin HIP-4 book.
contract MockOutcomeCore is ICoreWriter, ICoreDepositWallet, IOutcomeReader {
    using SafeERC20 for IERC20;

    uint256 internal constant WEI_PER_SHARE = 1e5;
    uint256 internal constant PX_ONE = 1e8;

    IERC20 public immutable usdc;
    uint64 public l1;
    uint256 public closeFeeBps = 7; // taker fee on a sale (fees are only charged on close)
    uint256 public depositFee8; // what Core keeps from a deposit that opens an account

    mapping(address => uint256) public usdc8;
    mapping(address => mapping(uint32 => uint256)) public sharesWei;
    mapping(address => bool) public exists;

    struct Book {
        uint64 bid;
        uint64 ask;
        uint256 bidShares;
        uint256 askShares;
    }

    mapping(uint32 => Book) public books; // by encoding
    mapping(uint32 => uint8) public status; // by outcome
    mapping(uint32 => bool) public paidOut; // settled and paid: the shares no longer exist

    struct Pending {
        address account;
        bytes data;
    }

    Pending[] internal queue; // CoreWriter actions waiting for the next L1 block
    struct Deposit {
        address account;
        uint256 amount8;
    }

    Deposit[] internal deposits;
    struct Out {
        address account;
        uint256 usd;
    }

    Out[] internal outs;

    bool public holdDeposits; // a slow or lost bridge
    bool public dropSends; // Core drops sends to HyperEVM
    bool public holdOuts; // a send to HyperEVM debited on Core but not arriving
    bool public dropOrders; // Core drops orders
    uint256 public failed;
    bytes public lastOrder;

    constructor(address usdc_) {
        usdc = IERC20(usdc_);
        l1 = 1;
    }

    // ------------------------------------------------------------------ controls
    function setBook(uint32 enc, uint64 bid, uint256 bidShares, uint64 ask, uint256 askShares) external {
        books[enc] = Book(bid, ask, bidShares, askShares);
    }

    function setStatus(uint32 outcome_, uint8 s) external {
        status[outcome_] = s;
    }

    function setHoldDeposits(bool h) external {
        holdDeposits = h;
    }

    function setHoldOuts(bool h) external {
        holdOuts = h;
    }

    function setDropSends(bool d) external {
        dropSends = d;
    }

    function setDropOrders(bool d) external {
        dropOrders = d;
    }

    function setDepositFee8(uint256 f) external {
        depositFee8 = f;
    }

    function setCloseFeeBps(uint256 f) external {
        closeFeeBps = f;
    }

    function giftUsdc(address a, uint256 amount8) external {
        usdc8[a] += amount8;
    }

    /// HyperCore settles outcome `outcome_`: side 0 pays `fraction8` per share (8 decimals), side 1
    /// pays the rest, and the shares disappear.
    function settle(uint32 outcome_, address[] calldata holders, uint64 fraction8) external {
        status[outcome_] = 2;
        paidOut[outcome_] = true;
        for (uint256 i; i < holders.length; i++) {
            for (uint8 s; s < 2; s++) {
                uint32 enc = outcome_ * 10 + s;
                uint256 w = sharesWei[holders[i]][enc];
                if (w == 0) continue;
                uint256 per8 = s == 0 ? fraction8 : PX_ONE - fraction8;
                // w / 1e5 shares, each paying per8 (8 decimals of USDC)
                usdc8[holders[i]] += w * per8 / WEI_PER_SHARE;
                sharesWei[holders[i]][enc] = 0;
            }
        }
    }

    /// Next L1 block(s): run queued actions, land deposits and sends.
    function advance(uint64 blocks) public {
        l1 += blocks;
        if (!holdDeposits) {
            for (uint256 i; i < deposits.length; i++) {
                Deposit memory d = deposits[i];
                uint256 amt = d.amount8;
                if (!exists[d.account]) {
                    exists[d.account] = true;
                    amt = amt > depositFee8 ? amt - depositFee8 : 0;
                }
                usdc8[d.account] += amt;
            }
            delete deposits;
        }
        for (uint256 i; i < queue.length; i++) {
            _run(queue[i].account, queue[i].data);
        }
        delete queue;
        if (!holdOuts) {
            for (uint256 i; i < outs.length; i++) {
                usdc.safeTransfer(outs[i].account, outs[i].usd);
            }
            delete outs;
        }
    }

    // ------------------------------------------------------------------- deposit
    function deposit(uint256 amount, uint32 destinationDex) external {
        require(destinationDex == type(uint32).max, "spot only");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        deposits.push(Deposit(msg.sender, amount * 100));
    }

    // ----------------------------------------------------------------- corewriter
    function sendRawAction(bytes calldata data) external {
        require(data.length >= 4 && uint8(data[0]) == 1, "bad version");
        queue.push(Pending(msg.sender, data));
    }

    function _run(address account, bytes memory data) internal {
        uint24 id = uint24(bytes3(_slice(data, 1, 3)));
        bytes memory args = _slice(data, 4, data.length - 4);
        if (id == CoreActions.LIMIT_ORDER) {
            lastOrder = data;
            if (dropOrders) {
                failed++;
                return;
            }
            (uint32 asset, bool isBuy, uint64 px, uint64 sz,, uint8 tif,) =
                abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
            require(tif == CoreActions.TIF_IOC, "mock: IOC only");
            require(px % 1000 == 0 && sz % PX_ONE == 0, "mock: tick or lot");
            _ioc(account, uint32(asset - 100_000_000), isBuy, px, sz / PX_ONE);
        } else if (id == CoreActions.SEND_ASSET) {
            (address dest, address sub, uint32 srcDex, uint32 dstDex, uint64 token, uint64 amountWei) =
                abi.decode(args, (address, address, uint32, uint32, uint64, uint64));
            if (
                dropSends || dest != CoreActions.USDC_SYSTEM_ADDRESS || sub != address(0) || token != 0
                    || srcDex != type(uint32).max || dstDex != type(uint32).max || amountWei > usdc8[account]
                    || amountWei % 100 != 0
            ) {
                failed++;
                return;
            }
            usdc8[account] -= amountWei;
            outs.push(Out(account, amountWei / 100));
        } else {
            failed++;
        }
    }

    function _ioc(address account, uint32 enc, bool isBuy, uint64 px, uint256 shares) internal {
        Book storage b = books[enc];
        if (status[enc / 10] != 1) {
            failed++;
            return;
        }
        if (isBuy) {
            if (b.ask == 0 || b.ask > px) return; // no cross: IOC cancels
            uint256 n = shares < b.askShares ? shares : b.askShares;
            uint256 cost8 = n * b.ask;
            if (cost8 > usdc8[account]) {
                n = usdc8[account] / b.ask;
                cost8 = n * b.ask;
            }
            b.askShares -= n;
            usdc8[account] -= cost8;
            sharesWei[account][enc] += n * WEI_PER_SHARE;
        } else {
            if (b.bid == 0 || b.bid < px) return;
            uint256 have = sharesWei[account][enc] / WEI_PER_SHARE;
            uint256 n = shares < b.bidShares ? shares : b.bidShares;
            if (n > have) n = have;
            uint256 got8 = n * b.bid;
            got8 -= got8 * closeFeeBps / 10_000;
            b.bidShares -= n;
            sharesWei[account][enc] -= n * WEI_PER_SHARE;
            usdc8[account] += got8;
        }
    }

    function _slice(bytes memory d, uint256 start, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; i++) out[i] = d[start + i];
    }

    // ---------------------------------------------------------------------- reads
    function outcomeShares(address account, uint32 enc) external view returns (uint256) {
        require(!paidOut[enc / 10], "settled: shares gone"); // like spotBalance on testnet
        return sharesWei[account][enc];
    }

    function spotUsdc(address account) external view returns (uint256) {
        return usdc8[account];
    }

    function outcomeBbo(uint32 enc) external view returns (uint64 bid, uint64 ask) {
        require(status[enc / 10] < 2, "settled");
        Book memory b = books[enc];
        return (b.bidShares == 0 ? 0 : b.bid, b.askShares == 0 ? 0 : b.ask);
    }

    function outcomeStatus(uint32 outcome_) external view returns (uint8, uint32) {
        return (status[outcome_], type(uint32).max);
    }

    function l1Block() external view returns (uint64) {
        return l1;
    }
}
