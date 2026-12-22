// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ICoreWriter, CoreActions} from "../interfaces/ICoreWriter.sol";
import {HyperEvmOutcomeReader} from "../hip4/HyperEvmOutcomeReader.sol";

/// Read-only check of HyperEvmOutcomeReader against live HyperEVM, as one eth_call with this code
/// placed by state override (scripts/hip4-probe.mjs read). It deploys the real reader inside the
/// call and returns every read, which the script compares with Hyperliquid's info API.
contract OutcomeReadProbe {
    function run(address account, uint32 outcome, uint8 side)
        external
        returns (uint256 shares, uint256 usdc8, uint64 bid, uint64 ask, uint8 status, uint32 question, uint64 l1)
    {
        HyperEvmOutcomeReader r = new HyperEvmOutcomeReader();
        uint32 enc = outcome * 10 + side;
        shares = r.outcomeShares(account, enc);
        usdc8 = r.spotUsdc(account);
        (bid, ask) = r.outcomeBbo(enc);
        (status, question) = r.outcomeStatus(outcome);
        l1 = r.l1Block();
    }
}

/// The one open question from the HIP-4 spec, answered with a real transaction on testnet: can a
/// contract trade an outcome through CoreWriter? Its owner sends one immediate-or-cancel order on
/// an outcome side and reads the result from its own HyperCore balances. It can also send its
/// USDC back to its owner on HyperEVM. Testnet only; holds a few dollars.
contract OutcomeProbe {
    ICoreWriter internal constant CORE_WRITER = ICoreWriter(0x3333333333333333333333333333333333333333);
    address public immutable owner;
    HyperEvmOutcomeReader public immutable reader;

    event OrderSent(uint32 asset, bool isBuy, uint64 limitPx, uint64 shares);

    error NotOwner();

    constructor() {
        owner = msg.sender;
        reader = new HyperEvmOutcomeReader();
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// One IOC order. px has 8 decimals (0.49 = 49_000_000); shares are whole.
    function order(uint32 outcome, uint8 side, bool isBuy, uint64 px, uint64 shares) external onlyOwner {
        uint32 asset = uint32(100_000_000 + outcome * 10 + side);
        CORE_WRITER.sendRawAction(CoreActions.limitOrder(asset, isBuy, px, shares * 1e8, CoreActions.TIF_IOC, 0));
        emit OrderSent(asset, isBuy, px, shares);
    }

    /// HyperCore spot USDC back to this contract on HyperEVM, then on to the owner with `sweep`.
    function usdcToEvm(uint256 usd) external onlyOwner {
        CORE_WRITER.sendRawAction(
            CoreActions.sendUsdc(CoreActions.USDC_SYSTEM_ADDRESS, CoreActions.SPOT_DEX, CoreActions.SPOT_DEX, usd)
        );
    }

    function sweep(address token) external onlyOwner {
        (bool ok, bytes memory b) = token.call(abi.encodeWithSignature("balanceOf(address)", address(this)));
        require(ok);
        uint256 bal = abi.decode(b, (uint256));
        (ok,) = token.call(abi.encodeWithSignature("transfer(address,uint256)", owner, bal));
        require(ok);
    }

    function balances(uint32 outcome, uint8 side) external view returns (uint256 sharesWei, uint256 usdc8) {
        sharesWei = reader.outcomeShares(address(this), outcome * 10 + side);
        usdc8 = reader.spotUsdc(address(this));
    }
}
