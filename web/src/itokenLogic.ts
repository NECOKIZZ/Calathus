// Pure i token receipt rules with no chain, wallet or browser imports, so they can be unit tested
// with plain node. itokens.ts sends the transactions and uses these to report what happened.
import { parseAbi, parseEventLogs, type Address, type TransactionReceipt } from "viem";

export const itokenEvents = parseAbi([
  "event MintQueued(uint256 indexed id, address indexed payer, address indexed receiver, uint256 usd)",
  "event Minted(address indexed payer, address indexed receiver, uint256 usd, uint256 shares, uint256 tradeCost)",
  "event Redeemed(address indexed owner, address indexed receiver, uint256 shares, uint256 payout, uint256 exitFee, uint256 lowCashFee, uint256 tradeCost)",
  "event RedeemQueued(uint256 indexed id, address indexed owner, address indexed receiver, uint256 shares)",
]);

type Rc = Pick<TransactionReceipt, "logs"> | null;

/** What a buy's receipt says happened: shares bought now, or the id of the buy that waits. The
 *  simulation before sending only guesses; money can start moving between the simulation and the
 *  block, so the screen reports from the receipt. */
export function buyResult(rc: Rc, token: Address, owner: Address): { shares: bigint; queueId: bigint | null } {
  const logs = rc ? rc.logs.filter((l) => l.address.toLowerCase() === token.toLowerCase()) : [];
  const queued = parseEventLogs({ abi: itokenEvents, eventName: "MintQueued", logs }).find((l) => l.args.payer.toLowerCase() === owner.toLowerCase());
  if (queued) return { shares: 0n, queueId: queued.args.id };
  const minted = parseEventLogs({ abi: itokenEvents, eventName: "Minted", logs }).find((l) => l.args.payer.toLowerCase() === owner.toLowerCase());
  return { shares: minted?.args.shares ?? 0n, queueId: null };
}

/** What a sale's receipt says happened: dollars paid now and shares that wait in the sale queue. */
export function sellResult(rc: Rc, token: Address, owner: Address): { paidUsd: bigint; queuedShares: bigint } {
  const logs = rc ? rc.logs.filter((l) => l.address.toLowerCase() === token.toLowerCase()) : [];
  const paidUsd = parseEventLogs({ abi: itokenEvents, eventName: "Redeemed", logs })
    .filter((l) => l.args.owner.toLowerCase() === owner.toLowerCase())
    .reduce((a, l) => a + l.args.payout, 0n);
  const queuedShares = parseEventLogs({ abi: itokenEvents, eventName: "RedeemQueued", logs })
    .filter((l) => l.args.owner.toLowerCase() === owner.toLowerCase())
    .reduce((a, l) => a + l.args.shares, 0n);
  return { paidUsd, queuedShares };
}

