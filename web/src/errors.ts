// Every failure the app shows goes through reasonOf(): a contract's own error in plain words, a
// token's require message as written, and never a bare "Error" or a hex code. A revert whose error
// the call's ABI didn't list is still named, from ERROR_SELECTORS (generated from contracts/).
import { decodeAbiParameters } from "viem";
import { isRateLimit } from "./rpc";
import { ERROR_SELECTORS } from "./errorSelectors";

// the contracts' own errors, in plain words
export const REASONS: Record<string, string> = {
  BadName: "The name or ticker isn't allowed. Use 2–32 characters and a 2–8 letter ticker.",
  BadTokenCount: "A basket holds 2 to 10 stocks and iTokens.",
  TooFewStocks: "A basket needs at least 2 stocks or funds.",
  BadWeight: "Each weight must be between 5% and 50%.",
  WeightsNotFull: "The weights must add up to 100%.",
  NotAllowed: "One of these stocks isn't allowed in baskets on this chain.",
  BasketTooSimilar: "A basket with these stocks and almost these weights already exists. Change a weight or a stock.",
  TooManyVariants: "There are already too many baskets of exactly these stocks.",
  NoPrice: "One of these stocks has no usable price right now (markets closed or paused). Try again later.",
  SeedTooSmall: "The seed is under this basket's minimum. Raise it to the amount shown.",
  SeedOffWeights: "The seed doesn't match the weights at today's prices. Try again.",
  BadThesis: "The thesis has to be 40 to 1,000 characters.",
  CreatorFeeTooHigh: "The creator fee is above the most a basket allows.",
  BadTransfer: "A token moved less than expected (a fee-on-transfer token?).",
  ZeroShares: "Enter more than zero shares.",
  TooMuch: "Prices moved: minting now needs more than you allowed. Try again.",
  TooLittle: "Redeeming now gives less than expected. Try again.",
  NotMintable: "One of this basket's stocks is paused for new mints. You can still redeem.",
  ModeNotLive: "That basket mode isn't live yet.",
  TooFewShares: "Prices moved more than your 1% limit before the mint landed. Nothing was spent; try again.",
  TooLittleOut: "Prices moved more than your 1% limit before the redeem landed. Nothing was redeemed; try again.",
  TokenUnavailable: "One of this basket's stocks is paused right now, so you can't redeem for dollars right now. Redeem for the stocks instead.",
  NoPool: "One of these stocks has no dollar pool on the router yet, so dollars can't be swapped into it. Mint with the stocks instead.",
  InverseNotLive: "One of these iTokens hasn't finished its $200 seed yet. Only seeded iTokens can go into a basket.",
  TooMuchOutcome: "Outcome tokens can be at most 10% of a basket together, 5% each.",
  NoOutcomeLeg: "That basket holds no outcome token, so it needs no outcome order.",
  NotReady: "The outcome tokens haven't filled yet. Give it a minute.",
  NotWaiting: "That order has already filled or come back.",
  NotOutcomeZap: "Only the outcome desk can create a basket for someone else.",
  NotOutcome: "That holding isn't an outcome token.",
  HypePriceStale: "Basket creation is paused until today's HYPE price is posted. Try again soon.",
  NothingOwed: "Nothing is owed to this wallet here.",
  AlreadySeeded: "This has already been seeded.",
  // shared seeds (BasketSeeder)
  TooSmall: "Too small: a new seed needs at least 10% of its target from you, and any later addition at least $1.",
  BadRound: "That seed doesn't exist.",
  NotOpen: "This seed is no longer open: it was filled or refunded.",
  Closed: "This seed's 7 days are over, so it can't take money or go live. Everyone can take a refund.",
  Locked: "The creator's opening 10% stays in until the seed fills or is refunded. You can take back anything above it.",
  NotFull: "The seed hasn't reached its target yet, so it can't go live.",
  NotExpired: "Refunds open once the seed's 7 days are over without filling.",
  NothingToRefund: "This wallet has nothing to take back from this seed.",
  TooManyCommitters: "This seed already has the most people it can take.",
  // iTokens
  QueueTooSmall: "A mint or redeem that has to wait must be at least $10 (or one whole share). Try a bigger amount, or wait a few seconds and try again.",
  MintTooSmall: "The smallest mint is $1.",
  Paused: "Minting this iToken is paused right now. You can still redeem.",
  Frozen: "This iToken is paused for a moment while its money moves between HyperEVM and Hyperliquid. A redeem can still go in the queue; try minting again shortly.",
  BridgeInFlight: "This iToken has money on its way between HyperEVM and Hyperliquid. Try again once it lands.",
  InsufficientCash: "The iToken doesn't hold enough idle cash on this side right now. Try a smaller amount, or queue the redeem.",
  HedgeBacklog: "This buy is bigger than the iToken's short can cover right now. Try a smaller amount, or again once the short catches up.",
  MarkOffSpot: "Hyperliquid's perp price for this stock is more than 3% away from its spot price, so trades at NAV wait. Try again shortly, or queue the order.",
  HeartbeatMissed: "Minting is paused until the token's daily check-in lands. You can still redeem.",
  Stale: "Hyperliquid's price for this token is out of date right now. Try again in a minute.",
  StalePrice: "Stock prices haven't been updated for a few minutes, so the stock pools are paused. Try again in a few minutes.",
  TooLittleShares: "The price moved more than your 1% limit. Nothing was spent; try again.",
  TooLittlePayout: "The price moved more than your 1% limit. Nothing was redeemed; try again.",
  NotSeeded: "This iToken hasn't finished its $200 seed yet.",
  SeedClosed: "This iToken's seeding window has closed.",
  CommitTooSmall: "The smallest seed commitment is the amount shown on the seed.",
  FreshShares: "Shares minted in the last 15 minutes can't wait in the redeem queue. Redeem a smaller amount now (0.25% extra on recent shares) or try again 15 minutes after your last mint.",
  NotDue: "You can take a waiting mint back an hour after you sent it.",
  NotOwner: "Only the wallet that placed it can do this.",
  NotPayer: "Only the wallet that paid can take this mint back.",
  AlreadyDone: "This mint already went through or was taken back.",
  LegsClosed: "One of this basket's iTokens is still closed, so the waiting mint can't go through yet.",
  // the League
  RoundNotOver: "This League round hasn't ended yet.",
  TooManyBaskets: "The League already has the most baskets it can take.",
  // tokens
  ERC20InsufficientBalance: "This wallet doesn't hold enough of that token for this. Lower the amount, or switch to the wallet that holds it.",
  ERC20InsufficientAllowance: "The approval didn't cover this amount. Try again and approve in your wallet.",
  EnforcedPause: "This contract is paused right now.",
  ZeroAmount: "Enter an amount above zero.",
  Zero: "Enter an amount above zero.",
};

