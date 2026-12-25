// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";
import {IHyperCoreReader} from "./interfaces/IHyperCoreReader.sol";

/// @title HyperCorePriceAdapter: prices for Elysium baskets, from Hyperliquid's own markets.
/// @notice A stock token on Elysium is the bridged copy of a Hyperliquid spot token (e.g. wNVDAx), and
/// one whole token is one HyperCore unit, so its price is the HyperCore spot price. A spot book alone is
/// easy to push around, so a price counts as usable only if ALL of these hold:
///   1. fresh: the HyperCore time of every read is within maxAge;
///   2. a tight book: best ask over best bid is within maxSpreadBps (a thin or one-sided book fails),
///      and the price is within maxSpreadBps of the book's mid;
///   3. where the stock has an independent reference (the oracle price of its stock perp), the spot
///      price is within maxDeviationBps of it.
/// The factory reads prices only when a basket is created (to check the $10 seed); minting and
/// redeeming never do, so a bad or missing price can block a new basket but never trap anyone.
contract HyperCorePriceAdapter is IPriceAdapter, Ownable {
    struct Market {
        uint32 spotIndex; //       HyperCore spot pair index (NVDAX/USDC = 702)
        uint8 spotPxDecimals; //   8 - szDecimals of the base token
        uint16 maxSpreadBps; //    e.g. 100 = 1%
        uint32 maxAge; //          seconds
        bool hasRef; //            the stock has a perp whose oracle price we can check against
        uint32 refAsset; //        that perp's READ index (dex * 10000 + index; xyz:NVDA = 10002, not asset id 110002)
        uint8 refPxDecimals; //    6 - szDecimals of the perp
        uint16 maxDeviationBps; // e.g. 200 = 2%
        bool set;
    }

    uint16 public constant MAX_SPREAD_CAP_BPS = 500; //    no market may be configured looser than 5%
    uint16 public constant MAX_DEVIATION_CAP_BPS = 1000; // or 10% from its reference

    IHyperCoreReader public reader;
    mapping(address => Market) private _markets;

    event ReaderSet(address reader);
    event MarketSet(address indexed token, Market market);
    event MarketRemoved(address indexed token);

    error BadMarket();

    constructor(address owner_, IHyperCoreReader reader_) Ownable(owner_) {
        reader = reader_;
        emit ReaderSet(address(reader_));
    }

    /// @notice Point at a different reader: the HyperEVM one now, Elysium's once its precompile is live.
    function setReader(IHyperCoreReader reader_) external onlyOwner {
        reader = reader_;
        emit ReaderSet(address(reader_));
    }

    function setMarket(address token, Market calldata m) external onlyOwner {
        if (
            token == address(0) || m.spotPxDecimals > 18 || m.maxSpreadBps == 0 || m.maxSpreadBps > MAX_SPREAD_CAP_BPS
                || m.maxAge == 0
                || (m.hasRef && (m.refPxDecimals > 18 || m.maxDeviationBps == 0 || m.maxDeviationBps > MAX_DEVIATION_CAP_BPS))
        ) revert BadMarket();
        Market memory s = m;
        s.set = true;
        _markets[token] = s;
        emit MarketSet(token, s);
    }

    function removeMarket(address token) external onlyOwner {
        delete _markets[token];
        emit MarketRemoved(token);
    }

    function marketOf(address token) external view returns (Market memory) {
        return _markets[token];
    }

    /// @inheritdoc IPriceAdapter
    function priceOf(address token) external view returns (uint256 usdWad, bool ok) {
        Market memory m = _markets[token];
        if (!m.set) return (0, false);

        uint64 px;
        uint64 t;
        try reader.spotPx(m.spotIndex) returns (uint64 p, uint64 time) {
            (px, t) = (p, time);
        } catch {
            return (0, false);
        }
        if (px == 0) return (0, false);
        usdWad = uint256(px) * 10 ** (18 - m.spotPxDecimals);
        if (!_fresh(t, m.maxAge)) return (usdWad, false);

        // 2. a tight, two-sided book
        try reader.spotBbo(m.spotIndex) returns (uint64 bid, uint64 ask, uint64 time) {
            if (bid == 0 || ask < bid || !_fresh(time, m.maxAge)) return (usdWad, false);
            if (uint256(ask - bid) * 20_000 > uint256(m.maxSpreadBps) * (uint256(ask) + bid)) return (usdWad, false);
            // the price itself must sit at the book: within maxSpreadBps of the mid
            uint256 mid2 = uint256(ask) + bid; // twice the mid
            uint256 off = uint256(px) * 2 > mid2 ? uint256(px) * 2 - mid2 : mid2 - uint256(px) * 2;
            if (off * 10_000 > uint256(m.maxSpreadBps) * mid2) return (usdWad, false);
        } catch {
            return (usdWad, false);
        }

        // 3. agrees with an independent reference, where the stock has one
        if (m.hasRef) {
            try reader.oraclePx(m.refAsset) returns (uint64 r, uint64 time) {
                if (r == 0 || !_fresh(time, m.maxAge)) return (usdWad, false);
                uint256 ref = uint256(r) * 10 ** (18 - m.refPxDecimals);
                uint256 diff = usdWad > ref ? usdWad - ref : ref - usdWad;
                if (diff * 10_000 > ref * m.maxDeviationBps) return (usdWad, false);
            } catch {
                return (usdWad, false);
            }
        }
        ok = true;
    }

    function _fresh(uint64 coreTime, uint32 maxAge) private view returns (bool) {
        return coreTime != 0 && coreTime <= block.timestamp && block.timestamp - coreTime <= maxAge;
    }
}
