// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICoreWriter} from "./ICoreWriter.sol";

/// @notice Kept only so old imports fail loudly at the type level rather than
/// silently: there is no adapter in the order path any more. The token calls
/// ICoreWriter itself so the position lands in the token's own account.
interface ICoreWriterAdapter is ICoreWriter {}
