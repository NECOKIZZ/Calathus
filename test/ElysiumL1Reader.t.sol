// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ElysiumL1Reader} from "../contracts/hypercore/ElysiumL1Reader.sol";
import {HyperCoreAccountReader} from "../contracts/hypercore/HyperCoreAccountReader.sol";
import {HyperCorePriceAdapter} from "../contracts/HyperCorePriceAdapter.sol";
import {IHyperCoreReader} from "../contracts/interfaces/IHyperCoreReader.sol";
import {IElysiumAccountReader} from "../contracts/interfaces/IElysiumAccountReader.sol";
import {IHyperCoreAccountReader} from "../contracts/interfaces/IHyperCoreAccountReader.sol";
import {
    MockSpotBalancePrecompile,
    MockMarkPxPrecompile,
    MockSpotPxPrecompile,
    MockOraclePxPrecompile,
    MockBboPrecompile,
    MockL1BlockNumberPrecompile,
    MockSolPerpAssetInfoPrecompile,
    MockAccountMarginSummaryPrecompile,
    MockCoreUserExistsPrecompile,
    MockPosition2Precompile,
    MockRevertingPrecompile,
    MockEmptyPrecompile,
    MockClockPrecompile,
    MockClockDownPrecompile
} from "../contracts/mocks/MockPrecompiles.sol";

