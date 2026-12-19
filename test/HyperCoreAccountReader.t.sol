// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {HyperCoreAccountReader} from "../contracts/hypercore/HyperCoreAccountReader.sol";
import {IHyperCoreAccountReader} from "../contracts/interfaces/IHyperCoreAccountReader.sol";
import {
    MockSpotBalancePrecompile,
    MockMarkPxPrecompile,
    MockSpotPxPrecompile,
    MockL1BlockNumberPrecompile,
    MockPerpAssetInfoPrecompile,
    MockAccountMarginSummaryPrecompile,
    MockCoreUserExistsPrecompile,
    MockPosition2Precompile,
    MockRevertingPrecompile,
    MockEmptyPrecompile
} from "../contracts/mocks/MockPrecompiles.sol";

/// Mock precompiles return the mainnet values measured 19 Dec 2026 (probe-results.md):
/// xyz:NVDA read index 10002 / asset id 110002 / dex 1 / szDecimals 3, NVDAX spot pair 702
/// szDecimals 2, short account B.
contract HyperCoreAccountReaderTest is Test {
    address constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address constant L1_BLOCK = 0x0000000000000000000000000000000000000809;
    address constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    address constant MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    address constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;
    address constant POSITION2 = 0x0000000000000000000000000000000000000813;

    address user = 0x6B1c900000426111879C918ECBce6Cfb42542B2B; // probe account B (short)
    HyperCoreAccountReader reader;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(SPOT_BALANCE, address(new MockSpotBalancePrecompile()).code);
        vm.etch(MARK_PX, address(new MockMarkPxPrecompile()).code);
        vm.etch(SPOT_PX, address(new MockSpotPxPrecompile()).code);
        vm.etch(L1_BLOCK, address(new MockL1BlockNumberPrecompile()).code);
        vm.etch(PERP_ASSET_INFO, address(new MockPerpAssetInfoPrecompile()).code);
        vm.etch(MARGIN_SUMMARY, address(new MockAccountMarginSummaryPrecompile()).code);
        vm.etch(CORE_USER_EXISTS, address(new MockCoreUserExistsPrecompile()).code);
        vm.etch(POSITION2, address(new MockPosition2Precompile()).code);
        reader = new HyperCoreAccountReader(10_002, 110_002, 1, 3, 702, 2, "xyz:NVDA");
    }

    function test_account_state_scaling() public view {
        IHyperCoreAccountReader.AccountState memory s = reader.accountState(user, 10_002, 1);
        assertEq(s.markPx, 141.49e18); // raw 141490 at 3 decimals
        assertEq(s.spotPx, 141.49e18); // raw 141490000 at 6 decimals
        assertEq(s.signedNotionalUsd, int256(-83_716) * int256(141_490)); // 6-dec USD, short
        assertEq(s.perpAccountValueUsd, 42_482_878_660); // passthrough, already 6-dec
        assertEq(s.spotUsdcUsd, 25_737_223); // 2573722300 / 100, floored
        assertEq(s.l1Block, 1_263_283_127);
        assertEq(s.coreTime, 1_800_000_000);
    }

    function test_config_getters() public view {
        assertEq(reader.perpReadIndex(), 10_002);
        assertEq(reader.perpAssetId(), 110_002);
        assertEq(reader.perpDexIndex(), 1);
        assertEq(reader.perpSzDecimals(), 3);
        assertEq(reader.spotPairIndex(), 702);
        assertEq(reader.spotSzDecimals(), 2);
        assertEq(reader.expectedCoin(), "xyz:NVDA");
    }

    function test_core_user_exists() public view {
        assertTrue(reader.coreUserExists(user));
    }

    function test_verify_market_ok() public view {
        assertTrue(reader.verifyMarket());
    }

    /// The mock must return the exact bytes mainnet returned for perpAssetInfo(10002)
    /// (probe-results.md appendix), leading offset word included.
    function test_mock_perp_asset_info_matches_mainnet_bytes() public view {
        (bool ok, bytes memory out) = PERP_ASSET_INFO.staticcall(abi.encode(uint32(10_002)));
        assertTrue(ok);
        bytes memory mainnet = hex"0000000000000000000000000000000000000000000000000000000000000020"
            hex"00000000000000000000000000000000000000000000000000000000000000a0"
            hex"000000000000000000000000000000000000000000000000000000000000000a"
            hex"0000000000000000000000000000000000000000000000000000000000000003"
            hex"000000000000000000000000000000000000000000000000000000000000000a"
            hex"0000000000000000000000000000000000000000000000000000000000000000"
            hex"0000000000000000000000000000000000000000000000000000000000000008"
            hex"78797a3a4e564441000000000000000000000000000000000000000000000000";
        assertEq(out, mainnet);
    }

    function test_verify_market_coin_mismatch_reverts() public {
        HyperCoreAccountReader wrong = new HyperCoreAccountReader(10_002, 110_002, 1, 3, 702, 2, "xyz:TSLA");
        vm.expectRevert(HyperCoreAccountReader.MarketMismatch.selector);
        wrong.verifyMarket();
    }

    function test_verify_market_sz_decimals_mismatch_reverts() public {
        HyperCoreAccountReader wrong = new HyperCoreAccountReader(10_002, 110_002, 1, 2, 702, 2, "xyz:NVDA");
        vm.expectRevert(HyperCoreAccountReader.MarketMismatch.selector);
        wrong.verifyMarket();
    }

    /// The trap: passing the order asset id 110002 where the read index belongs.
    function test_asset_id_reverts_bad_market_config() public {
        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreAccountReader.BadMarketConfig.selector, uint32(110_002), uint32(1))
        );
        reader.accountState(user, 110_002, 1);
    }

    function test_wrong_dex_reverts_bad_market_config() public {
        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreAccountReader.BadMarketConfig.selector, uint32(10_002), uint32(0))
        );
        reader.accountState(user, 10_002, 0);
    }

    function test_precompile_revert_propagates() public {
        vm.etch(MARK_PX, address(new MockRevertingPrecompile()).code);
        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreAccountReader.PrecompileFailed.selector, MARK_PX)
        );
        reader.accountState(user, 10_002, 1);
    }

    function test_precompile_empty_return_reverts() public {
        vm.etch(SPOT_BALANCE, address(new MockEmptyPrecompile()).code);
        vm.expectRevert(
            abi.encodeWithSelector(HyperCoreAccountReader.PrecompileFailed.selector, SPOT_BALANCE)
        );
        reader.accountState(user, 10_002, 1);
    }

    function test_spot_unconfigured_is_zero() public {
        HyperCoreAccountReader noSpot =
            new HyperCoreAccountReader(10_002, 110_002, 1, 3, type(uint32).max, 2, "xyz:NVDA");
        // Even with the spot precompile broken, an unconfigured reader never calls it.
        vm.etch(SPOT_PX, address(new MockRevertingPrecompile()).code);
        IHyperCoreAccountReader.AccountState memory s = noSpot.accountState(user, 10_002, 1);
        assertEq(s.spotPx, 0);
        assertEq(s.markPx, 141.49e18);
    }

    function test_constructor_validation() public {
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(10_002, 110_002, 1, 7, 702, 2, "xyz:NVDA"); // perp szDecimals > 6
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(10_002, 110_002, 1, 3, 702, 9, "xyz:NVDA"); // spot szDecimals > 8
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(10_002, 110_002, 1, 3, 702, 2, ""); // empty coin
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(110_002, 110_002, 1, 3, 702, 2, "xyz:NVDA"); // asset id as read index
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(10_002, 10_002, 1, 3, 702, 2, "xyz:NVDA"); // read index as asset id
        vm.expectRevert(HyperCoreAccountReader.BadConfig.selector);
        new HyperCoreAccountReader(10_002, 110_002, 2, 3, 702, 2, "xyz:NVDA"); // wrong dex for the index
    }
}
