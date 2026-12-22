// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IOutcomeReader} from "../interfaces/IOutcomeReader.sol";

/// @title HyperEvmOutcomeReader: IOutcomeReader over HyperEVM's L1Read precompiles.
/// @notice Every read was checked by eth_call on HyperEVM testnet (22 Dec 2026) against the
/// info API for the same account and book; see docs/HIP4.md for the numbers.
contract HyperEvmOutcomeReader is IOutcomeReader {
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address internal constant L1_BLOCK_NUMBER = 0x0000000000000000000000000000000000000809;
    address internal constant BBO = 0x000000000000000000000000000000000000080e;
    address internal constant OUTCOME_STATUS = 0x0000000000000000000000000000000000000814;
    uint64 internal constant OUTCOME_ASSET_OFFSET = 100_000_000;

    error PrecompileFailed(address precompile);

    function outcomeShares(address account, uint32 encoding) external view returns (uint256 wei_) {
        (uint64 total,,) = abi.decode(
            _read(SPOT_BALANCE, abi.encode(account, OUTCOME_ASSET_OFFSET + encoding)), (uint64, uint64, uint64)
        );
        return total;
    }

    function spotUsdc(address account) external view returns (uint256 wei8) {
        (uint64 total,,) = abi.decode(_read(SPOT_BALANCE, abi.encode(account, uint64(0))), (uint64, uint64, uint64));
        return total;
    }

    function outcomeBbo(uint32 encoding) external view returns (uint64 bid, uint64 ask) {
        (bid, ask) = abi.decode(_read(BBO, abi.encode(uint32(OUTCOME_ASSET_OFFSET + encoding))), (uint64, uint64));
    }

    function outcomeStatus(uint32 outcome) external view returns (uint8 status, uint32 question) {
        (uint256 s,, uint256 q) = abi.decode(_read(OUTCOME_STATUS, abi.encode(outcome)), (uint256, uint256, uint256));
        status = s > type(uint8).max ? type(uint8).max : uint8(s);
        question = uint32(q);
    }

    function l1Block() external view returns (uint64) {
        return abi.decode(_read(L1_BLOCK_NUMBER, ""), (uint64));
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok || out.length == 0) revert PrecompileFailed(precompile);
    }
}
