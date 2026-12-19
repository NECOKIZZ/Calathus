// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IElysiumAccountReader} from "../interfaces/IElysiumAccountReader.sol";
import {IHyperCoreAccountReader} from "../interfaces/IHyperCoreAccountReader.sol";

/// @title ElysiumAccountReaderStub: placeholder until Kinetiq's EL1Read precompile serves data.
///
/// Checked on chain 19 Dec 2026: the ArbOS precompile upgrade activated on Elysium testnet
/// (99801) on 17 Dec 2026, but market-data reads still revert EL1ReadUnavailable(2) (only
/// l1BlockNumber answers), mainnet (99901) has no precompile at all, and no EL1Read address
/// or ABI is published. Do not invent one. The day it goes live, this file is replaced by a
/// real adapter behind the same interface: a one-file swap (see config/README.md). Until
/// then every read reverts, so nothing can silently price off a stub.
contract ElysiumAccountReaderStub is IElysiumAccountReader {
    uint256 public immutable elysiumChainId; // 99801 testnet or 99901 mainnet

    error BadChainId(uint256 chainId);
    error ElysiumPrecompileNotLive();

    constructor(uint256 elysiumChainId_) {
        if (elysiumChainId_ != 99_801 && elysiumChainId_ != 99_901) revert BadChainId(elysiumChainId_);
        elysiumChainId = elysiumChainId_;
    }

    function isLive() external pure returns (bool) {
        return false;
    }

    function accountState(address, uint32, uint32)
        external
        pure
        returns (IHyperCoreAccountReader.AccountState memory)
    {
        revert ElysiumPrecompileNotLive();
    }

    function coreUserExists(address) external pure returns (bool) {
        revert ElysiumPrecompileNotLive();
    }
}
