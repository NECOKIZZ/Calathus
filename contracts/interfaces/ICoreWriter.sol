// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice HyperEVM's CoreWriter system contract (0x3333333333333333333333333333333333333333)
/// and the USDC CoreDepositWallet. Interfaces and action encodings follow hyper-evm-lib
/// (github.com/hyperliquid-dev/hyper-evm-lib, MIT, Obsidian Audits): every raw action is
/// abi.encodePacked(uint8(1), uint24(actionId), abi.encode(args)).
///
/// The inverse token only uses CoreWriter for custody plumbing, never to trade: it
/// approves trade-only API wallets (agents) and moves its own USDC between HyperEVM,
/// HyperCore spot and its perp dex. Trading is done by the agents, the way Bounce and
/// LiquidV do it.
interface ICoreWriter {
    function sendRawAction(bytes calldata data) external;
}

interface ICoreDepositWallet {
    /// @param destinationDex type(uint32).max for HyperCore spot, otherwise a perp dex index.
    function deposit(uint256 amount, uint32 destinationDex) external;
}

library CoreActions {
    uint24 internal constant SEND_ASSET = 13; // hyper-evm-lib HLConstants.SEND_ASSET_ACTION
    uint24 internal constant ADD_API_WALLET = 9; // hyper-evm-lib HLConstants.ADD_API_WALLET_ACTION
    uint32 internal constant SPOT_DEX = type(uint32).max;
    uint64 internal constant USDC_TOKEN = 0;
    /// USDC is 6 decimals on HyperEVM and 8 on HyperCore (evmExtraWeiDecimals = -2).
    uint256 internal constant USDC_EVM_TO_CORE = 100;
    /// System address of HyperCore token 0 (USDC): 0x20 followed by the token index.
    address internal constant USDC_SYSTEM_ADDRESS = 0x2000000000000000000000000000000000000000;

    function encode(uint24 actionId, bytes memory args) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(1), actionId, args);
    }

    /// hyper-evm-lib CoreWriterLib.addApiWallet. address(0) removes the wallet in that slot.
    function addApiWallet(address wallet, string memory name) internal pure returns (bytes memory) {
        return encode(ADD_API_WALLET, abi.encode(wallet, name));
    }

    /// hyper-evm-lib CoreWriterLib.sendAsset, for USDC. `usdEvm` is in 6-decimal EVM units.
    function sendUsdc(address destination, uint32 sourceDex, uint32 destinationDex, uint256 usdEvm)
        internal
        pure
        returns (bytes memory)
    {
        uint64 amountWei = uint64(usdEvm * USDC_EVM_TO_CORE);
        return encode(SEND_ASSET, abi.encode(destination, address(0), sourceDex, destinationDex, USDC_TOKEN, amountWei));
    }
}
