// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreAccountReader} from "./IHyperCoreAccountReader.sol";

/// @notice The Elysium-side twin of IHyperCoreAccountReader: same AccountState shape, so an
/// Elysium basket can read an inverse token's HyperCore account through Kinetiq's EL1Read
/// precompile once it serves data, with no change to the accounting code that consumes it.
/// isLive() lets deploy and monitoring code tell a stub from the real adapter.
interface IElysiumAccountReader {
    function accountState(address user, uint32 perpReadIndex, uint32 perpDexIndex)
        external
        view
        returns (IHyperCoreAccountReader.AccountState memory);

    function coreUserExists(address user) external view returns (bool);

    /// True only when the underlying Elysium precompile actually serves market/account data.
    function isLive() external view returns (bool);
}
