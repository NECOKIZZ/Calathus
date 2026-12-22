// Wallets: every browser wallet the visitor has installed announces itself (EIP-6963), so the connect
// modal lists the real ones with their own icons; an older wallet that only sets window.ethereum is
// picked up too. The connection is remembered per browser and restored quietly on the next visit.
import { useSyncExternalStore } from "react";
import { createWalletClient, custom, type EIP1193Provider } from "viem";
import { CURRENT, LOCAL_FORK, TARGET } from "./chains";
import { isRateLimit } from "./rpc";

export interface WalletInfo {
  id: string; //    rdns, e.g. io.metamask
  name: string;
  icon?: string; // data URI from the wallet itself
  provider: EIP1193Provider;
}

interface State {
  wallets: WalletInfo[];
  active: WalletInfo | null;
  address: `0x${string}` | null;
  chainId: number | null;
  connecting: string | null;
  error: string | null;
  modal: boolean;
}

let state: State = { wallets: [], active: null, address: null, chainId: null, connecting: null, error: null, modal: false };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export const useWallet = () => useSyncExternalStore(subscribe, () => state);
export const openWallet = () => set({ modal: true, error: null });
export const closeWallet = () => set({ modal: false, error: null });

const REMEMBER = "calathus-wallet";
const remember = (id: string | null) => {
  try {
    if (id) localStorage.setItem(REMEMBER, id);
    else localStorage.removeItem(REMEMBER);
  } catch {
    /* storage blocked */
  }
};

// ------------------------------------------------------------------ discovery
function add(w: WalletInfo) {
  if (state.wallets.some((x) => x.id === w.id)) return;
  set({ wallets: [...state.wallets, w] });
}

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (e: Event) => {
    const d = (e as CustomEvent).detail as { info: { rdns: string; name: string; icon: string }; provider: EIP1193Provider };
    add({ id: d.info.rdns, name: d.info.name, icon: d.info.icon, provider: d.provider });
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  // a wallet that only injects window.ethereum, after the announcements have had a moment
  setTimeout(() => {
    const eth = (window as unknown as { ethereum?: EIP1193Provider & { isMetaMask?: boolean } }).ethereum;
    if (eth && !state.wallets.some((w) => w.provider === eth)) add({ id: "injected", name: eth.isMetaMask ? "MetaMask" : "Browser wallet", provider: eth });
    restore();
  }, 300);
}

// ------------------------------------------------------------------ connect
function listen(w: WalletInfo) {
  const p = w.provider as EIP1193Provider & { on?: EIP1193Provider["on"] };
  p.on?.("accountsChanged", (a: readonly `0x${string}`[]) => set({ address: a[0] ?? null, active: a[0] ? state.active : null }));
  p.on?.("chainChanged", (id: string) => set({ chainId: Number(id) }));
}

export async function connect(w: WalletInfo) {
  set({ connecting: w.id, error: null });
  try {
    const accounts = (await w.provider.request({ method: "eth_requestAccounts" })) as `0x${string}`[];
    const chainId = Number(await w.provider.request({ method: "eth_chainId" }));
    listen(w);
    set({ active: w, address: accounts[0] ?? null, chainId, connecting: null, modal: false });
    remember(w.id);
    if (chainId !== TARGET.id) await switchNetwork().catch(() => undefined);
  } catch (e) {
    set({ connecting: null, error: friendly(e) });
  }
}

async function restore() {
  let id: string | null = null;
  try {
    id = localStorage.getItem(REMEMBER);
  } catch {
    return;
  }
  const w = state.wallets.find((x) => x.id === id);
  if (!w) return;
  try {
    const accounts = (await w.provider.request({ method: "eth_accounts" })) as `0x${string}`[];
    if (!accounts[0]) return;
    const chainId = Number(await w.provider.request({ method: "eth_chainId" }));
    listen(w);
    set({ active: w, address: accounts[0], chainId });
  } catch {
    /* the wallet said no: stay disconnected */
  }
}

export function disconnect() {
  remember(null);
  set({ active: null, address: null, chainId: null });
}

/** Ask the wallet to move to the chain this page is showing, adding it to the wallet if needed. */
export async function switchNetwork() {
  return switchToChain({
    id: TARGET.id,
    name: LOCAL_FORK ? `${CURRENT.name} (local fork)` : CURRENT.name,
    rpc: TARGET.rpc,
    gas: CURRENT.gas,
    explorer: CURRENT.explorer,
  });
}

