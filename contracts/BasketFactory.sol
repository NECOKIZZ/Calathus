// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BasketVault} from "./BasketVault.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

interface IInverseSeeded {
    function seeded() external view returns (bool);
}

/// @title BasketFactory: anyone can create a basket of tokenized stocks (SPEC section 4).
/// @notice The owner keeps the token allowlist (stocks, funds, crypto and Calathus
/// inverse tokens; no leveraged funds, no pre-IPO tokens) and the price adapter.
/// Prices are read ONLY at creation, to check the seed meets the seed target and
/// matches the declared weights. Existing baskets never depend on the price
/// adapter or the allowlist to redeem.
contract BasketFactory is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Kind {
        NONE, //  not allowlisted
        STOCK,
        FUND,
        CRYPTO,
        INVERSE, // Calathus inverse token (SPEC section 3)
        OUTCOME // one side of a HIP-4 outcome market (contracts/hip4/OutcomeVault.sol)
    }

    struct TokenInfo {
        Kind kind;
        bool mintable; // false: delisted (existing baskets holding it can only be redeemed)
    }

    struct NewBasket {
        string name;
        string symbol;
        address[] tokens; //       sorted ascending, no duplicates
        uint16[] weightsBps; //    sum 10_000
        uint256[] seedAmounts; //  raw token units the creator puts in
        uint16 creatorFeeBps; //   0–50, charged on zaps in; the app defaults to 25
        BasketVault.Mode mode;
        string thesis; //          why this basket: 40–1,000 bytes, stored in the basket for good
    }

    uint256 public constant MIN_TOKENS = 2; //            2 allows a stock beside its own iToken
    uint256 public constant MAX_TOKENS = 10;
    uint256 public constant MIN_STOCKS = 2; //            stocks or funds
    uint16 public constant MIN_WEIGHT_BPS = 500; //        5%
    uint16 public constant MAX_WEIGHT_BPS = 5000; //       50%
    uint16 public constant MAX_CRYPTO_BPS = 2000; //       20% together
    uint16 public constant MAX_OUTCOME_BPS = 500; //       5% for each outcome token (HIP-4 spec v0.1)
    uint16 public constant MAX_OUTCOMES_BPS = 1000; //     10% for all of them together
    uint16 public constant MIN_GAP_BPS = 1000; //          10% apart from a basket with the same tokens
    uint16 public constant SEED_TOLERANCE_BPS = 500; //    the seed may differ from the declared weights by 5 points
    uint16 public constant MAX_CREATOR_FEE_BPS = 50; //    0.5%; the app defaults to 0.25%
    uint256 public constant MIN_SEED_USD = 10e18; //       $10
    uint16 public constant SHARED_SEED_MIN_BPS = 9700; //  a shared seed must arrive worth 97% of its target
    uint256 public constant INITIAL_SHARE_USD = 10e18; //  a new basket's share starts at $10
    uint256 public constant MAX_VARIANTS = 5; //           live baskets with the same token set
    uint256 public constant MIN_THESIS_BYTES = 40;
    uint256 public constant MAX_THESIS_BYTES = 1000;
    uint256 public constant MAX_NAME_BYTES = 32;
    uint256 public constant MAX_SYMBOL_BYTES = 12;

    IPriceAdapter public priceAdapter;
    mapping(address => TokenInfo) public tokenInfo;
    /// Balanced baskets can be created and traded only while this is set.
    /// The one contract that may trade Balanced baskets back to their weights (BasketRebalancer, which
    /// holds every trade to the price adapter). Zero until a rebalancing keeper runs: Balanced baskets
    /// can't be created until then (spec v1 §9.1).
    address public rebalancer;
    address public pendingRebalancer; //  a replacement waiting out REBALANCER_DELAY
    uint256 public pendingRebalancerAt;
    uint256 public constant REBALANCER_DELAY = 2 days;
    /// Contracts that may create baskets for a creator with the seed paid by them: the zap router (seed
    /// bought in dollars, shared seeding) and, on chains without pools, the fill desk. Several at once,
    /// so turning one on never turns another off.
    mapping(address => bool) public isZapper;

    address[] public baskets;
    mapping(address => bool) public isBasket;
    /// HYPE spot price in USD (18 decimals), set by the owner. The seed target's
    /// 1-HYPE leg is fixed in USD from this price at basket creation. Basket
    /// creation reverts while this is unset (0) or older than a day.
    /// The one vault every basket is a minimal clone of (deployed with the factory).
    address public immutable vaultImplementation;
    uint256 public hypePriceUsd18;
    /// When the owner last set `hypePriceUsd18`.
    uint256 public hypePriceUpdatedAt;
    /// HYPE as the price adapter knows it (WHYPE on Elysium). Once set, the seed target reads HYPE's
    /// price from the adapter, with the adapter's own checks (fresh, tight book, and the second key's
    /// reference bound where configured), so no owner key has to post it. The owner's
    /// `hypePriceUsd18` stays as a fallback for a chain whose adapter can't price HYPE.
    address public hypeToken;
    /// Seed target fixed at creation, per basket, USD 18 decimals.
    mapping(address => uint256) public basketSeedTargetUsd;
    mapping(bytes32 => address[]) private _byComposition;

    event TokenSet(address indexed token, Kind kind, bool mintable);
    event PriceAdapterSet(address adapter);
    event RebalancerSet(address rebalancer);
    event RebalancerProposed(address rebalancer, uint256 at);
    event ZapperSet(address indexed zapper, bool ok);
    event HypePriceSet(uint256 hypePriceUsd18);
    event HypeTokenSet(address hypeToken);
    event SeedTargetFixed(address indexed basket, uint256 seedTargetUsd);
    event BasketCreated(
        address indexed basket,
        address indexed creator,
        bytes32 indexed composition,
        string name,
        string symbol,
        address[] tokens,
        uint16[] weightsBps,
        uint256 seedUsd,
        BasketVault.Mode mode
    );

    error ModeNotLive();
    error NotZapper();
    error BadName();
    error BadTokenCount(uint256 n);
    error LengthMismatch();
    error NotSorted(uint256 index);
    error NotAllowed(address token);
    error TooFewStocks(uint256 stocks);
    error BadWeight(uint256 index, uint16 weightBps);
    error WeightsNotFull(uint256 sum);
    error TooMuchCrypto(uint256 cryptoBps);
    error TooMuchOutcome(uint256 outcomeBps);
    error CreatorFeeTooHigh(uint16 feeBps);
    error BasketTooSimilar(address existing, uint256 gapBps);
    error TooManyVariants();
    error BadThesis(uint256 length);
    error NoPrice(address token);
    error SeedTooSmall(uint256 usd);
    error SeedOffWeights(uint256 index, uint256 actualBps, uint16 declaredBps);
    error BadTransfer(address token, uint256 expected, uint256 received);
    error InverseNotLive(address token);
    error HypePriceStale();
    error RebalancerNotDue();

    constructor(address owner_, IPriceAdapter adapter_) Ownable(owner_) {
        vaultImplementation = address(new BasketVault());
        priceAdapter = adapter_;
        emit PriceAdapterSet(address(adapter_));
    }

    // ------------------------------------------------------------------ admin
    function setToken(address token, Kind kind, bool mintable_) external onlyOwner {
        tokenInfo[token] = TokenInfo(kind, kind != Kind.NONE && mintable_);
        emit TokenSet(token, kind, kind != Kind.NONE && mintable_);
    }

    function setHypePriceUsd18(uint256 price) external onlyOwner {
        hypePriceUsd18 = price;
        hypePriceUpdatedAt = block.timestamp;
        emit HypePriceSet(price);
    }

    function setHypeToken(address token) external onlyOwner {
        hypeToken = token;
        emit HypeTokenSet(token);
    }

    /// @notice HYPE's price in USD (18 decimals) for the seed target: the adapter's, when it has a usable
    /// one, else the owner's if it was set in the last day. ok is false when neither is usable.
    function hypePrice() public view returns (uint256 usd18, bool ok) {
        address h = hypeToken;
        if (h != address(0)) {
            try priceAdapter.priceOf(h) returns (uint256 p, bool good) {
                if (good && p != 0) return (p, true);
            } catch {}
        }
        if (hypePriceUsd18 != 0 && block.timestamp <= hypePriceUpdatedAt + 1 days) return (hypePriceUsd18, true);
        return (0, false);
    }

    function setPriceAdapter(IPriceAdapter adapter_) external onlyOwner {
        priceAdapter = adapter_;
        emit PriceAdapterSet(address(adapter_));
    }

    /// @notice Set the rebalancer. Turning Balanced on (from none) or off (to none) is immediate. Swapping
    /// one rebalancer for another waits REBALANCER_DELAY, so holders of Balanced baskets see the new
    /// contract and can leave before it may trade their baskets (audit 24 Dec).
    function setRebalancer(address rebalancer_) external onlyOwner {
        if (rebalancer == address(0) || rebalancer_ == address(0)) {
            rebalancer = rebalancer_;
            pendingRebalancer = address(0);
            emit RebalancerSet(rebalancer_);
            return;
        }
        pendingRebalancer = rebalancer_;
        pendingRebalancerAt = block.timestamp + REBALANCER_DELAY;
        emit RebalancerProposed(rebalancer_, pendingRebalancerAt);
    }

    /// @notice Owner: put the proposed rebalancer in place once its delay is over.
    function acceptRebalancer() external onlyOwner {
        address r = pendingRebalancer;
        if (r == address(0) || block.timestamp < pendingRebalancerAt) revert RebalancerNotDue();
        rebalancer = r;
        pendingRebalancer = address(0);
        emit RebalancerSet(r);
    }

    // ------------------------------------------------------------------ views
    function isInverse(address token) external view returns (bool) {
        return tokenInfo[token].kind == Kind.INVERSE;
    }

    function isOutcome(address token) external view returns (bool) {
        return tokenInfo[token].kind == Kind.OUTCOME;
    }

    function inverseLive(address token) public view returns (bool) {
        if (tokenInfo[token].kind != Kind.INVERSE) return false;
        try IInverseSeeded(token).seeded() returns (bool live) {
            return live;
        } catch {
            return false;
        }
    }

    function mintable(address token) external view returns (bool) {
        TokenInfo memory info = tokenInfo[token];
        if (info.kind == Kind.NONE || !info.mintable) return false;
        // An inverse token that has not seeded cannot go into a basket at all.
        if (info.kind == Kind.INVERSE && !inverseLive(token)) return false;
        return true;
    }

    /// @notice Seed target (USD, 18 decimals): the larger of 1 HYPE at the current HYPE price and
    /// $12 / smallest weight, so every first order clears Hyperliquid's $10 minimum. Inverse tokens add
    /// nothing here: a basket may only hold inverse tokens that are already live (owner's decision,
    /// 19 Dec 2026), and they seed on their own at $200.
    function seedTargetFor(address[] memory, uint16[] memory weightsBps) public view returns (uint256 target) {
        (target,) = hypePrice();
        uint256 smallest = type(uint256).max;
        for (uint256 i = 0; i < weightsBps.length; ++i) {
            if (weightsBps[i] < smallest) smallest = weightsBps[i];
        }
        if (smallest != type(uint256).max && smallest > 0) {
            uint256 need = Math.mulDiv(12e18, 10_000, smallest, Math.Rounding.Ceil);
            if (need > target) target = need;
        }
    }

    function basketCount() external view returns (uint256) {
        return baskets.length;
    }

    function compositionOf(address[] memory tokens) public pure returns (bytes32) {
        return keccak256(abi.encode(tokens));
    }

    function basketsWith(bytes32 composition) external view returns (address[] memory) {
        return _byComposition[composition];
    }

    /// @notice How far apart two weight lists are: half the sum of the differences (0–10_000).
    function weightGap(uint16[] memory a, uint16[] memory b) internal pure returns (uint256 gap) {
        for (uint256 i; i < a.length; ++i) {
            gap += a[i] > b[i] ? a[i] - b[i] : b[i] - a[i];
        }
        gap /= 2;
    }

    // ------------------------------------------------------------------ create
    function createBasket(NewBasket calldata p) external nonReentrant returns (address basket) {
        basket = _create(p, msg.sender, msg.sender, 0);
    }

    /// @notice Create a basket for `creator`, with the seed paid by the caller: the zap router, which
    /// buys the seed with dollars. Only the router the owner set may call it; the rules, the clone check
    /// and the seed check are exactly those of `createBasket`, and the creator gets the shares.
    function createBasketFor(NewBasket calldata p, address creator) external nonReentrant returns (address basket) {
        if (!isZapper[msg.sender] || creator == address(0)) revert NotZapper();
        basket = _create(p, creator, creator, 0);
    }

    /// @notice Create a basket from a shared seed (SPEC section 5): the zap router calls this for the
    /// shared-seeding contract. `creator` is whoever opened the seed; the shares go to `sharesTo` (the
    /// seeding contract), which splits them among the committers. `fixedRequiredUsd18` is the seed
    /// target fixed when the seed opened, so a later HYPE move cannot strand a filled seed; the
    /// variant-doubling minimum still applies at fill.
    function createSeededBasket(NewBasket calldata p, address creator, address sharesTo, uint256 fixedRequiredUsd18)
        external
        nonReentrant
        returns (address basket)
    {
        if (!isZapper[msg.sender] || creator == address(0) || sharesTo == address(0) || fixedRequiredUsd18 == 0) {
            revert NotZapper();
        }
        basket = _create(p, creator, sharesTo, fixedRequiredUsd18);
    }

    /// @notice Check a basket against every creation rule without creating it, and return the seed it
    /// needs (USD, 18 decimals). The shared-seeding contract calls this when a seed opens, so a basket
    /// that fails a creation rule at open never collects money. It does not promise fill-time prices
    /// or route liquidity; the seeder's 98% value check guards the fill. `p.seedAmounts` needs one entry per token
    /// (values are ignored).
    function previewCreate(NewBasket calldata p) external view returns (uint256 requiredUsd18) {
        (, requiredUsd18,) = _required(p, 0);
    }

    function setZapper(address zapper_, bool ok) external onlyOwner {
        isZapper[zapper_] = ok;
        emit ZapperSet(zapper_, ok);
    }

    /// The seed comes from msg.sender (the creator, or the zap router paying for them).
    function _create(NewBasket calldata p, address creator, address sharesTo, uint256 fixedRequiredUsd18)
        internal
        returns (address basket)
    {
        bytes32 composition = compositionOf(p.tokens);
        _dropEmptied(composition);
        (uint256 seedTarget, uint256 required,) = _required(p, fixedRequiredUsd18);
        // A shared seed's target is the money committed; the 1% seed fee comes out of it and the
        // legs are bought at market, so what arrives is a little less. The seeding contract already
        // refuses a fill worth under 98% of the dollars it spent; here a shared seed must reach 97%
        // of its target (1% fee plus 2% for prices), so a filled seed is never stranded by its fee.
        if (fixedRequiredUsd18 != 0) required = required * SHARED_SEED_MIN_BPS / 10_000;
        uint256 seedUsd = _checkSeed(p.tokens, p.weightsBps, p.seedAmounts, required);

        BasketVault vault = BasketVault(Clones.clone(vaultImplementation));
        vault.initialize(p.name, p.symbol, p.tokens, p.weightsBps, creator, p.creatorFeeBps, p.mode, p.thesis);
        basket = address(vault);
        for (uint256 i; i < p.tokens.length; ++i) {
            IERC20 t = IERC20(p.tokens[i]);
            uint256 before = t.balanceOf(basket);
            t.safeTransferFrom(msg.sender, basket, p.seedAmounts[i]);
            uint256 got = t.balanceOf(basket) - before;
            if (got != p.seedAmounts[i]) revert BadTransfer(p.tokens[i], p.seedAmounts[i], got);
        }
        vault.seed(p.seedAmounts, Math.mulDiv(seedUsd, 1e18, INITIAL_SHARE_USD), sharesTo);

        baskets.push(basket);
        isBasket[basket] = true;
        basketSeedTargetUsd[basket] = seedTarget;
        emit SeedTargetFixed(basket, seedTarget);
        _byComposition[composition].push(basket);
        emit BasketCreated(basket, creator, composition, p.name, p.symbol, p.tokens, p.weightsBps, seedUsd, p.mode);
    }

    function _checkRules(NewBasket calldata p) internal view {
        uint256 nameLen = bytes(p.name).length;
        uint256 symLen = bytes(p.symbol).length;
        if (nameLen == 0 || nameLen > MAX_NAME_BYTES || symLen == 0 || symLen > MAX_SYMBOL_BYTES) revert BadName();
        uint256 thesisLen = bytes(p.thesis).length;
        if (thesisLen < MIN_THESIS_BYTES || thesisLen > MAX_THESIS_BYTES) revert BadThesis(thesisLen);
        uint256 n = p.tokens.length;
        if (n < MIN_TOKENS || n > MAX_TOKENS) revert BadTokenCount(n);
        if (p.weightsBps.length != n || p.seedAmounts.length != n) revert LengthMismatch();
        if (p.creatorFeeBps > MAX_CREATOR_FEE_BPS) revert CreatorFeeTooHigh(p.creatorFeeBps);

        uint256 sum;
        uint256 stocks;
        uint256 cryptoBps;
        uint256 outcomeBps;
        for (uint256 i; i < n; ++i) {
            if (i > 0 && p.tokens[i] <= p.tokens[i - 1]) revert NotSorted(i);
            TokenInfo memory info = tokenInfo[p.tokens[i]];
            if (info.kind == Kind.NONE || !info.mintable) revert NotAllowed(p.tokens[i]);
            // Only inverse tokens that are already live: a basket's money must never sit waiting on
            // another seed, and every leg trades from the moment the basket exists.
            if (info.kind == Kind.INVERSE && !inverseLive(p.tokens[i])) revert InverseNotLive(p.tokens[i]);
            uint16 w = p.weightsBps[i];
            if (w < MIN_WEIGHT_BPS || w > MAX_WEIGHT_BPS) revert BadWeight(i, w);
            sum += w;
            if (info.kind == Kind.CRYPTO) {
                cryptoBps += w;
            } else if (info.kind == Kind.OUTCOME) {
                // An outcome token settles to $1 or $0 on a fixed date, so it is a small slice: 5% each,
                // 10% together, never counted toward the stocks a basket needs. Wild and Balanced
                // baskets both take it (owner's decision, 22 Dec 2026); dollars reach it through the
                // outcome desk (OutcomeZap), which mints it first.
                if (w > MAX_OUTCOME_BPS) revert BadWeight(i, w);
                outcomeBps += w;
            } else {
                stocks++;
            }
        }
        if (sum != 10_000) revert WeightsNotFull(sum);
        if (stocks < MIN_STOCKS) revert TooFewStocks(stocks);
        if (cryptoBps > MAX_CRYPTO_BPS) revert TooMuchCrypto(cryptoBps);
        if (outcomeBps > MAX_OUTCOMES_BPS) revert TooMuchOutcome(outcomeBps);
    }

    /// Every creation rule, and the seed the basket needs. One path for `previewCreate` and every way
    /// of creating a basket, so the preview can never disagree with creation.
    /// @return seedTarget the target fixed for this basket (`fixedRequiredUsd18` if given)
    /// @return required the larger of the target and the variant-doubling minimum
    /// @return live how many live baskets already hold exactly these stocks
    function _required(NewBasket calldata p, uint256 fixedRequiredUsd18)
        internal
        view
        returns (uint256 seedTarget, uint256 required, uint256 live)
    {
        if (p.mode == BasketVault.Mode.REBALANCER && rebalancer == address(0)) revert ModeNotLive();
        _checkRules(p);
        seedTarget = fixedRequiredUsd18;
        if (seedTarget == 0) {
            (, bool hypeOk) = hypePrice();
            if (!hypeOk) revert HypePriceStale();
            seedTarget = seedTargetFor(p.tokens, p.weightsBps);
        }
        live = _liveVariants(compositionOf(p.tokens), p.weightsBps);
        uint256 variantMin = minSeedFor(live);
        required = seedTarget > variantMin ? seedTarget : variantMin;
    }

    /// Variations of the same stocks: at most MAX_VARIANTS live ones, each at least MIN_GAP_BPS apart in
    /// weights from every live one. A basket whose creator has redeemed everything (only the dead
    /// shares are left) is no longer live: it frees its slot and its weights.
    function _liveVariants(bytes32 composition, uint16[] calldata weights_) internal view returns (uint256 live) {
        address[] storage same = _byComposition[composition];
        for (uint256 i; i < same.length; ++i) {
            BasketVault b = BasketVault(same[i]);
            if (b.totalSupply() <= b.DEAD_SHARES()) continue;
            uint256 gap = weightGap(weights_, b.weights());
            if (gap < MIN_GAP_BPS) revert BasketTooSimilar(same[i], gap);
            ++live;
        }
        if (live >= MAX_VARIANTS) revert TooManyVariants();
    }

    /// Emptied baskets are dropped from the list at each creation, so creating and emptying baskets
    /// can't grow it without bound (they still exist and redeem; they just stop counting).
    function _dropEmptied(bytes32 composition) internal {
        address[] storage same = _byComposition[composition];
        uint256 i;
        while (i < same.length) {
            BasketVault b = BasketVault(same[i]);
            if (b.totalSupply() <= b.DEAD_SHARES()) {
                same[i] = same[same.length - 1];
                same.pop();
            } else {
                ++i;
            }
        }
    }

    /// @notice The seed a new basket needs when `live` baskets already hold the same stocks: $10 for the
    /// first, doubling for each variation after it ($20, $40, $80, $160). Variations stay possible,
    /// but filling a stock set with junk to block others gets expensive fast.
    function minSeedFor(uint256 live) public pure returns (uint256) {
        return MIN_SEED_USD << live;
    }

    /// @notice How many live baskets hold exactly these stocks, and the seed the next one needs.
    function variantsOf(address[] memory tokens) external view returns (uint256 live, uint256 nextMinSeedUsd) {
        address[] storage same = _byComposition[compositionOf(tokens)];
        for (uint256 i; i < same.length; ++i) {
            BasketVault b = BasketVault(same[i]);
            if (b.totalSupply() > b.DEAD_SHARES()) ++live;
        }
        nextMinSeedUsd = live >= MAX_VARIANTS ? type(uint256).max : minSeedFor(live);
    }

    /// @return total the seed's value in USD (18 decimals)
    function _checkSeed(address[] calldata tokens_, uint16[] calldata weights_, uint256[] calldata amounts, uint256 minSeed)
        internal
        view
        returns (uint256 total)
    {
        uint256 n = tokens_.length;
        uint256[] memory values = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            (uint256 px, bool ok) = priceAdapter.priceOf(tokens_[i]);
            if (!ok || px == 0) revert NoPrice(tokens_[i]);
            values[i] = Math.mulDiv(amounts[i], px, 10 ** IERC20Metadata(tokens_[i]).decimals());
            total += values[i];
        }
        if (total < minSeed) revert SeedTooSmall(total);
        for (uint256 i; i < n; ++i) {
            uint256 actual = Math.mulDiv(values[i], 10_000, total);
            uint256 d = actual > weights_[i] ? actual - weights_[i] : weights_[i] - actual;
            if (d > SEED_TOLERANCE_BPS) revert SeedOffWeights(i, actual, weights_[i]);
        }
    }
}
