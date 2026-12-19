// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICoreWriter, CoreWriterActions} from "../interfaces/ICoreWriter.sol";

/// @notice Stands in for the CoreWriter precompile/system account in tests.
/// Records who called it (must be the token itself), every order's cloid, delta
/// and price limit, and holds USDC that was sent EVM-to-Core so a test can
/// release it back to simulate a Core-to-EVM arrival seconds later.
contract MockCoreWriter is ICoreWriter {
    using SafeERC20 for IERC20;

    int256 public netDelta;
    uint256 public calls;
    bool public broken;
    address public lastCaller;
    uint128 public lastCloid;
    int256 public lastDelta;
    uint256 public lastPriceLimit;
    uint256 public totalToCore;
    uint256 public totalFromCore;

    function setBroken(bool b) external {
        broken = b;
    }

    function sendRawAction(bytes calldata action) external {
        require(!broken, "writer down");
        (uint8 kind, uint128 cloid, , int256 delta, uint256 priceLimit, uint256 usd) =
            CoreWriterActions.decode(action);
        lastCaller = msg.sender;
        calls++;
        if (kind == CoreWriterActions.ORDER) {
            lastCloid = cloid;
            lastDelta = delta;
            lastPriceLimit = priceLimit;
            netDelta += delta;
        } else if (kind == CoreWriterActions.USD_TO_CORE) {
            totalToCore += usd;
        } else if (kind == CoreWriterActions.USD_FROM_CORE) {
            totalFromCore += usd;
        }
    }

    /// Simulate USDC arriving back on the EVM side after a withdrawal action.
    function releaseUsd(address usdc, address to, uint256 amount) external {
        IERC20(usdc).safeTransfer(to, amount);
    }
}
