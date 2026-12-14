// Privy in the browser: sign-in (email, social) and the user's embedded Solana wallet.
//
// Written against the Privy React SDK docs:
//   setup            https://docs.privy.io/basics/react/setup
//   Solana wallets   https://docs.privy.io/recipes/solana/getting-started-with-privy-and-solana
//   sign             https://docs.privy.io/wallets/using-wallets/solana/sign-a-transaction
//   access token     https://docs.privy.io/authentication/user-authentication/access-tokens
//
// The page never sends a transaction itself: the wallet only signs, and the server sends
// (server/operations.ts). `signTransaction` opens Privy's confirmation screen (`showWalletUIs`).
import { PrivyProvider, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { useCreateWallet, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { useMemo } from "react";
import { WalletUnavailable, type SessionProps, type WalletSession } from "./types.ts";

const SOLANA_MAINNET = "solana:mainnet";


function privyConfig(walletRpcUrl: string): PrivyClientConfig {
  return {
    // Sign-in methods are the ones enabled in the Privy dashboard (email, Google, ...).
    appearance: { theme: "dark", walletChainType: "solana-only" },
    // One embedded Solana wallet per user, created by Privy at the first sign-in. No EVM wallet.
    // `showWalletUIs`: the user sees and approves every signature, whatever the dashboard says.
    embeddedWallets: { solana: { createOnLogin: "all-users" }, ethereum: { createOnLogin: "off" }, showWalletUIs: true },
    // Used by Privy's confirmation screen only. This page reads and sends nothing through it.
    solana: {
      rpcs: {
        [SOLANA_MAINNET]: { rpc: createSolanaRpc(walletRpcUrl), rpcSubscriptions: createSolanaRpcSubscriptions(walletRpcUrl.replace(/^http/, "ws")) },
      },
    },
  };
}

function Bridge({ children }: SessionProps) {
  const { ready, authenticated, user, login, logout, getAccessToken } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { createWallet } = useCreateWallet();

  const session: WalletSession = {
    ready,
    signedIn: ready && authenticated,
    signIn: () => login(),
    signOut: logout,
    getAccessToken, // refreshed by Privy when it is about to expire
    async ensureWallet() {
      const hasWallet = user?.linkedAccounts.some((account) => account.type === "wallet" && account.chainType === "solana" && account.walletClientType === "privy");
      // `createOnLogin` normally did it already; `createWallet` rejects when a wallet exists.
      if (!hasWallet) await createWallet().catch(() => undefined);
    },
    async signTransaction(walletAddress, transaction) {
      // The wallet the server read from Privy for this user: never another connected wallet.
      const wallet = wallets.find((candidate) => candidate.address === walletAddress);
      if (!wallet) throw new WalletUnavailable();
      return (await signTransaction({ transaction, wallet, chain: SOLANA_MAINNET })).signedTransaction;
    },
  };
  return children(session);
}

export default function PrivySession({ appId, walletRpcUrl, children }: SessionProps & { appId: string; walletRpcUrl: string }) {
  const config = useMemo(() => privyConfig(walletRpcUrl), [walletRpcUrl]);
  return (
    <PrivyProvider appId={appId} config={config}>
      <Bridge>{children}</Bridge>
    </PrivyProvider>
  );
}