/** A token's or contract's require message, in words where we know it, otherwise as written. */
export function plainRevert(msg: string, dollar = "dollars"): string {
  const m = msg.toLowerCase();
  if (m.includes("exceeds balance") || m.includes("insufficient balance"))
    return `This wallet doesn't hold enough ${dollar} for this. Lower the amount, or switch to the wallet that holds your ${dollar}.`;
  if (m.includes("exceeds allowance") || m.includes("insufficient allowance")) return "The approval didn't cover this amount. Try again and approve in your wallet.";
  return msg ? `The contract refused this: ${msg}` : "The contract refused this and gave no reason.";
}

type Link = {
  code?: number;
  shortMessage?: string;
  message?: string;
  reason?: string;
  signature?: string;
  data?: unknown;
  cause?: unknown;
};

/** Raw revert data: Solidity's own Error(string) and Panic(uint256) are read out; anything else is left as its selector. */
function rawRevert(d: string): { name?: string; args?: readonly unknown[]; selector?: string } {
  const sel = d.slice(0, 10).toLowerCase();
  try {
    if (sel === "0x08c379a0") return { name: "Error", args: decodeAbiParameters([{ type: "string" }], `0x${d.slice(10)}`) };
    if (sel === "0x4e487b71") return { name: "Panic", args: decodeAbiParameters([{ type: "uint256" }], `0x${d.slice(10)}`) };
  } catch {
    /* malformed: fall back to the selector */
  }
  return { selector: sel };
}

