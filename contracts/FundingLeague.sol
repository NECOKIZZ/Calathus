// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {BasketVault} from "./BasketVault.sol";
import {IPriceAdapter} from "./interfaces/IPriceAdapter.sol";

interface IZapOut {
    function zapOut(address basket, uint256 shares, uint16[] calldata firstBps, uint256 minUsdOut, address receiver)
        external
        returns (uint256 usdOut);
}

interface IFactoryBaskets {
    function isBasket(address) external view returns (bool);
    function priceAdapter() external view returns (IPriceAdapter);
}

/// @title FundingLeague: stake basket shares, pay a small funding fee, win the week (spec §4).
/// @notice
/// - **Stake** shares of any basket. A stake starts counting at the NEXT round, so nobody joins once a
///   winner is visible. Each stake is its own position (an id), so adding more never disturbs one
///   that's already counting.
/// - **Funding:** while counted, a stake pays `fundingPpm` of its staked shares per round (0.14% a week
///   = 0.02% a day), in shares. A round's funding is its pot.
/// - **Settlement (v1, spec §4.7):** after the round ends, the keeper sells each basket's pot shares for
///   dollars through the zap router, and submits the prizes it computed off-chain with the open-source
///   engine (inputs committed by hash). On chain the contract enforces conservation (prizes + take =
///   the pot's dollars), the take (10%: half protocol, half season), that only baskets with counted
///   stake win, and that staked shares always go back to their owners. The creator of each winning
///   basket gets 5% of its prize; the rest goes to its stakers by stake.
/// - **Leaving:** unstake any time. Funding stops at once, pro rata. You give up the prizes of rounds
///   not yet settled, and your share of them goes to the others in your basket.
/// - **Void:** the keeper may void a round (e.g. fewer than 4 eligible baskets, a paused token), and
///   anyone may once it's 3 days past its end unsettled.
/// - **Safeguards (audit 23 Dec):** a pot never sells for under 90% of its value at the factory's
///   price adapter, whatever minimum the keeper passes; and prizes wait a day after the keeper
///   submits them, during which the owner can send them back (`challenge`). Anyone finalizes after. A void round charges no funding, except in a
///   basket whose pot was already sold before the void: those dollars roll into the next round's pot.
/// Rounds are fixed weeks from `genesis` (a Monday at the US open, 13:30 UTC).
contract FundingLeague is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant ROUND = 7 days;
    uint256 public constant SETTLE_WINDOW = 3 days;
    uint256 public constant PPM = 1_000_000;
    uint256 public constant MAX_FUNDING_PPM = 5_000; // never more than 0.5% a week
    uint256 public constant TAKE_BPS = 1_000; //        10% of the pot: 5% protocol, 5% season
    uint256 public constant CREATOR_BPS = 500; //       5% of a winning basket's prize
    uint256 public constant MAX_BASKETS = 200; //       baskets that can be in the League at once (settlement loops them)
    uint256 public constant MIN_OUT_BPS = 9_000; //     a pot never sells for under 90% of its value at the price adapter
    uint256 public constant CHALLENGE_WINDOW = 1 days; // submitted prizes wait this long before they pay

    IERC20 public immutable usd;
    address public immutable factory;
    IZapOut public immutable zap;
    uint64 public immutable genesis;
    uint256 public immutable fundingPpm;

    address public keeper;
    address public feeTo;
    address public season;
    uint256 public minStake = 1e18; // one share (a new basket's share starts at $10): dust can't fill the League

    struct Position {
        address owner;
        address basket;
        uint128 principal; //    shares staked; funding and prizes are always computed on this
        uint128 paid; //         funding taken so far (shares); what's left is principal - paid
        uint32 start; //         first round it counts in
        uint32 claimedThrough; // last round already accounted (start - 1 before any)
    }

    uint256 public nextId = 1;
    mapping(uint256 => Position) public positions;

    // per basket
    address[] public leagueBaskets;
    mapping(address => bool) public inLeague;
    mapping(address => uint256) public active; //                       counted principal, as of activeRound
    mapping(address => uint32) public activeRound; //                   last round `eligible` was rolled to
    mapping(address => mapping(uint32 => uint256)) public joining; //   principal that starts counting in a round
    mapping(address => mapping(uint32 => uint256)) public eligible; //  counted principal in a round (leavers removed)
    mapping(address => mapping(uint32 => uint256)) public leftover; //  funding paid by leavers in a round (shares)
    mapping(address => mapping(uint32 => uint256)) public prizeFor; //  dollars for a basket's stakers in a round
    mapping(address => mapping(uint32 => bool)) public sold; //         a basket's pot for a round has been sold
    mapping(uint32 => uint256) public potUsdOf; //                     dollars the round's pots sold for

    // per round
    enum Status {
        OPEN,
        SETTLED,
        VOID,
        PROPOSED // prizes submitted, waiting out the challenge window
    }

    mapping(uint32 => Status) public status;
    mapping(uint32 => uint256) public proposedAt; //                   when the keeper submitted round r's prizes
    mapping(uint32 => bytes32) public proposedHash; //                 their inputs hash
    mapping(address => mapping(uint32 => uint256)) public cutFor; //   the creator's 5%, paid when the round finalizes
    mapping(address => uint256) public owedUsd; //                     dollars USDC wouldn't deliver (a blocked receiver), claimable
    uint32 public finalizedThrough; // every round up to here is settled or void (rounds start at 1)

    event Staked(uint256 indexed id, address indexed owner, address indexed basket, uint256 shares, uint32 start);
    event Unstaked(uint256 indexed id, address indexed owner, uint256 sharesBack, uint256 fundingPaid);
    event Claimed(uint256 indexed id, address indexed owner, uint256 usdPaid, uint256 fundingPaid);
    event PotSold(uint32 indexed round, address indexed basket, uint256 shares, uint256 usdOut);
    event Settled(uint32 indexed round, uint256 potUsd, uint256 take, bytes32 inputsHash);
    event Proposed(uint32 indexed round, uint256 potUsd, bytes32 inputsHash, uint256 payableAt);
    event Challenged(uint32 indexed round);
    event SetAside(address indexed receiver, uint256 usd);
    event OwedClaimed(address indexed receiver, address to, uint256 usd);
    event Voided(uint32 indexed round, address by);
    event KeeperSet(address keeper);
    event Pruned(address indexed basket);
    event TakeTo(address feeTo, address season);

    error NotBasket();
    error ZeroAmount();
    error NotOwner();
    error NotKeeper();
    error RoundNotOver(uint32 round);
    error WrongRound(uint32 round);
    error TooEarlyToVoid(uint32 round);
    error BadPrizes();
    error TooManyBaskets();
    error PotNotSold(address basket);
    error NoPrice(address token);
    error NotProposed(uint32 round);
    error ChallengeOpen(uint32 round);

    constructor(
        address owner_,
        IERC20 usd_,
        address factory_,
        IZapOut zap_,
        uint64 genesis_,
        uint256 fundingPpm_,
        address keeper_,
        address feeTo_,
        address season_
    ) Ownable(owner_) {
        require(fundingPpm_ <= MAX_FUNDING_PPM, "funding too high");
        usd = usd_;
        factory = factory_;
        zap = zap_;
        genesis = genesis_;
        fundingPpm = fundingPpm_;
        keeper = keeper_;
        feeTo = feeTo_;
        season = season_;
    }

    // ------------------------------------------------------------------ owner
    function setKeeper(address k) external onlyOwner {
        keeper = k;
        emit KeeperSet(k);
    }

    function setMinStake(uint256 m) external onlyOwner {
        minStake = m;
    }

    function setTakeTo(address feeTo_, address season_) external onlyOwner {
        (feeTo, season) = (feeTo_, season_);
        emit TakeTo(feeTo_, season_);
    }

    // ------------------------------------------------------------------ time
    /// @notice The round in progress: 1 from genesis for a week, then 2, …; 0 before genesis.
    function currentRound() public view returns (uint32) {
        if (block.timestamp < genesis) return 0;
        return uint32((block.timestamp - genesis) / ROUND + 1);
    }

    function roundStart(uint32 r) public view returns (uint256) {
        return genesis + uint256(r - 1) * ROUND;
    }

    function roundEnd(uint32 r) public view returns (uint256) {
        return genesis + uint256(r) * ROUND;
    }

    // ------------------------------------------------------------------ stake
    function stake(address basket, uint256 shares) external nonReentrant returns (uint256 id) {
        if (!IFactoryBaskets(factory).isBasket(basket)) revert NotBasket();
        if (shares < minStake || shares > type(uint128).max) revert ZeroAmount();
        if (!inLeague[basket]) {
            if (leagueBaskets.length >= MAX_BASKETS) revert TooManyBaskets();
            inLeague[basket] = true;
            leagueBaskets.push(basket);
            activeRound[basket] = currentRound();
        }
        _roll(basket);
        IERC20(basket).safeTransferFrom(msg.sender, address(this), shares);
        uint32 start = currentRound() + 1;
        id = nextId++;
        positions[id] = Position(msg.sender, basket, uint128(shares), 0, start, start - 1);
        joining[basket][start] += shares;
        emit Staked(id, msg.sender, basket, shares, start);
    }

    // ------------------------------------------------------------------ claim
    /// @notice Collect a position's prizes from every finalized round, and account its funding.
    function claim(uint256 id) public nonReentrant returns (uint256 usdPaid) {
        Position storage p = positions[id];
        if (p.owner != msg.sender) revert NotOwner();
        uint256 funding;
        (usdPaid, funding) = _settle(p);
        _payUsd(p.owner, usdPaid);
        emit Claimed(id, p.owner, usdPaid, funding);
    }

    /// @notice What a position would get by claiming now: dollars won, and shares it still has.
    function claimable(uint256 id) external view returns (uint256 usdOwed, uint256 sharesLeft) {
        Position memory p = positions[id];
        uint256 paid = p.paid;
        for (uint32 r = p.claimedThrough + 1; r <= finalizedThrough; ++r) {
            if (r < p.start || !_charged(p.basket, r)) continue;
            if (status[r] == Status.SETTLED) usdOwed += Math.mulDiv(prizeFor[p.basket][r], p.principal, eligible[p.basket][r]);
            paid += _charge(p.principal);
        }
        sharesLeft = p.principal > paid ? p.principal - paid : 0;
    }

    /// Prizes and funding for finalized rounds. Funding of settled rounds was already sold from the pot,
    /// so here it is only recorded against the position.
    function _settle(Position storage p) private returns (uint256 usdOwed, uint256 funding) {
        uint32 to = finalizedThrough;
        for (uint32 r = p.claimedThrough + 1; r <= to; ++r) {
            if (r < p.start || !_charged(p.basket, r)) continue;
            if (status[r] == Status.SETTLED) usdOwed += Math.mulDiv(prizeFor[p.basket][r], p.principal, eligible[p.basket][r]);
            funding += _charge(p.principal);
        }
        if (to > p.claimedThrough) p.claimedThrough = to;
        uint256 room = p.principal - p.paid;
        if (funding > room) funding = room;
        p.paid += uint128(funding);
    }

    /// Whether a finalized round charged funding in a basket: always when settled; when void, only if
    /// that basket's pot had already been sold (its dollars then roll into the next round's pot).
    function _charged(address b, uint32 r) private view returns (bool) {
        return status[r] == Status.SETTLED || (status[r] == Status.VOID && sold[b][r]);
    }

    /// One round's funding on a principal, rounded up: the pot is the floor of the total, so stakers
    /// together always pay at least what the pot sold, and the League never runs short.
    function _charge(uint256 shares) private view returns (uint256) {
        return Math.mulDiv(shares, fundingPpm, PPM, Math.Rounding.Ceil);
    }

    // ------------------------------------------------------------------ unstake
    /// @notice Take the position out: prizes of finalized rounds are paid, funding stops now (pro rata
    /// for the round in progress), and the rest of the shares come back.
    function unstake(uint256 id) external nonReentrant returns (uint256 sharesBack, uint256 usdPaid) {
        Position storage p = positions[id];
        if (p.owner != msg.sender) revert NotOwner();
        address b = p.basket;
        _roll(b);
        uint256 fundingSettled;
        (usdPaid, fundingSettled) = _settle(p);
        uint256 pr = p.principal;
        uint256 room = pr - p.paid;
        uint32 now_ = currentRound();
        uint256 extra; // funding for rounds this position counted in that aren't finalized yet
        if (p.start > now_) {
            joining[b][p.start] -= pr; // never counted: no funding
        } else {
            for (uint32 r = p.claimedThrough + 1; r <= now_; ++r) {
                if (r < p.start) continue;
                // ended but unsettled rounds: full funding; the round in progress: pro rata
                uint256 f = r < now_ ? _charge(pr) : Math.mulDiv(_charge(pr), block.timestamp - roundStart(r), ROUND, Math.Rounding.Ceil);
                if (f > room - extra) f = room - extra;
                extra += f;
                eligible[b][r] -= pr; // your part of these rounds' prizes goes to the others in the basket
                // your funding still goes to a pot: this round's, or the round in progress if this one's pot is already sold
                if (sold[b][r]) leftover[b][now_] += f;
                else leftover[b][r] += f;
            }
            active[b] -= pr;
        }
        sharesBack = room - extra;
        delete positions[id];
        if (sharesBack != 0) IERC20(b).safeTransfer(msg.sender, sharesBack);
        _payUsd(msg.sender, usdPaid); // a blocked wallet still gets its shares back
        emit Unstaked(id, msg.sender, sharesBack, fundingSettled + extra);
    }

    /// Bring a basket's per-round counted stake up to the current round.
    function _roll(address b) private {
        uint32 now_ = currentRound();
        uint32 from = activeRound[b];
        uint256 a = active[b];
        for (uint32 r = from + 1; r <= now_; ++r) {
            a += joining[b][r];
            eligible[b][r] = a;
        }
        if (now_ > from) {
            active[b] = a;
            activeRound[b] = now_;
        }
    }

    // ------------------------------------------------------------------ settle
    /// @notice The round's funding (in each basket's shares) waiting to be sold: counted stake × rate,
    /// plus what leavers paid.
    function potShares(address b, uint32 r) public view returns (uint256) {
        return Math.mulDiv(eligibleIn(b, r), fundingPpm, PPM) + leftover[b][r];
    }

    /// @notice A basket's counted stake in a round, including stakes that started counting since the
    /// basket was last touched.
    function eligibleIn(address b, uint32 r) public view returns (uint256 e) {
        uint32 from = activeRound[b];
        if (r <= from) return eligible[b][r];
        e = active[b];
        for (uint32 i = from + 1; i <= r; ++i) e += joining[b][i];
    }

    /// @notice Keeper, step 1 (in batches): sell round `r`'s pot shares of some League baskets for dollars.
    /// @param baskets    which baskets to sell now
    /// @param minUsdOut  per basket, the least its pot may sell for
    /// @param firstBps   per basket, the route split for the sale (see ZapRouter)
    function sellPots(uint32 r, address[] calldata baskets, uint256[] calldata minUsdOut, uint16[][] calldata firstBps)
        external
        nonReentrant
    {
        if (msg.sender != keeper) revert NotKeeper();
        if (r != finalizedThrough + 1) revert WrongRound(r);
        if (block.timestamp < roundEnd(r)) revert RoundNotOver(r);
        if (minUsdOut.length != baskets.length || firstBps.length != baskets.length) revert BadPrizes();
        for (uint256 i; i < baskets.length; ++i) {
            address b = baskets[i];
            if (!inLeague[b] || sold[b][r]) revert BadPrizes();
            _roll(b);
            sold[b][r] = true;
            uint256 sh = potShares(b, r);
            if (sh == 0) continue;
            uint256 floor = _floorUsd(b, sh);
            IERC20(b).forceApprove(address(zap), sh);
            uint256 out = zap.zapOut(b, sh, firstBps[i], minUsdOut[i] > floor ? minUsdOut[i] : floor, address(this));
            potUsdOf[r] += out;
            emit PotSold(r, b, sh, out);
        }
    }

    /// @notice Keeper, step 2: once every pot of round `r` is sold, submit the prizes the engine computed.
    /// They pay out after CHALLENGE_WINDOW (`finalizeRound`); until then the owner can send them back.
    /// @param prizes     dollars per League basket (in `leagueBaskets` order), before the creator's 5%
    /// @param inputsHash a hash of the published inputs (prices, stakes, baskets), so anyone can recompute
    function settle(uint32 r, uint256[] calldata prizes, bytes32 inputsHash) external nonReentrant {
        if (msg.sender != keeper) revert NotKeeper();
        if (r != finalizedThrough + 1 || status[r] != Status.OPEN) revert WrongRound(r);
        if (block.timestamp < roundEnd(r)) revert RoundNotOver(r);
        uint256 n = leagueBaskets.length;
        if (prizes.length != n) revert BadPrizes();
        for (uint256 i; i < n; ++i) {
            address b = leagueBaskets[i];
            _roll(b);
            if (!sold[b][r] && potShares(b, r) != 0) revert PotNotSold(b);
        }
        uint256 potUsd = potUsdOf[r];
        uint256 take = potUsd * TAKE_BPS / 10_000;
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            if (prizes[i] == 0) continue;
            address b = leagueBaskets[i];
            if (eligible[b][r] == 0) revert BadPrizes(); // only baskets with counted stake can win
            uint256 cut = prizes[i] * CREATOR_BPS / 10_000;
            prizeFor[b][r] = prizes[i] - cut;
            cutFor[b][r] = cut;
            sum += prizes[i];
        }
        // conservation: every dollar of the pot is either a prize or the take
        if (sum + take != potUsd) revert BadPrizes();
        status[r] = Status.PROPOSED;
        proposedAt[r] = block.timestamp;
        proposedHash[r] = inputsHash;
        emit Proposed(r, potUsd, inputsHash, block.timestamp + CHALLENGE_WINDOW);
    }

    /// @notice Pay a submitted round once its challenge window is over: creators' cuts and the take
    /// go out, and stakers can claim. Anyone may call it.
    function finalizeRound(uint32 r) external nonReentrant {
        if (r != finalizedThrough + 1 || status[r] != Status.PROPOSED) revert NotProposed(r);
        if (block.timestamp < proposedAt[r] + CHALLENGE_WINDOW) revert ChallengeOpen(r);
        uint256 n = leagueBaskets.length;
        for (uint256 i; i < n; ++i) {
            address b = leagueBaskets[i];
            uint256 cut = cutFor[b][r];
            _payUsd(BasketVault(b).creator(), cut); // a blocked creator can't hold up the round
        }
        uint256 potUsd = potUsdOf[r];
        uint256 take = potUsd * TAKE_BPS / 10_000;
        uint256 half = take / 2;
        _payUsd(feeTo, half);
        _payUsd(season, take - half);
        status[r] = Status.SETTLED;
        finalizedThrough = r;
        emit Settled(r, potUsd, take, proposedHash[r]);
    }

    /// Pay dollars, or set them aside if USDC won't deliver them (a blocked receiver).
    function _payUsd(address to, uint256 amount) private {
        if (amount != 0 && !usd.trySafeTransfer(to, amount)) {
            owedUsd[to] += amount;
            emit SetAside(to, amount);
        }
    }

    /// @notice Collect dollars set aside for you when a payout couldn't reach you.
    function claimOwed(address to) external nonReentrant returns (uint256 amount) {
        amount = owedUsd[msg.sender];
        if (amount == 0) revert ZeroAmount();
        owedUsd[msg.sender] = 0;
        usd.safeTransfer(to, amount);
        emit OwedClaimed(msg.sender, to, amount);
    }

    /// @notice Owner: send back prizes submitted for round `r` before they pay. The pots stay sold; the
    /// keeper submits again (or voids the round).
    function challenge(uint32 r) external onlyOwner nonReentrant {
        if (status[r] != Status.PROPOSED) revert NotProposed(r);
        uint256 n = leagueBaskets.length;
        for (uint256 i; i < n; ++i) {
            address b = leagueBaskets[i];
            prizeFor[b][r] = 0;
            cutFor[b][r] = 0;
        }
        status[r] = Status.OPEN;
        proposedAt[r] = 0;
        emit Challenged(r);
    }

    /// The least a pot of `sh` shares of `b` may sell for: MIN_OUT_BPS of what its holdings are worth
    /// at the factory's price adapter, in the League's dollar token.
    function _floorUsd(address b, uint256 sh) private view returns (uint256) {
        IPriceAdapter pa = IFactoryBaskets(factory).priceAdapter();
        address[] memory ts = BasketVault(b).tokens();
        uint256[] memory amts = BasketVault(b).previewRedeem(sh);
        uint256 v; // USD, 18 decimals
        for (uint256 i; i < ts.length; ++i) {
            if (amts[i] == 0) continue;
            (uint256 px, bool ok) = pa.priceOf(ts[i]);
            if (!ok || px == 0) revert NoPrice(ts[i]);
            v += Math.mulDiv(amts[i], px, 10 ** IERC20Metadata(ts[i]).decimals());
        }
        return Math.mulDiv(v, MIN_OUT_BPS, 10_000 * 10 ** (18 - IERC20Metadata(address(usd)).decimals()));
    }

    /// @notice Void the next round to finalize: the keeper any time after it ends, anyone once it's
    /// SETTLE_WINDOW past its end. Its funding isn't charged; what leavers paid rolls to the next round.
    function voidRound(uint32 r) external nonReentrant {
        // a submitted round voids only after the owner challenges it
        if (r != finalizedThrough + 1 || status[r] == Status.PROPOSED) revert WrongRound(r);
        if (block.timestamp < roundEnd(r)) revert RoundNotOver(r);
        if (msg.sender != keeper && block.timestamp < roundEnd(r) + SETTLE_WINDOW) revert TooEarlyToVoid(r);
        uint256 n = leagueBaskets.length;
        for (uint256 i; i < n; ++i) {
            address b = leagueBaskets[i];
            _roll(b);
            uint256 l = leftover[b][r];
            if (l != 0 && !sold[b][r]) {
                leftover[b][r] = 0;
                leftover[b][r + 1] += l;
            }
        }
        // dollars from pots already sold before the void roll into the next round's pot
        potUsdOf[r + 1] += potUsdOf[r];
        potUsdOf[r] = 0;
        status[r] = Status.VOID;
        finalizedThrough = r;
        emit Voided(r, msg.sender);
    }

    /// @notice Anyone can take a basket out of the League's list once nothing of it is left to settle:
    /// no counted or joining stake, and nothing in the pots of rounds not yet finalized. It frees a slot
    /// (MAX_BASKETS) and keeps settlement cheap. Staking again puts it back.
    function prune(address b) external nonReentrant {
        if (!inLeague[b]) revert NotBasket();
        _roll(b);
        uint32 now_ = currentRound();
        if (active[b] != 0 || joining[b][now_ + 1] != 0) revert BadPrizes();
        for (uint32 r = finalizedThrough + 1; r <= now_; ++r) {
            if (eligible[b][r] != 0 || (leftover[b][r] != 0 && !sold[b][r])) revert BadPrizes();
        }
        inLeague[b] = false;
        uint256 n = leagueBaskets.length;
        for (uint256 i; i < n; ++i) {
            if (leagueBaskets[i] == b) {
                leagueBaskets[i] = leagueBaskets[n - 1];
                leagueBaskets.pop();
                break;
            }
        }
        emit Pruned(b);
    }

    function leagueBasketCount() external view returns (uint256) {
        return leagueBaskets.length;
    }
}