/// ElysiumL1Reader against etched precompile mocks at the real EL1Read addresses.
/// Live evidence behind the mock values: Elysium testnet 99801, 24 Dec 2026, oraclePx(0)
/// raw ~603k moving (SOL, szDecimals 2), markPx(0) ~600k, l1BlockNumber advancing,
/// builder index 10002 reverting empty, mainnet 99901 returning empty for everything.
contract ElysiumL1ReaderTest is Test {
    address constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address constant L1_BLOCK = 0x0000000000000000000000000000000000000809;
    address constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    address constant BBO = 0x000000000000000000000000000000000000080e;
    address constant MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    address constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;
    address constant POSITION2 = 0x0000000000000000000000000000000000000813;
    address constant CLOCK = 0x0000000000000000000000000000000000000E15;

    address user = address(0xBEEF);
    HyperCoreAccountReader accountReader;
    ElysiumL1Reader reader;

    function setUp() public {
        vm.chainId(99_801);
        vm.warp(1_800_000_000);
        vm.etch(SPOT_BALANCE, address(new MockSpotBalancePrecompile()).code);
        vm.etch(MARK_PX, address(new MockMarkPxPrecompile()).code);
        vm.etch(ORACLE_PX, address(new MockOraclePxPrecompile()).code);
        vm.etch(SPOT_PX, address(new MockSpotPxPrecompile()).code);
        vm.etch(L1_BLOCK, address(new MockL1BlockNumberPrecompile()).code);
        vm.etch(PERP_ASSET_INFO, address(new MockSolPerpAssetInfoPrecompile()).code);
        vm.etch(BBO, address(new MockBboPrecompile()).code);
        vm.etch(MARGIN_SUMMARY, address(new MockAccountMarginSummaryPrecompile()).code);
        vm.etch(CORE_USER_EXISTS, address(new MockCoreUserExistsPrecompile()).code);
        vm.etch(POSITION2, address(new MockPosition2Precompile()).code);
        vm.etch(CLOCK, address(new MockClockPrecompile()).code);
        // Main-dex SOL, as measured on 99801: read index 0, asset id 0, dex 0, szDecimals 2,
        // no spot pair configured.
        accountReader = new HyperCoreAccountReader(
            0, 0, 0, 2, type(uint32).max, 0, "SOL", ""
        );
        reader = new ElysiumL1Reader(99_801, accountReader);
    }

    // -------------------------------------------------------------- market reads

    function test_market_reads_and_core_time() public view {
        (uint64 px, uint64 t) = reader.spotPx(702);
        assertEq(px, 141_490_000);
        assertEq(t, 1_799_999_998, "the pin's HyperCore time, not the block's");

        (uint64 bid, uint64 ask, uint64 bt) = reader.spotBbo(702);
        assertEq(bid, 141_400_000);
        assertEq(ask, 141_580_000);
        assertEq(bt, 1_799_999_998);

        (uint64 oracle, uint64 ot) = reader.oraclePx(0);
        assertEq(oracle, 603_750); // SOL $60.3750 at assumed 4 decimals
        assertEq(ot, 1_799_999_998);

        (uint64 mark,) = reader.markPx(0);
        assertEq(mark, 141_490); // mock value; scaling is the caller's config

        assertEq(reader.l1BlockNumber(), 1_263_283_127);
        assertTrue(reader.isLive());
        assertEq(reader.elysiumChainId(), 99_801);
    }

    function test_builder_dex_market_reads_revert_explicitly() public {
        // xyz:NVDA read index 10002 reverts empty on 99801 today; the reader names it.
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.BuilderDexNotServed.selector, uint32(10_002), uint32(1))
        );
        reader.oraclePx(10_002);
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.BuilderDexNotServed.selector, uint32(110_002), uint32(11))
        );
        reader.oraclePx(110_002); // the order asset id is caught too
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.BuilderDexNotServed.selector, uint32(10_002), uint32(1))
        );
        reader.markPx(10_002);
    }

    function test_empty_precompile_is_not_live_and_reads_revert() public {
        // Elysium mainnet 99901 today: staticcall succeeds, return is empty.
        vm.etch(ORACLE_PX, address(new MockEmptyPrecompile()).code);
        vm.etch(SPOT_PX, address(new MockEmptyPrecompile()).code);
        assertFalse(reader.isLive());
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.PrecompileFailed.selector, ORACLE_PX)
        );
        reader.oraclePx(0);
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.PrecompileFailed.selector, SPOT_PX)
        );
        reader.spotPx(0);
    }

    function test_reverting_precompile_is_not_live_and_reads_revert() public {
        // Elysium testnet before 24 Dec: EL1ReadUnavailable reverts.
        vm.etch(ORACLE_PX, address(new MockRevertingPrecompile()).code);
        assertFalse(reader.isLive());
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.PrecompileFailed.selector, ORACLE_PX)
        );
        reader.oraclePx(0);
    }

    function test_zero_oracle_price_is_not_live() public {
        vm.etch(ORACLE_PX, address(new MockEmptyPrecompile()).code);
        // A precompile answering zero is not serving market data either.
        assertFalse(reader.isLive());
    }

    // -------------------------------------------------------------- account reads

    function test_account_state_delegates_with_scaling() public view {
        IHyperCoreAccountReader.AccountState memory s = reader.accountState(user, 0, 0);
        // Mock margin summary passthrough (6-dec USD), spot total floored to 6 decimals.
        assertEq(s.perpAccountValueUsd, 42_482_878_660);
        assertEq(s.spotUsdcUsd, 25_737_223);
        // szi -83,716 (mock, szDecimals 3 there) * markRaw 141,490 = 6-dec USD notional.
        assertEq(s.signedNotionalUsd, int256(-83_716) * int256(141_490));
        // markRaw at 6 - szDecimals(2) = 4 decimals, lifted to 1e18.
        assertEq(s.markPx, uint256(141_490) * 10 ** 14);
        assertEq(s.spotPx, 0); // no spot pair configured: tracking spot check skips
        assertEq(s.l1Block, 1_263_283_127);
        assertEq(s.coreTime, 1_799_999_998);
        assertTrue(reader.coreUserExists(user));
        assertTrue(reader.verifyMarket());
    }

    function test_builder_dex_account_read_reverts_explicitly() public {
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.BuilderDexNotServed.selector, uint32(10_002), uint32(1))
        );
        reader.accountState(user, 10_002, 1);
    }

    function test_builder_dex_account_reader_refused_at_deploy() public {
        HyperCoreAccountReader xyz = new HyperCoreAccountReader(10_002, 110_002, 1, 3, 702, 2, "xyz:NVDA", "NVDAX");
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.BuilderDexNotServed.selector, uint32(10_002), uint32(1))
        );
        new ElysiumL1Reader(99_801, xyz);
    }

    function test_market_only_reader_account_reads_revert() public {
        ElysiumL1Reader marketOnly = new ElysiumL1Reader(99_801, HyperCoreAccountReader(address(0)));
        (uint64 px,) = marketOnly.spotPx(702);
        assertEq(px, 141_490_000);
        vm.expectRevert(ElysiumL1Reader.AccountReaderNotConfigured.selector);
        marketOnly.accountState(user, 0, 0);
        vm.expectRevert(ElysiumL1Reader.AccountReaderNotConfigured.selector);
        marketOnly.coreUserExists(user);
        vm.expectRevert(ElysiumL1Reader.AccountReaderNotConfigured.selector);
        marketOnly.verifyMarket();
    }

    // -------------------------------------------------------------- chain guards

    function test_bad_chain_param_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(ElysiumL1Reader.BadChainId.selector, uint256(999)));
        new ElysiumL1Reader(999, accountReader); // HyperEVM mainnet is not Elysium
    }

    function test_wrong_actual_chain_reverts() public {
        // Same precompile addresses answer on HyperEVM with mainnet data; refuse to
        // deploy an Elysium reader there, or a testnet reader on mainnet.
        vm.chainId(999);
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.WrongChain.selector, uint256(99_801), uint256(999))
        );
        new ElysiumL1Reader(99_801, accountReader);
        vm.chainId(99_901);
        vm.expectRevert(
            abi.encodeWithSelector(ElysiumL1Reader.WrongChain.selector, uint256(99_801), uint256(99_901))
        );
        new ElysiumL1Reader(99_801, accountReader);
        // The mainnet-configured reader deploys on mainnet; isLive tracks the flip.
        ElysiumL1Reader mainnet = new ElysiumL1Reader(99_901, accountReader);
        assertEq(mainnet.elysiumChainId(), 99_901);
    }

    // -------------------------------------------------------------- adapter wiring

    function test_price_adapter_prices_off_elysium_reader() public {
        HyperCorePriceAdapter adapter = new HyperCorePriceAdapter(address(this), IHyperCoreReader(address(reader)));
        address token = address(0x570C);
        adapter.setMarket(
            token,
            HyperCorePriceAdapter.Market({
                spotIndex: 702,
                spotPxDecimals: 6,
                maxSpreadBps: 100,
                maxAge: 300,
                hasRef: false,
                refAsset: 0,
                refPxDecimals: 0,
                maxDeviationBps: 0,
                set: false
            })
        );
        (uint256 usdWad, bool ok) = adapter.priceOf(token);
        assertTrue(ok);
        assertEq(usdWad, 141.49e18);
    }

    function test_price_adapter_builder_reference_fails_closed() public {
        // A stock-perp reference (xyz) is not served on Elysium yet: the reader reverts
        // BuilderDexNotServed, the adapter catches it and reports no usable price.
        // Turning hasRef on for stocks must wait for builder reads to flip live.
        HyperCorePriceAdapter adapter = new HyperCorePriceAdapter(address(this), IHyperCoreReader(address(reader)));
        address token = address(0x570C);
        adapter.setMarket(
            token,
            HyperCorePriceAdapter.Market({
                spotIndex: 702,
                spotPxDecimals: 6,
                maxSpreadBps: 100,
                maxAge: 300,
                hasRef: true,
                refAsset: 10_002,
                refPxDecimals: 3,
                maxDeviationBps: 200,
                set: false
            })
        );
        (, bool ok) = adapter.priceOf(token);
        assertFalse(ok);
    }

    function test_interfaces_are_the_existing_ones() public view {
        IHyperCoreReader market = IHyperCoreReader(address(reader));
        (uint64 px,) = market.spotPx(702);
        assertEq(px, 141_490_000);
        IElysiumAccountReader account = IElysiumAccountReader(address(reader));
        assertTrue(account.isLive());
        assertTrue(account.coreUserExists(user));
    }

    // -------------------------------------------------------------- the clock (0xE15)

    /// CEO verification, 24 Dec: coreTime = block.timestamp was illusory freshness. On Elysium it is
    /// now the pinned snapshot's HyperCore time, and a clock reporting DOWN makes every price stale.
    function test_clock_down_makes_prices_stale_and_not_live() public {
        HyperCorePriceAdapter adapter = new HyperCorePriceAdapter(address(this), IHyperCoreReader(address(reader)));
        address token = address(0x570C);
        adapter.setMarket(
            token,
            HyperCorePriceAdapter.Market({
                spotIndex: 702, spotPxDecimals: 6, maxSpreadBps: 100, maxAge: 300,
                hasRef: false, refAsset: 0, refPxDecimals: 0, maxDeviationBps: 0, set: false
            })
        );
        (, bool ok) = adapter.priceOf(token);
        assertTrue(ok);
        vm.etch(CLOCK, address(new MockClockDownPrecompile()).code);
        (, uint64 t) = reader.spotPx(702);
        assertEq(t, 0, "DOWN: no time, so no fresh price");
        (, ok) = adapter.priceOf(token);
        assertFalse(ok);
        assertFalse(reader.isLive());
    }

    function test_no_clock_reverts_reads() public {
        vm.etch(CLOCK, address(new MockRevertingPrecompile()).code);
        vm.expectRevert(abi.encodeWithSelector(ElysiumL1Reader.PrecompileFailed.selector, CLOCK));
        reader.spotPx(702);
        assertFalse(reader.isLive());
    }
}
