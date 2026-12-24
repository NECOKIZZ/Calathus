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

contract MockSpotInfoPrecompile {
    struct SpotInfo {
        string name;
        uint64[2] tokens;
    }

    fallback() external {
        uint64 spot = abi.decode(msg.data, (uint64));
        // Live mainnet spotInfo(702): name "@702", tokens [845 (NVDAX), 0 (USDC)].
        // Any other pair names a different base, so a wrong pair index mismatches.
        SpotInfo memory info =
            spot == 702 ? SpotInfo("@702", [uint64(845), uint64(0)]) : SpotInfo("@703", [uint64(999), uint64(0)]);
        bytes memory out = abi.encode(info);
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

contract MockTokenInfoPrecompile {
    struct TokenInfo {
        string name;
        uint64[] spots;
        uint64 deployerTradingFeeShare;
        address deployer;
        address evmContract;
        uint8 szDecimals;
        uint8 weiDecimals;
        int8 evmExtraWeiDecimals;
    }

    fallback() external {
        uint64 token = abi.decode(msg.data, (uint64));
        TokenInfo memory info;
        if (token == 845) {
            // NVDAX as measured on mainnet: szDecimals 2, weiDecimals 8.
            uint64[] memory spots = new uint64[](1);
            spots[0] = 702;
            info = TokenInfo(
                "NVDAX",
                spots,
                100_000,
                0xE2810Af447C12C787ce02e60587C248529344b8A,
                0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5,
                2,
                8,
                10
            );
        } else if (token == 0) {
            uint64[] memory spots = new uint64[](0);
            info = TokenInfo(
                "USDC", spots, 0, address(0), 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24, 8, 8, -2
            );
        } else {
            uint64[] memory spots = new uint64[](1);
            spots[0] = 703;
            info = TokenInfo("OTHER", spots, 0, address(0), address(0), 2, 8, 0);
        }
        bytes memory out = abi.encode(info);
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

/// @notice oraclePx as measured on Elysium testnet 99801, 24 Dec 2026: index 0 is SOL
/// (szDecimals 2), raw 603,750 at the assumed 6 - szDecimals = 4 decimals = $60.3750.
contract MockOraclePxPrecompile {
    fallback() external {
        bytes memory out = abi.encode(uint64(603_750));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice bbo book around MockSpotPxPrecompile's $141.490000, so price-adapter tests get a
/// tight two-sided book. Synthetic, not a measured book: the measured 99801 spot book for
/// pair 0 (PURR/USDC) was bid 453,420,000 / ask 457,950,000 raw.
contract MockBboPrecompile {
    fallback() external {
        bytes memory out = abi.encode(uint64(141_400_000), uint64(141_580_000));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice perpAssetInfo(0) as measured on Elysium testnet 99801, 24 Dec 2026: SOL,
/// marginTableId 10, szDecimals 2, maxLeverage 10, not only-isolated.
contract MockSolPerpAssetInfoPrecompile {
    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    fallback() external {
        bytes memory out = abi.encode(PerpAssetInfo("SOL", 10, 2, 10, false));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice Elysium's clock and pin oracle at 0xE15 (status()), per the EL1Read contract specs:
/// (uint8 status, uint8 reason, uint64 since, uint64 coreHeight, uint64 coreTimeMs,
/// uint64 blocksSincePin, uint64 coreAgeMs, uint64 epoch). LIVE, pinned 2 seconds ago.
contract MockClockPrecompile {
    fallback() external {
        uint64 nowMs = uint64(block.timestamp) * 1000;
        bytes memory out = abi.encode(
            uint8(0), uint8(0), uint64(0), uint64(826_044_463), nowMs - 2000, uint64(3), uint64(2000), uint64(1)
        );
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice The same clock reporting DOWN with a pin ten minutes old.
contract MockClockDownPrecompile {
    fallback() external {
        uint64 nowMs = uint64(block.timestamp) * 1000;
        bytes memory out = abi.encode(
            uint8(2), uint8(1), uint64(0), uint64(826_000_000), nowMs - 600_000, uint64(6000), uint64(600_000), uint64(1)
        );
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}
