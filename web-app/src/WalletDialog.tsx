// The single wallet entry point: one small dialog that lists every detected Solana wallet, or the
// connected account with "Change wallet" and "Disconnect". A native <dialog>: focus trap, Escape
// and the backdrop come from the browser.
import type { Wallet } from "@wallet-standard/base";
import { useEffect, useRef, useState } from "react";
import { CopyButton, Icon, shortAddress, WalletIcon } from "./ui.tsx";
import type { useWallet } from "./useWallet.ts";
import { rememberedWalletName } from "./wallet.ts";

// Plain links, no tracking parameter, no referrer.
const INSTALL_LINKS = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://solflare.com/download/" },
  { name: "Backpack", url: "https://backpack.app/download" },
] as const;

type Props = { wallet: ReturnType<typeof useWallet>; open: boolean; onClose: () => void };

export function WalletDialog({ wallet, open, onClose }: Props) {
  const { wallets, connected, connecting, error } = wallet;
  const dialog = useRef<HTMLDialogElement>(null);
  /** Connected users see their account first; "Change wallet" shows the list. */
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  // On opening and on "Change wallet", start on the first wallet of the list.
  useEffect(() => {
    if (open) dialog.current?.querySelector<HTMLElement>(".wallet-list button, .wallet-list a")?.focus();
  }, [open, picking]);

  const close = () => {
    setPicking(false);
    wallet.cancel();
    onClose();
  };
  const pick = async (target: Wallet) => {
    if (await wallet.connect(target)) close();
  };

  const showAccount = connected && !picking;
  const lastUsed = open ? rememberedWalletName() : null;
  return (
    // The <dialog> has no padding: a click whose target is the dialog itself is on the backdrop.
    <dialog ref={dialog} className="wallet-dialog" aria-labelledby="wallet-dialog-title" onClose={close} onClick={(event) => event.target === dialog.current && close()}>
      <div className="dialog-body">
      <div className="dialog-head">
        <h2 id="wallet-dialog-title">{showAccount ? "Wallet" : "Connect a wallet"}</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={close}><Icon name="close" /></button>
      </div>

      {showAccount ? (
        <>
          <div className="account">
            <WalletIcon wallet={connected.wallet} />
            <div>
              <p>{connected.wallet.name}</p>
              <code className="address">{connected.account.address}</code>
            </div>
          </div>
          <div className="dialog-actions">
            <CopyButton text={connected.account.address} label="Copy address" />
            <button type="button" className="pill" onClick={() => setPicking(true)}>Change wallet</button>
            <button type="button" className="pill" onClick={() => { wallet.disconnect(); close(); }}>Disconnect</button>
          </div>
        </>
      ) : wallets.length > 0 ? (
        <ul className="wallet-list">
          {wallets.map((w, index) => (
            <li key={`${w.name}:${index}`}>
              <button type="button" disabled={connecting !== null} onClick={() => pick(w)}>
                <WalletIcon wallet={w} />
                <span className="wallet-name">{w.name}</span>
                <span className="wallet-note">
                  {connecting === w.name ? "Opening..." : connected?.wallet === w ? "Connected" : w.name === lastUsed ? "Last used" : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p className="help">No Solana wallet detected. Install one, then come back: it appears here by itself.</p>
          <ul className="wallet-list">
            {INSTALL_LINKS.map((link) => (
              <li key={link.name}>
                <a href={link.url} target="_blank" rel="noopener noreferrer" aria-label={`Install ${link.name} (opens a new tab)`}>
                  <span className="wallet-icon" aria-hidden="true">{link.name.slice(0, 1)}</span>
                  <span className="wallet-name">{link.name}</span>
                  <span className="wallet-note">Install</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p role="alert" className="error">{error}</p>}
      </div>
    </dialog>
  );
}

/** The header button: "Connect wallet", or the connected wallet icon and short address. */
export function WalletButton({ wallet, onOpen }: { wallet: ReturnType<typeof useWallet>; onOpen: () => void }) {
  const { connected } = wallet;
  return (
    <button
      type="button" className="pill wallet-button" aria-haspopup="dialog" onClick={onOpen}
      aria-label={connected ? `Wallet: ${connected.wallet.name}, ${shortAddress(connected.account.address)}` : undefined}
    >
      {connected ? (
        <>
          <WalletIcon wallet={connected.wallet} />
          <span className="mono">{shortAddress(connected.account.address)}</span>
        </>
      ) : (
        "Connect wallet"
      )}
    </button>
  );
}
