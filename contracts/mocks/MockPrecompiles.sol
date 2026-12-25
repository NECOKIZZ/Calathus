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
        // Index-aware where Elysium testnet measured it (25 Dec 2026): builder index
        // 10000 (test:ABC, szDecimals 0) marks raw 1,005,128; 10001 does not exist
        // there and reverts empty. Every other index keeps the xyz:NVDA fixture
        // (10002 included: that market exists on mainnet, just not on testnet):
        // $141.490 at 6 - szDecimals(3) = 3 decimals.
        uint32 perp = abi.decode(msg.data, (uint32));
        if (perp == 10_001) revert();
        bytes memory out = abi.encode(perp == 10_000 ? uint64(1_005_128) : uint64(141_490));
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

/// @notice oraclePx as measured on Elysium testnet 99801: index 0 is SOL (szDecimals 2),
/// raw 603,750 at 6 - szDecimals = 4 decimals = $60.3750 (24 Dec 2026); builder index
/// 10000 is test:ABC (szDecimals 0), raw 1,000,000 = $1.000000 (25 Dec 2026); 10001 and
/// 10002 do not exist there and revert empty, exactly as measured.
contract MockOraclePxPrecompile {
    fallback() external {
        uint32 perp = abi.decode(msg.data, (uint32));
        if (perp == 10_001 || perp == 10_002) revert();
        bytes memory out = abi.encode(perp == 10_000 ? uint64(1_000_000) : uint64(603_750));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice A builder oracle aligned with the spot fixtures ($141.490 at 3 decimals for
/// index 10000, reverting elsewhere), so adapter tests can run a builder reference
/// check that passes. Synthetic alignment, measured revert shape.
contract MockBuilderOraclePxPrecompile {
    fallback() external {
        uint32 perp = abi.decode(msg.data, (uint32));
        if (perp != 10_000) revert();
        bytes memory out = abi.encode(uint64(141_490));
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice perpAssetInfo(10000) as measured on Elysium testnet 99801, 25 Dec 2026:
/// test:ABC, marginTableId 10, szDecimals 0, maxLeverage 3, not only-isolated.
contract MockTestAbcPerpAssetInfoPrecompile {
    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    fallback() external {
        bytes memory out = abi.encode(PerpAssetInfo("test:ABC", 10, 0, 3, false));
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

/// @notice Elysium's status/pin clock at 0xE15, selector-based per the official spec:
/// status() returns (uint8 status, uint8 reason, uint64 since, uint64 coreHeight,
/// uint64 coreTimeMs, uint64 blocksSincePin, uint64 coreAgeMs, uint64 epoch) and
/// requireLive(maxCoreAgeMs) returns (coreHeight, coreTimeMs) or reverts
/// NotLive(status, coreAgeMs). This one is LIVE with a pin exactly 2,000 ms old, so
/// requireLive(2000) passes and requireLive(1999) reverts.
contract MockClockPrecompile {
    error NotLive(uint8 status, uint64 coreAgeMs);

    fallback() external {
        uint64 nowMs = uint64(block.timestamp) * 1000;
        bytes memory out;
        if (bytes4(msg.data[:4]) == bytes4(keccak256("requireLive(uint64)"))) {
            uint64 maxAge = abi.decode(msg.data[4:], (uint64));
            if (maxAge < 2000) revert NotLive(1, 2000);
            out = abi.encode(uint64(826_044_463), nowMs - 2000);
        } else {
            out = abi.encode(
                uint8(0), uint8(0), uint64(0), uint64(826_044_463), nowMs - 2000, uint64(3), uint64(2000), uint64(1)
            );
        }
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice The same clock LAGGING: pin 10 seconds old, status 1. requireLive(2000)
/// reverts NotLive(1, 10000); a looser bound passes.
contract MockClockLaggingPrecompile {
    error NotLive(uint8 status, uint64 coreAgeMs);

    fallback() external {
        uint64 nowMs = uint64(block.timestamp) * 1000;
        bytes memory out;
        if (bytes4(msg.data[:4]) == bytes4(keccak256("requireLive(uint64)"))) {
            uint64 maxAge = abi.decode(msg.data[4:], (uint64));
            if (maxAge < 10_000) revert NotLive(1, 10_000);
            out = abi.encode(uint64(826_040_000), nowMs - 10_000);
        } else {
            out = abi.encode(
                uint8(1), uint8(2), uint64(0), uint64(826_040_000), nowMs - 10_000, uint64(100), uint64(10_000), uint64(1)
            );
        }
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice The same clock reporting DOWN with a pin ten minutes old: requireLive
/// reverts NotLive(2, 600000) at any bound a caller would sanely pass here.
contract MockClockDownPrecompile {
    error NotLive(uint8 status, uint64 coreAgeMs);

    fallback() external {
        uint64 nowMs = uint64(block.timestamp) * 1000;
        if (bytes4(msg.data[:4]) == bytes4(keccak256("requireLive(uint64)"))) {
            revert NotLive(2, 600_000);
        }
        bytes memory out = abi.encode(
            uint8(2), uint8(1), uint64(0), uint64(826_000_000), nowMs - 600_000, uint64(6000), uint64(600_000), uint64(1)
        );
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}
