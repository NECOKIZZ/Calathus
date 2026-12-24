import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Copy, LogOut, X, ArrowUpRight } from "lucide-react";
import { CHAINS, CHAIN_ORDER, CURRENT, LOCAL_FORK, chainLogo, chooseChain, isLive, type ChainKey } from "../chains";
import { closeWallet, connect, disconnect, onRightChain, openWallet, shortAddr, switchNetwork, useWallet, friendly } from "../wallet";
import { Mark } from "./shared";

import rh from "../../../markets/robinhood.json";
import bs from "../../../markets/base.json";
import ely from "../../../markets/elysium.json";

// how many stocks each chain lists, from the latest market scan
const STOCK_COUNT: Record<string, number> = {
  robinhood: rh.counts.listed,
  base: bs.counts.listed,
  elysium: (ely.tokens as { bridged: boolean }[]).filter((t) => t.bridged).length,
  hyperevmTestnet: 7, // the test stand-ins (scripts/deploy-testnet-baskets.mjs)
  elysiumTestnet: 3, //  test tokens (markets/elysium-testnet.json)
};

/** Closes a popover on an outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open, close]);
  return ref;
}

// ------------------------------------------------------------------ network switcher
/** The chain's logo where the app has one, else its live/preview dot. */
export function ChainMark({ k, size = 18 }: { k: ChainKey; size?: number }) {
  const src = chainLogo(k);
  if (!src) return <span className={isLive(k) ? "net-dot live" : "net-dot"} />;
  return <img className="net-logo" src={src} alt="" width={size} height={size} />;
}