/** Ask the wallet to move to a given chain (the iToken screen uses HyperEVM, whatever the page shows). */
export async function switchToChain(c: { id: number; name: string; rpc: string; gas: { name: string; symbol: string; decimals: 18 }; explorer: string }) {
  const w = state.active;
  if (!w) return;
  const hex = `0x${c.id.toString(16)}`;
  try {
    await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw e;
    await w.provider.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: hex,
          chainName: c.name,
          nativeCurrency: c.gas,
          rpcUrls: [c.rpc],
          ...(c.explorer ? { blockExplorerUrls: [c.explorer] } : {}),
        },
      ],
    });
  }
  set({ chainId: Number(await w.provider.request({ method: "eth_chainId" })) });
}

/** A viem wallet client for the connected wallet, on the page's chain. */
export function walletClient() {
  const { active, address } = state;
  if (!active || !address) throw new Error("Connect a wallet first.");
  // retried with growing pauses: the wallet sends through the same rate-limited public RPC
  return createWalletClient({ account: address, transport: custom(active.provider, { retryCount: 5, retryDelay: 600 }) });
}

export const onRightChain = (s: State) => s.chainId === TARGET.id;

// the contracts' own errors, in plain words
const REASONS: Record<string, string> = {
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
  BadTransfer: "A token moved less than expected (a fee-on-transfer token?).",
  ZeroShares: "Enter more than zero shares.",
  TooMuch: "Prices moved: minting now needs more than you allowed. Try again.",
  TooLittle: "Redeeming now gives less than expected. Try again.",
  NotMintable: "One of this basket's stocks is paused for new mints. You can still redeem.",
  ModeNotLive: "That basket mode isn't live yet.",
  TooFewShares: "Prices moved more than your 1% limit before the buy landed. Nothing was spent; try again.",
  TooLittleOut: "Prices moved more than your 1% limit before the sale landed. Nothing was sold; try again.",
  TokenUnavailable: "One of this basket's stocks is paused right now, so it can't be sold for dollars. Redeem in kind instead.",
  NoPool: "One of this basket's stocks has no dollar pool. Use in kind.",
  InverseNotLive: "One of these iTokens hasn't finished its $200 seed yet. Only seeded iTokens can go into a basket.",
  HypePriceStale: "Basket creation is paused until today's HYPE price is posted. Try again soon.",
  TooSmall: "Your first commitment must be at least 10% of the seed target.",
  QueueTooSmall: "A buy or sale that has to wait must be at least $10 (or one whole share). Try a bigger amount, or wait a few seconds and try again.",
  MintTooSmall: "The smallest buy is $1.",
  Paused: "Buying this iToken is paused right now. You can still sell.",
  HeartbeatMissed: "Buying is paused until the token's daily check-in lands. You can still sell.",
  Stale: "Hyperliquid's price for this token is out of date right now. Try again in a minute.",
  TooLittleShares: "The price moved more than your 1% limit. Nothing was spent; try again.",
  TooLittlePayout: "The price moved more than your 1% limit. Nothing was sold; try again.",
  NotSeeded: "This iToken hasn't finished its $200 seed yet.",
  FreshShares: "Shares bought in the last 15 minutes can't wait in the sale queue. Sell a smaller amount now (0.25% extra on recent shares) or try again 15 minutes after your last buy.",
  NotDue: "You can take a waiting buy back an hour after you sent it.",
  NotOwner: "Only the wallet that placed it can do this.",
  NotPayer: "Only the wallet that paid can take this buy back.",
  AlreadyDone: "This buy already went through or was taken back.",
  LegsClosed: "One of this basket's iTokens is still closed, so the waiting buy can't go through yet.",
};

export function friendly(e: unknown): string {
  const err = e as { code?: number; shortMessage?: string; message?: string; cause?: { code?: number; data?: { errorName?: string } } };
  if (err?.code === 4001 || err?.cause?.code === 4001) return "You declined in your wallet.";
  const name = err?.cause?.data?.errorName ?? Object.keys(REASONS).find((k) => (err?.shortMessage ?? err?.message ?? "").includes(k + "("));
  if (name && REASONS[name]) return REASONS[name];
  if (err?.code === -32002) return "Your wallet already has a request open. Check it.";
  if (isRateLimit(e)) return "The network is busy right now. Wait a few seconds and try again.";
  const m = err?.shortMessage ?? err?.message ?? String(e);
  if (/exceeds balance/i.test(m)) return "This wallet doesn't hold enough for this. Lower the amount, or switch to the wallet that holds your dollars.";
  return m.length > 180 ? m.slice(0, 180) + "…" : m;
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
