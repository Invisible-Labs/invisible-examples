// React state for the wallet button: detected wallets, the connected account, and a quiet
// reconnection of the wallet used last time.
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { useEffect, useRef, useState } from "react";
import {
  connectWallet,
  disconnectWallet,
  onAccountChange,
  rememberedWalletName,
  rememberWalletName,
  solanaWallets,
} from "./wallet.ts";

export type ConnectedWallet = { wallet: Wallet; account: WalletAccount };
const CONNECT_FAILED_TEXT = "The wallet did not connect. Try again.";

export function useWallet() {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [connected, setConnected] = useState<ConnectedWallet | null>(null);
  /** Name of the wallet whose prompt is open. */
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Counts user choices: a slow answer to an older choice is ignored. */
  const choice = useRef(0);
  const triedSilent = useRef(false);

  useEffect(() => solanaWallets(setWallets), []);

  // Once per page load, when the wallet used last time shows up (extensions register at their own
  // pace): reconnect without a prompt. A wallet that needs a prompt simply stays disconnected.
  useEffect(() => {
    if (triedSilent.current) return;
    const last = wallets.find((w) => w.name === rememberedWalletName());
    if (!last) return;
    triedSilent.current = true;
    const mine = choice.current;
    void connectWallet(last, { silent: true }).then((account) => {
      if (account && mine === choice.current) setConnected({ wallet: last, account });
    });
  }, [wallets]);

  // Follow the account chosen inside the wallet; drop the connection when it has none left or
  // when the wallet is removed.
  useEffect(() => {
    if (!connected) return;
    const { wallet, account } = connected;
    if (!wallets.includes(wallet)) return setConnected(null);
    return onAccountChange(wallet, account, (next) => setConnected(next ? { wallet, account: next } : null));
  }, [connected, wallets]);

  /** Resolves `true` once the chosen wallet is connected. */
  async function connect(target: Wallet): Promise<boolean> {
    const mine = ++choice.current;
    setError(null);
    setConnecting(target.name);
    try {
      const account = await connectWallet(target);
      if (mine !== choice.current || !account) return false;
      setConnected({ wallet: target, account });
      rememberWalletName(target.name);
      return true;
    } catch {
      // Wallet errors are wallet-specific objects: never shown raw.
      if (mine === choice.current) setError(CONNECT_FAILED_TEXT);
      return false;
    } finally {
      if (mine === choice.current) setConnecting(null);
    }
  }

  /** Gives up a wallet prompt that is still open (the dialog was closed): its answer is ignored. */
  function cancel() {
    choice.current++;
    setConnecting(null);
    setError(null);
  }

  function disconnect() {
    choice.current++;
    if (connected) void disconnectWallet(connected.wallet);
    rememberWalletName(null);
    setConnected(null);
    setConnecting(null);
    setError(null);
  }

  return { wallets, connected, connecting, error, connect, cancel, disconnect };
}
