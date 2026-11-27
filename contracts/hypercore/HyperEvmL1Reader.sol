// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IHyperCoreReader} from "../interfaces/IHyperCoreReader.sol";

/// @title HyperEvmL1Reader: IHyperCoreReader over HyperEVM's L1Read precompiles.
/// @notice HyperEVM serves HyperCore state as of the current HyperEVM block, so each read is stamped
/// with block.timestamp. Checked live on HyperEVM mainnet (scripts/hyperevm-probe.mjs): spotPx(702)
/// is NVDAX, bbo(10702) its best bid and ask. HyperEVM's oraclePx precompile does not serve
/// builder-deployed (HIP-3) perps; it reverts for them, and the adapter then has no reference price.
contract HyperEvmL1Reader is IHyperCoreReader {
    address internal constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address internal constant ORACLE_PX = 0x0000000000000000000000000000000000000807;
    address internal constant SPOT_PX = 0x0000000000000000000000000000000000000808;
    address internal constant BBO = 0x000000000000000000000000000000000000080e;
    uint32 internal constant SPOT_ASSET_OFFSET = 10_000; // a spot pair's asset id is 10000 + its index

    error PrecompileFailed(address precompile);

    function spotPx(uint32 spotIndex) external view returns (uint64 px, uint64 coreTime) {
        px = abi.decode(_read(SPOT_PX, abi.encode(spotIndex)), (uint64));
        coreTime = uint64(block.timestamp);
    }

    function spotBbo(uint32 spotIndex) external view returns (uint64 bid, uint64 ask, uint64 coreTime) {
        (bid, ask) = abi.decode(_read(BBO, abi.encode(SPOT_ASSET_OFFSET + spotIndex)), (uint64, uint64));
        coreTime = uint64(block.timestamp);
    }

    function oraclePx(uint32 perpAsset) external view returns (uint64 px, uint64 coreTime) {
        px = abi.decode(_read(ORACLE_PX, abi.encode(perpAsset)), (uint64));
        coreTime = uint64(block.timestamp);
    }

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok || out.length == 0) revert PrecompileFailed(precompile);
    }
}
