// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Etchable stand-ins for HyperEVM's L1Read precompiles, returning the values measured
/// on mainnet 19 Dec 2026 for xyz:NVDA and the short account B (probe-results.md). Each mock
/// answers any calldata (precompiles take raw ABI args, no selector) via fallback, so tests
/// vm.etch the code at the real precompile addresses 0x801..0x813.

contract MockSpotBalancePrecompile {
    fallback() external {
        // (total, hold, entryNtl): 25.737223 USDC at 8 decimals, hold 0.
        bytes memory out = abi.encode(uint64(2_573_722_300), uint64(0), uint64(0));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockMarkPxPrecompile {
    fallback() external {
        // xyz:NVDA mark $141.490 at 6 - szDecimals(3) = 3 decimals.
        bytes memory out = abi.encode(uint64(141_490));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockSpotPxPrecompile {
    fallback() external {
        // NVDAX spot $141.490000 at 8 - szDecimals(2) = 6 decimals.
        bytes memory out = abi.encode(uint64(141_490_000));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockL1BlockNumberPrecompile {
    fallback() external {
        bytes memory out = abi.encode(uint64(1_263_283_127));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockPerpAssetInfoPrecompile {
    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    fallback() external {
        // One dynamic struct, matching the mainnet bytes exactly (leading offset word).
        bytes memory out = abi.encode(PerpAssetInfo("xyz:NVDA", 10, 3, 10, false));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockAccountMarginSummaryPrecompile {
    fallback() external {
        // (accountValue, marginUsed, ntlPos, rawUsd), 6-decimal USD, xyz dex, account B.
        bytes memory out = abi.encode(
            int64(42_482_878_660), uint64(32_707_292_066), uint64(178_669_651_510), int64(193_713_602_190)
        );
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockCoreUserExistsPrecompile {
    fallback() external {
        bytes memory out = abi.encode(true);
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockPosition2Precompile {
    fallback() external {
        // (szi, entryNtl, isolatedRawUsd, leverage, isIsolated): short 83.716 at szDecimals 3.
        bytes memory out = abi.encode(int64(-83_716), uint64(11_837_311_706), int64(0), uint32(7), false);
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice A precompile that always reverts, like markPx(110002) does on mainnet.
contract MockRevertingPrecompile {
    fallback() external {
        revert("PrecompileError");
    }
}

/// @notice A precompile address with no code behind it: staticcall succeeds with empty return.
contract MockEmptyPrecompile {
    fallback() external {
        assembly {
            return(0, 0)
        }
    }
}