export function NetworkSwitcher() {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  // one chain on offer: a label, not a menu
  if (CHAIN_ORDER.length === 1) {
    return (
      <span className="net-btn net-one" title={`${CURRENT.name}${isLive(CURRENT.key) ? "" : " · preview"}${LOCAL_FORK ? " · local fork" : ""}`}>
        <ChainMark k={CURRENT.key} />
        {CURRENT.short}
      </span>
    );
  }
  return (
    <div className="pop" ref={ref}>
      <button className="net-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <ChainMark k={CURRENT.key} />
        {CURRENT.short}
        <ChevronDown size={14} style={{ transition: "transform .25s", transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      <div className={open ? "pop-panel on" : "pop-panel"} role="listbox" aria-label="Network">
        <div className="eyebrow" style={{ padding: "14px 16px 10px" }}>
          Network{LOCAL_FORK ? " · local fork" : ""}
        </div>
        {CHAIN_ORDER.map((k) => {
          const c = CHAINS[k];
          const live = isLive(k);
          return (
            <button key={k} role="option" aria-selected={k === CURRENT.key} className={k === CURRENT.key ? "net-row on" : "net-row"} onClick={() => chooseChain(k)}>
              <ChainMark k={k} />
              <span style={{ display: "grid", gap: 3, textAlign: "left" }}>
                <span style={{ fontWeight: 500 }}>{c.name}</span>
                <span className="mono dim" style={{ fontSize: 11 }}>
                  {STOCK_COUNT[k]} STOCKS · {c.priceSource.toUpperCase()} · {live ? "LIVE" : "PREVIEW"}
                </span>
              </span>
              {k === CURRENT.key && <Check size={15} style={{ marginLeft: "auto", color: "var(--accent)" }} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ wallet button (nav)
export function WalletButton() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useDismiss(open, () => setOpen(false));
  if (!w.address) {
    return (
      <button className="btn btn-line btn-sm" onClick={openWallet}>
        Connect wallet
      </button>
    );
  }
  const wrong = !onRightChain(w);
  return (
    <div className="pop" ref={ref}>
      {wrong ? (
        <button className="btn btn-lime btn-sm" onClick={() => switchNetwork().catch((e) => setErr(friendly(e)))}>
          Switch to {CURRENT.short}
        </button>
      ) : (
        <button className="net-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {w.active?.icon ? <img src={w.active.icon} alt="" width={16} height={16} /> : <span className="net-dot live" />}
          <span className="mono" style={{ fontSize: 12.5 }}>
            {shortAddr(w.address)}
          </span>
          <ChevronDown size={14} />
        </button>
      )}
      <div className={open ? "pop-panel on" : "pop-panel"} style={{ width: 260 }}>
        <div style={{ padding: 16 }}>
          <div className="eyebrow">{w.active?.name}</div>
          <div className="mono" style={{ fontSize: 13, marginTop: 10, wordBreak: "break-all" }}>
            {w.address}
          </div>
          <div className="mono dim" style={{ fontSize: 11, marginTop: 8 }}>
            ON {CURRENT.name.toUpperCase()}
          </div>
        </div>
        <button
          className="net-row"
          onClick={() => {
            navigator.clipboard?.writeText(w.address!);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "Copied" : "Copy address"}
        </button>
        {CURRENT.explorer && (
          <a className="net-row" href={`${CURRENT.explorer}/address/${w.address}`} target="_blank" rel="noreferrer">
            <ArrowUpRight size={15} /> View on explorer
          </a>
        )}
        <button
          className="net-row"
          onClick={() => {
            disconnect();
            setOpen(false);
          }}
        >
          <LogOut size={15} /> Disconnect
        </button>
      </div>
      {err && (
        <div className="pop-panel on" style={{ width: 260, padding: 14, fontSize: 13 }} onClick={() => setErr(null)}>
          {err}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ connect modal
const INSTALL = [
  { name: "Rabby", href: "https://rabby.io" },
  { name: "MetaMask", href: "https://metamask.io/download" },
  { name: "Coinbase Wallet", href: "https://www.coinbase.com/wallet/downloads" },
];

export function WalletModal() {
  const w = useWallet();
  useEffect(() => {
    if (!w.modal) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && closeWallet();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [w.modal]);
  return (
    <div className={w.modal ? "modal-scrim on" : "modal-scrim"} onMouseDown={(e) => e.target === e.currentTarget && closeWallet()} aria-hidden={!w.modal}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="wallet-title">
        <button className="modal-x" onClick={closeWallet} aria-label="Close">
          <X size={16} />
        </button>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Mark size={20} />
          <span className="eyebrow">Connect · {CURRENT.name}</span>
        </div>
        <h2 id="wallet-title" className="display" style={{ fontSize: 40, marginTop: 22 }}>
          Choose a <span className="serif">wallet.</span>
        </h2>
        <p className="muted" style={{ fontSize: 14, margin: "10px 0 26px", lineHeight: 1.5 }}>
          Your stocks stay in your wallet until you put them in a basket. We'll ask your wallet to switch to {CURRENT.name}.
        </p>
        <div className="wallet-list">
          {w.wallets.map((x) => (
            <button key={x.id} className="wallet-row" onClick={() => connect(x)} disabled={!!w.connecting}>
              {x.icon ? <img src={x.icon} alt="" width={28} height={28} /> : <span className="wallet-blank" />}
              <span style={{ fontWeight: 500 }}>{x.name}</span>
              <span className="mono dim" style={{ marginLeft: "auto", fontSize: 11 }}>
                {w.connecting === x.id ? "CHECK YOUR WALLET…" : "DETECTED"}
              </span>
            </button>
          ))}
          {!w.wallets.length && (
            <div style={{ padding: "4px 0 8px" }}>
              <div className="muted" style={{ fontSize: 14, marginBottom: 12 }}>
                No wallet found in this browser. Install one, then come back:
              </div>
              {INSTALL.map((i) => (
                <a key={i.name} className="wallet-row" href={i.href} target="_blank" rel="noreferrer">
                  <span className="wallet-blank" />
                  <span style={{ fontWeight: 500 }}>{i.name}</span>
                  <ArrowUpRight size={15} style={{ marginLeft: "auto" }} className="dim" />
                </a>
              ))}
            </div>
          )}
        </div>
        {w.error && <div className="modal-err">{w.error}</div>}
        <p className="dim" style={{ fontSize: 12, margin: "22px 0 0", lineHeight: 1.55 }}>
          Not available to US persons. Baskets hold tokenized stocks issued by third parties; a basket is not a regulated fund.
        </p>
      </div>
    </div>
  );
}
