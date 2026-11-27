// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

interface IAggregatorV3 {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
    function decimals() external view returns (uint8);
}

/// @title ChainlinkPriceAdapter: a stock token's price from its Chainlink tokenized-equity feed.
/// @notice Robinhood Chain and Base publish one feed per stock token. The feeds are "total return":
/// share price × the token's multiplier, so they are already per RAW token (what `IPriceAdapter` wants)
/// and include reinvested dividends. They run 24/5, hold the last value at weekends and holidays, and
/// freeze during corporate actions, so every feed has a maximum age.
///
/// Optional pause flag per token: a view call that returns true while the token's price must not be
/// used. Robinhood Stock Tokens expose `oraclePaused()` on the token itself.
contract ChainlinkPriceAdapter is IPriceAdapter, Ownable {
    struct Feed {
        IAggregatorV3 feed;
        uint32 maxAge; //      seconds since updatedAt before the price counts as stale
        address flagTarget; // optional: staticcall target for a pause flag
        bytes flagCall; //     optional: calldata returning (bool paused)
    }

    mapping(address => Feed) private _feeds;

    event FeedSet(address indexed token, address feed, uint32 maxAge, address flagTarget, bytes flagCall);

    error BadFeed();

    constructor(address owner_) Ownable(owner_) {}

    function setFeed(address token, IAggregatorV3 feed, uint32 maxAge, address flagTarget, bytes calldata flagCall)
        external
        onlyOwner
    {
        if (address(feed) == address(0) || maxAge == 0) revert BadFeed();
        _feeds[token] = Feed(feed, maxAge, flagTarget, flagCall);
        emit FeedSet(token, address(feed), maxAge, flagTarget, flagCall);
    }

    function feedOf(address token) external view returns (Feed memory) {
        return _feeds[token];
    }

    function priceOf(address token) external view returns (uint256 usdWad, bool ok) {
        Feed storage f = _feeds[token];
        if (address(f.feed) == address(0)) return (0, false);
        int256 answer;
        uint256 updatedAt;
        try f.feed.latestRoundData() returns (uint80, int256 a, uint256, uint256 u, uint80) {
            answer = a;
            updatedAt = u;
        } catch {
            return (0, false);
        }
        if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp) return (0, false);
        uint8 dec;
        try f.feed.decimals() returns (uint8 d) {
            dec = d;
        } catch {
            return (0, false);
        }
        if (dec > 18) return (0, false);
        usdWad = uint256(answer) * 10 ** (18 - dec);
        ok = block.timestamp - updatedAt <= f.maxAge && !_flagged(f);
    }

    function _flagged(Feed storage f) private view returns (bool) {
        if (f.flagTarget == address(0)) return false;
        (bool success, bytes memory ret) = f.flagTarget.staticcall(f.flagCall);
        if (!success || ret.length < 32) return true; // can't read the flag: treat as paused
        return abi.decode(ret, (bool));
    }
}
