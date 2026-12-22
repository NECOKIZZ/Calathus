// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockStock} from "./MockStock.sol";

/// Test outcome token with OutcomeVault's settlement surface: `settled`, `payoutPerUnitWad`, `usdc`
/// and `redeemSettled`, which burns the caller's tokens for USDC it holds.
contract MockSettledOutcome is MockStock {
    IERC20 public immutable usdc;
    bool public settled;
    uint256 public payoutPerUnitWad;

    constructor(string memory name_, string memory symbol_, IERC20 usdc_) MockStock(name_, symbol_, 6) {
        usdc = usdc_;
    }

    function settle(uint256 payoutWad) external {
        settled = true;
        payoutPerUnitWad = payoutWad;
    }

    function redeemSettled(uint256 units) external returns (uint256 usd) {
        require(settled, "not settled");
        usd = units * payoutPerUnitWad / 1e18;
        _burn(msg.sender, units);
        if (usd > 0) usdc.transfer(msg.sender, usd);
    }
}
