// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Stands in for Arbitrum's ArbSys precompile (0x…64) on a local fork, which can't run precompiles.
/// Robinhood Chain is an Arbitrum Orbit chain and Aerodrome's pools there read arbBlockNumber().
contract MockArbSys {
    function arbBlockNumber() external view returns (uint256) {
        return block.number;
    }

    function arbChainID() external view returns (uint256) {
        return block.chainid;
    }
}
