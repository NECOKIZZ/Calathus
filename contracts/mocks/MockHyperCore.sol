// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICoreWriter, ICoreDepositWallet, CoreActions} from "../interfaces/ICoreWriter.sol";
import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";

/// @notice Test stand-in for HyperCore as one inverse token sees it: the CoreWriter,
/// Circle's CoreDepositWallet and the account reads, in one contract with real
/// balances. It decodes the real CoreWriter encoding (version byte, uint24 action id,
/// abi-encoded args, as in hyper-evm-lib) so the token is tested against the bytes it
/// will send on mainnet. Like HyperCore, a deposit becomes visible on Core only in the
/// next L1 block, a Core-to-EVM send arrives on the EVM side only in the next block,
/// and an action that cannot be done fails silently (it is recorded in `failedActions`).
/// Agents trade with `agentTrade`, which stands for an order the API wallet signs on Core.
contract MockHyperCore is ICoreWriter, ICoreDepositWallet, IHyperCoreAccountReader {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    address public account; // the inverse token
    uint32 public perpDex;

    uint256 public spotUsdc; // 6 decimals
    uint256 public perpCollateral; // 6 decimals
    int256 public size; // stock units, 1e18; negative = short
    int256 public costNotional; // USDC 6 decimals, signed like size
    uint256 public markPx; // 1e18
    uint256 public spotPx; // 1e18
    uint64 public coreTime;
    uint64 public l1Block = 1;

    uint256 public pendingToCore;
    uint64 public pendingToCoreBlock;
    uint256 public pendingToEvm;

    bool public holdTransfers; // a slow bridge: in-flight transfers wait until released
    bool public holdSendDebit; // Core has not run the send yet: spot not debited
    bool public dropSendAsset; // Core silently drops the send
    uint256 public pendingSendDebit;
    bool public broken;
    bool public exists;
    uint256 public failedActions;
    uint256 public actions;
    uint24 public lastActionId;
    bytes public lastAction;
    mapping(string => address) public agentByName;
    mapping(address => bool) public isAgent;

    constructor(address usdc_, uint32 perpDex_) {
        usdc = IERC20(usdc_);
        perpDex = perpDex_;
        coreTime = uint64(block.timestamp);
        markPx = 100e18;
        spotPx = 100e18;
    }

    // ------------------------------------------------------------------ controls
    function setAccount(address a) external {
        account = a;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    function setExists(bool e) external {
        exists = e;
    }

    function setPrices(uint256 mark, uint256 spot) external {
        markPx = mark;
        spotPx = spot;
    }

    function setCoreTime(uint64 t) external {
        coreTime = t;
    }

    /// Funding or fees paid (negative) or received (positive) on the perp account.
    function applyFunding(int256 usd) external {
        if (usd >= 0) perpCollateral += uint256(usd);
        else perpCollateral -= uint256(-usd);
    }

    function setHoldTransfers(bool h) external {
        holdTransfers = h;
    }

    function setHoldSendDebit(bool h) external {
        holdSendDebit = h;
    }

    function setDropSendAsset(bool d) external {
        dropSendAsset = d;
    }

    /// Someone sends USDC to the account on Core (a gift; nothing the token asked for).
    function giftSpot(uint256 usd) external {
        spotUsdc += usd;
    }

    /// Next L1 block: settle in-flight transfers and refresh the read time.
    function advance(uint64 blocks) public {
        l1Block += blocks;
        coreTime = uint64(block.timestamp);
        if (holdTransfers) return;
        if (pendingToCore != 0 && l1Block > pendingToCoreBlock) {
            spotUsdc += pendingToCore;
            pendingToCore = 0;
        }
        if (pendingSendDebit != 0 && !holdSendDebit) {
            spotUsdc -= pendingSendDebit;
            pendingToEvm += pendingSendDebit;
            pendingSendDebit = 0;
        }
        if (pendingToEvm != 0) {
            uint256 amt = pendingToEvm;
            pendingToEvm = 0;
            usdc.safeTransfer(account, amt);
        }
    }

    function advance() external {
        advance(1);
    }

    /// An order signed by an approved API wallet, filled at the mark. Only agents.
    function agentTrade(int256 deltaSize) external {
        require(isAgent[msg.sender], "not an agent");
        size += deltaSize;
        costNotional += deltaSize * int256(markPx) / 1e30;
    }

    /// Short (negative) or long notional change in USD (6 dec), at the mark.
    function agentTradeUsd(int256 deltaUsd) external {
        require(isAgent[msg.sender], "not an agent");
        int256 deltaSize = deltaUsd * 1e30 / int256(markPx);
        size += deltaSize;
        costNotional += deltaSize * int256(markPx) / 1e30;
    }

    // ------------------------------------------------------------------- deposit
    function deposit(uint256 amount, uint32 destinationDex) external {
        require(msg.sender == account, "only account");
        require(destinationDex == type(uint32).max, "spot only in mock");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        pendingToCore += amount;
        pendingToCoreBlock = l1Block;
        exists = true;
    }

    // ----------------------------------------------------------------- corewriter
    function sendRawAction(bytes calldata data) external {
        require(!broken, "writer down");
        require(msg.sender == account, "only account");
        require(data.length >= 4 && uint8(data[0]) == 1, "bad version");
        uint24 id = uint24(bytes3(data[1:4]));
        actions++;
        lastActionId = id;
        lastAction = data;
        bytes calldata args = data[4:];
        if (id == CoreActions.ADD_API_WALLET) {
            (address wallet, string memory name) = abi.decode(args, (address, string));
            address old = agentByName[name];
            if (old != address(0)) isAgent[old] = false;
            agentByName[name] = wallet;
            if (wallet != address(0)) isAgent[wallet] = true;
        } else if (id == CoreActions.SEND_ASSET) {
            (address dest, address sub, uint32 srcDex, uint32 dstDex, uint64 token, uint64 amountWei) =
                abi.decode(args, (address, address, uint32, uint32, uint64, uint64));
            require(sub == address(0) && token == 0, "usdc only");
            require(amountWei % 100 == 0, "wei not scaled");
            uint256 amt = amountWei / 100;
            if (dest == CoreActions.USDC_SYSTEM_ADDRESS) {
                if (srcDex != type(uint32).max || dstDex != type(uint32).max || amt > spotUsdc || dropSendAsset) {
                    failedActions++;
                    return;
                }
                if (holdSendDebit) {
                    pendingSendDebit += amt;
                    return;
                }
                spotUsdc -= amt;
                pendingToEvm += amt;
            } else if (dest == account && srcDex == type(uint32).max && dstDex == perpDex) {
                if (amt > spotUsdc) {
                    failedActions++;
                    return;
                }
                spotUsdc -= amt;
                perpCollateral += amt;
            } else if (dest == account && srcDex == perpDex && dstDex == type(uint32).max) {
                if (amt > _withdrawable()) {
                    failedActions++;
                    return;
                }
                perpCollateral -= amt;
                spotUsdc += amt;
            } else {
                failedActions++;
            }
        } else {
            failedActions++;
        }
    }

    function _upnl() internal view returns (int256) {
        return size * int256(markPx) / 1e30 - costNotional;
    }

    function _notional() internal view returns (int256) {
        return size * int256(markPx) / 1e30;
    }

    function accountValue() public view returns (int256) {
        return int256(perpCollateral) + _upnl();
    }

    /// Simplified margin: 20% of notional stays locked.
    function _withdrawable() internal view returns (uint256) {
        int256 n = _notional();
        uint256 absN = n < 0 ? uint256(-n) : uint256(n);
        int256 free = accountValue() - int256(absN / 5);
        return free > 0 ? uint256(free) : 0;
    }

    // ---------------------------------------------------------------------- reads
    function accountState(address, uint32, uint32) external view returns (AccountState memory s) {
        require(!broken, "reader down");
        s.signedNotionalUsd = _notional();
        s.perpAccountValueUsd = accountValue();
        s.spotUsdcUsd = spotUsdc;
        s.markPx = markPx;
        s.spotPx = spotPx;
        s.coreTime = coreTime;
        s.l1Block = l1Block;
    }

    function coreUserExists(address) external view returns (bool) {
        return exists;
    }
}
