// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Test stock token: can be paused, can block addresses, can take a fee on transfer.
contract MockStock is ERC20 {
    uint8 private immutable _dec;
    bool public paused;
    uint16 public feeBps;
    mapping(address => bool) public blocked;

    constructor(string memory name_, string memory symbol_, uint8 dec_) ERC20(name_, symbol_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// like Robinhood Stock Tokens' adminBurn: the issuer takes tokens out of any address
    function adminBurn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function setPaused(bool p) external {
        paused = p;
    }

    function setBlocked(address who, bool b) external {
        blocked[who] = b;
    }

    function setFeeBps(uint16 f) external {
        feeBps = f;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            require(!paused, "paused");
            require(!blocked[from] && !blocked[to], "blocked");
            uint256 fee = value * feeBps / 10_000;
            if (fee > 0) {
                super._update(from, address(0), fee);
                value -= fee;
            }
        }
        super._update(from, to, value);
    }
}
