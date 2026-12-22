// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Test outcome vault with OutcomeVault's request surface (requestMint, requestRedeem, cancel,
/// requests). A test plays the batch with fillMint / fillRedeem.
contract MockOutcomeVaultZap is ERC20 {
    struct Request {
        address owner;
        bool isBuy;
        uint8 state; // 0 open, 1 in batch, 2 done
        uint8 tries;
        uint64 limitPx;
        uint128 amount;
    }

    IERC20 public immutable usdc;
    Request[] public requests;

    constructor(string memory sym, IERC20 usdc_) ERC20(sym, sym) {
        usdc = usdc_;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function requestMint(uint256 usd, uint64 maxPx) external returns (uint256 id) {
        usdc.transferFrom(msg.sender, address(this), usd);
        id = requests.length;
        requests.push(Request(msg.sender, true, 0, 0, maxPx, uint128(usd)));
    }

    function requestRedeem(uint256 units, uint64 minPx) external returns (uint256 id) {
        _transfer(msg.sender, address(this), units);
        id = requests.length;
        requests.push(Request(msg.sender, false, 0, 0, minPx, uint128(units)));
    }

    function cancel(uint256 id) external {
        Request storage r = requests[id];
        require(r.owner == msg.sender && r.state == 0, "NotOpen");
        r.state = 2;
        if (r.isBuy) usdc.transfer(r.owner, r.amount);
        else _transfer(address(this), r.owner, r.amount);
        r.amount = 0;
    }

    function setInBatch(uint256 id) external {
        requests[id].state = 1;
    }

    /// The batch bought `units` for `spent` dollars; the rest of the request's dollars go back.
    function fillMint(uint256 id, uint256 units, uint256 spent) external {
        Request storage r = requests[id];
        r.state = 2;
        if (units != 0) _mint(r.owner, units);
        if (r.amount > spent) usdc.transfer(r.owner, r.amount - spent);
        r.amount = 0;
    }

    /// The batch sold `sold` units for `usd` dollars; unsold units go back.
    function fillRedeem(uint256 id, uint256 sold, uint256 usd) external {
        Request storage r = requests[id];
        r.state = 2;
        _burn(address(this), sold);
        if (r.amount > sold) _transfer(address(this), r.owner, r.amount - sold);
        if (usd != 0) usdc.transfer(r.owner, usd);
        r.amount = 0;
    }
}