/** The decoded revert anywhere in the error chain: a name and its args, a require reason, or a raw selector. */
function revertOf(e: unknown): { name?: string; args?: readonly unknown[]; selector?: string } | null {
  let x = e as Link | undefined;
  for (let i = 0; x && i < 12; i++, x = x.cause as Link | undefined) {
    const d = x.data as { errorName?: string; args?: readonly unknown[] } | string | undefined;
    if (d && typeof d === "object" && d.errorName) return { name: d.errorName, args: d.args };
    if (typeof x.signature === "string" && /^0x[0-9a-f]{8}$/i.test(x.signature)) return { selector: x.signature.toLowerCase() };
    if (typeof d === "string" && /^0x[0-9a-f]{8}/i.test(d)) return rawRevert(d);
    if (typeof x.reason === "string" && x.reason) return { name: "Error", args: [x.reason] };
  }
  return null;
}

function codeOf(e: unknown): number | undefined {
  let x = e as Link | undefined;
  for (let i = 0; x && i < 12; i++, x = x.cause as Link | undefined) if (typeof x.code === "number") return x.code;
  return undefined;
}

/** Why something failed, in words. Every screen's error line goes through this. */
export function reasonOf(e: unknown, dollar?: string): string {
  const code = codeOf(e);
  if (code === 4001) return "You declined in your wallet.";
  const r = revertOf(e);
  if (r?.selector) {
    const known = ERROR_SELECTORS[r.selector];
    if (known) return REASONS[known.name] ?? `The contract refused this: ${known.name}.`;
    return `The contract refused this with an error this app doesn't know (${r.selector}).`;
  }
  if (r?.name === "Error") return plainRevert(String(r.args?.[0] ?? ""), dollar);
  if (r?.name === "Panic") return `The contract stopped on an internal check (panic ${String(r.args?.[0] ?? "")}). Nothing changed.`;
  if (r?.name) return REASONS[r.name] ?? `The contract refused this: ${r.name}${r.args?.length ? ` (${r.args.map(String).join(", ")})` : ""}.`;
  const text = (e as Link)?.shortMessage ?? (e as Link)?.message ?? String(e);
  // an error named only in the text, e.g. "reverted with the following reason: X" or "Frozen()"
  const named = Object.keys(REASONS).find((k) => text.includes(k + "("));
  if (named) return REASONS[named];
  const reason = text.match(/reverted with the following reason:\s*\n?(.+)/)?.[1]?.trim();
  if (reason) return plainRevert(reason, dollar);
  if (code === -32002) return "Your wallet already has a request open. Check it.";
  if (isRateLimit(e)) return "The network is busy right now. Wait a few seconds and try again.";
  if (/exceeds balance/i.test(text)) return plainRevert("exceeds balance", dollar);
  // the first line of a library message carries its point; the rest is request detail
  return text.split("\n")[0].trim() || "Something went wrong and no reason was given.";
}

// A few words for a button that can't go ahead, so the reason is on the button itself and the full
// sentence sits right above it.
const SHORT: Record<string, string> = {
  BasketTooSimilar: "Too close to an existing basket",
  TooManyVariants: "Too many baskets of these stocks",
  InverseNotLive: "An iToken here isn't live yet",
  TooMuchOutcome: "Outcomes at most 10% together",
  NotReady: "Outcomes still filling",
  NotSeeded: "An iToken here isn't live yet",
  HypePriceStale: "Paused until today's HYPE price",
  StalePrice: "Prices aren't updating",
  NoPrice: "A holding has no price right now",
  NotAllowed: "A holding isn't allowed here",
  NoPool: "A stock has no dollar pool",
  BadWeight: "A weight is out of range",
  WeightsNotFull: "Weights must add up to 100%",
  BadThesis: "Thesis must be 40 to 1,000 characters",
  BadName: "Name or ticker isn't allowed",
};

/** The contract error's name, wherever it sits in the error chain (a raw selector is looked up). */
export function errorNameOf(e: unknown): string | null {
  const r = revertOf(e);
  if (!r) return null;
  if (r.selector) return ERROR_SELECTORS[r.selector]?.name ?? null;
  return r.name ?? null;
}

/** A short button label for a failure, naming its cause where we know it. */
export function shortReasonOf(e: unknown): string {
  if (isRateLimit(e)) return "Network busy, try again";
  const name = errorNameOf(e);
  return (name && SHORT[name]) || "Can't start: the reason is above";
}
