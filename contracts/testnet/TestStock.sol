// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TestStock: a stand-in stock token for HyperEVM testnet (TESTNET ONLY).
/// @notice Hyperliquid's testnet has perps for most stocks but no spot stock tokens to put in a
/// basket (TSLAX is the only one, and nobody trades it). A TestStock is an ordinary 18-decimal
/// ERC20 that only its minters (its TestPool) can mint and burn, so its supply is whatever was
/// bought through the pool. It has no value and is never deployed on mainnet.
contract TestStock is ERC20, Ownable {
    mapping(address => bool) public minter;

    event MinterSet(address indexed minter, bool on);

    error NotMinter();

    constructor(string memory name_, string memory symbol_, address owner_) ERC20(name_, symbol_) Ownable(owner_) {}

    function setMinter(address who, bool on) external onlyOwner {
        minter[who] = on;
        emit MinterSet(who, on);
    }

    function mint(address to, uint256 amount) external {
        if (!minter[msg.sender]) revert NotMinter();
        _mint(to, amount);
    }

    /// A minter burns only its own balance (the pool burns what it bought back).
    function burn(uint256 amount) external {
        if (!minter[msg.sender]) revert NotMinter();
        _burn(msg.sender, amount);
    }
}
