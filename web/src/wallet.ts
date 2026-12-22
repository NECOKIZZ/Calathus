// Wallets: every browser wallet the visitor has installed announces itself (EIP-6963), so the connect
// modal lists the real ones with their own icons; an older wallet that only sets window.ethereum is
// picked up too. The connection is remembered per browser and restored quietly on the next visit.
import { useSyncExternalStore } from "react";
import { createWalletClient, custom, type EIP1193Provider } from "viem";
import { CURRENT, LOCAL_FORK, TARGET } from "./chains";
import { reasonOf } from "./errors";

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

/** Why something failed, in words: the shared reader in errors.ts, used by every screen. */
export function friendly(e: unknown): string {
  return reasonOf(e);
}

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
