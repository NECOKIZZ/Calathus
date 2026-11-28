// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BasketFactory} from "../BasketFactory.sol";
import {BasketVault} from "../BasketVault.sol";
import {HyperCorePriceAdapter} from "../HyperCorePriceAdapter.sol";
import {HyperEvmL1Reader} from "../hypercore/HyperEvmL1Reader.sol";

/// Runs against HyperEVM MAINNET as one read-only eth_call (scripts/hyperevm-probe.mjs). Its code is
/// placed, by state override, at the Elysium bridge's standard gateway on HyperEVM, which holds real
/// bridged stock tokens (wrapped xStocks). Inside the call it deploys our real reader, price adapter
/// and factory, prices the tokens from live HyperCore data, and creates, mints and redeems a basket.
contract HyperEvmProbe {
    // HyperEVM ERC-20s linked to HyperCore spot, and their spot pair indexes
    address constant NVDAX = 0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5;
    address constant SPYX = 0xE7E553Cd128F0011777323A0b44a7b96EA1CB540;
    address constant QQQX = 0x4C1AE29c159838fC1b224636E28E086EB69101f7;

    function run() external returns (uint256[] memory out) {
        out = new uint256[](40);
        HyperEvmL1Reader reader = new HyperEvmL1Reader();
        HyperCorePriceAdapter prices = new HyperCorePriceAdapter(address(this), reader);
        BasketFactory factory = new BasketFactory(address(this), prices);

        address[3] memory toks = [NVDAX, SPYX, QQQX];
        uint32[3] memory idx = [uint32(702), 703, 704];
        BasketFactory.Kind[3] memory kinds = [BasketFactory.Kind.STOCK, BasketFactory.Kind.FUND, BasketFactory.Kind.FUND];
        for (uint256 i; i < 3; ++i) {
            HyperCorePriceAdapter.Market memory m;
            m.spotIndex = idx[i];
            m.spotPxDecimals = 6; // 8 - szDecimals 2
            m.maxSpreadBps = 100; // 1%
            m.maxAge = 60;
            prices.setMarket(toks[i], m);
            factory.setToken(toks[i], kinds[i], true);
            (uint256 px, bool ok) = prices.priceOf(toks[i]);
            (uint64 bid, uint64 ask,) = reader.spotBbo(idx[i]);
            out[i] = px;
            out[3 + i] = ok ? 1 : 0;
            out[6 + i] = bid;
            out[9 + i] = ask;
            out[12 + i] = IERC20(toks[i]).balanceOf(address(this));
        }

        // sort ascending (the factory requires it), with prices and weights alongside
        uint16[3] memory ws = [uint16(3000), 4000, 3000]; // NVDAX 30, SPYX 40, QQQX 30
        uint256[3] memory pxs = [out[0], out[1], out[2]];
        for (uint256 i; i < 3; ++i) {
            for (uint256 j = i + 1; j < 3; ++j) {
                if (toks[j] < toks[i]) {
                    (toks[i], toks[j]) = (toks[j], toks[i]);
                    (ws[i], ws[j]) = (ws[j], ws[i]);
                    (pxs[i], pxs[j]) = (pxs[j], pxs[i]);
                }
            }
        }
        BasketFactory.NewBasket memory p;
        p.name = "Hyper Core";
        p.symbol = "HCORE";

        p.thesis = "A test thesis: these stocks belong together for reasons this test does not need to argue.";
        p.tokens = new address[](3);
        p.weightsBps = new uint16[](3);
        p.seedAmounts = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            p.tokens[i] = toks[i];
            p.weightsBps[i] = ws[i];
            p.seedAmounts[i] = uint256(100e18) * ws[i] / 10_000 * 1e18 / pxs[i]; // $100 at live HyperCore prices
            IERC20(toks[i]).approve(address(factory), type(uint256).max);
        }
        p.mode = BasketVault.Mode.RIDER;
        BasketVault v = BasketVault(factory.createBasket(p));
        out[15] = v.totalSupply();

        uint256[] memory maxes = new uint256[](3);
        for (uint256 i; i < 3; ++i) {
            maxes[i] = type(uint256).max;
            IERC20(toks[i]).approve(address(v), type(uint256).max);
        }
        uint256[] memory paid = v.mint(5e18, address(this), maxes);
        uint256[] memory got = v.redeem(5e18, address(this), new uint256[](3));
        for (uint256 i; i < 3; ++i) {
            out[16 + i] = uint256(uint160(toks[i]));
            out[19 + i] = paid[i];
            out[22 + i] = got[i];
            out[25 + i] = IERC20(toks[i]).balanceOf(address(v));
            out[28 + i] = v.held(toks[i]);
        }
        out[31] = v.totalSupply();
        out[32] = uint256(uint160(address(v)));
        out[33] = 1; // reached the end
    }
}
