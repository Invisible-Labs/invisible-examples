// Wallet Standard: find installed Solana wallets, connect one (silently when it was used before),
// follow its account, and let it pay the deposit. No wallet-specific code.
import { getTransferSolInstruction } from "@solana-program/system";
import {
  address,
  appendTransactionMessageInstruction,
  compileTransaction,
  createNoopSigner,
  createSolanaRpc,
  createTransactionMessage,
  getBase58Decoder,
  getTransactionEncoder,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";

const CONNECT = "standard:connect";
const DISCONNECT = "standard:disconnect";
const EVENTS = "standard:events";
const SIGN_AND_SEND = "solana:signAndSendTransaction";
export const SOLANA_CHAIN = "solana:mainnet";
// A public endpoint that answers browsers (api.mainnet-beta.solana.com refuses them with 403).
// It is shared and rate limited: set VITE_SOLANA_RPC_URL to your own provider in production.
const PUBLIC_RPC_URL = "https://solana-rpc.publicnode.com";
/** Only the wallet name is remembered, to reconnect it after a reload. Never an address. */
const LAST_WALLET_STORAGE_KEY = "invisible-example-web-app:last-wallet";
const rpc = createSolanaRpc(import.meta.env.VITE_SOLANA_RPC_URL || PUBLIC_RPC_URL);

type ConnectFeature = { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }> };
type DisconnectFeature = { disconnect(): Promise<void> };
type EventsFeature = {
  on(event: "change", listener: (properties: { accounts?: readonly WalletAccount[] }) => void): () => void;
};
type SignAndSendFeature = {
  signAndSendTransaction(
    ...inputs: { account: WalletAccount; chain: string; transaction: Uint8Array }[]
  ): Promise<{ signature: Uint8Array }[]>;
};

/** Wallets that can connect and sign-and-send. Calls `onChange` when one is installed or removed later. */
export function solanaWallets(onChange: (wallets: Wallet[]) => void): () => void {
  const { get, on } = getWallets();
  const usable = () => get().filter((w) => CONNECT in w.features && SIGN_AND_SEND in w.features);
  const refresh = () => onChange(usable());
  refresh();
  const offRegister = on("register", refresh);
  const offUnregister = on("unregister", refresh);
  return () => {
    offRegister();
    offUnregister();
  };
}

/**
 * Connects a wallet. With `silent`, the wallet must not open a prompt: it answers only if the user
 * already approved this site, so the result is `null` when it does not (or cannot) reconnect quietly.
 */
export async function connectWallet(wallet: Wallet, options: { silent?: boolean } = {}): Promise<WalletAccount | null> {
  const feature = wallet.features[CONNECT] as ConnectFeature;
  if (options.silent) {
    const accounts = await feature.connect({ silent: true }).then((r) => r.accounts, () => []);
    return pickAccount(accounts);
  }
  const account = pickAccount((await feature.connect()).accounts);
  if (!account) throw new Error(`${wallet.name} returned no account`);
  return account;
}

/**
 * A multi-chain wallet can list accounts of other chains: take a Solana Mainnet one. `current` is
 * kept while the wallet still lists it, so adding an account in the wallet does not switch it.
 */
function pickAccount(accounts: readonly WalletAccount[], current?: WalletAccount): WalletAccount | null {
  const usable = accounts.filter((a) => a.chains.includes(SOLANA_CHAIN));
  return usable.find((a) => a.address === current?.address) ?? usable[0] ?? null;
}

/** Asks the wallet to forget this site when it supports it. Never throws. */
export async function disconnectWallet(wallet: Wallet): Promise<void> {
  const feature = wallet.features[DISCONNECT] as DisconnectFeature | undefined;
  await feature?.disconnect().catch(() => undefined);
}

/** Follows the accounts the wallet shares (switch, lock, disconnect). `null`: no account left. */
export function onAccountChange(
  wallet: Wallet,
  current: WalletAccount,
  onChange: (account: WalletAccount | null) => void,
): () => void {
  const feature = wallet.features[EVENTS] as EventsFeature | undefined;
  if (!feature) return () => undefined;
  return feature.on("change", ({ accounts }) => {
    if (accounts) onChange(pickAccount(accounts, current));
  });
}

// localStorage can be blocked (private mode, strict settings): remembering is best effort.
export function rememberedWalletName(): string | null {
  try {
    return localStorage.getItem(LAST_WALLET_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberWalletName(name: string | null): void {
  try {
    if (name === null) localStorage.removeItem(LAST_WALLET_STORAGE_KEY);
    else localStorage.setItem(LAST_WALLET_STORAGE_KEY, name);
  } catch {
    // Not remembered: the user picks the wallet again next time.
  }
}

/**
 * Builds the deposit: one plain System Program transfer of `amountLamports`, the amount the user
 * chose to pay from their wallet (inside the accepted range; never sent to createTransfer). Nothing is
 * sent. Returns `null` when the RPC endpoint does not give a blockhash (refused, rate limited, offline).
 */
export async function buildDeposit(account: WalletAccount, to: string, amountLamports: number): Promise<Uint8Array | null> {
  const latest = await rpc.getLatestBlockhash().send().catch(() => null);
  if (latest === null) {
    // For the developer, without the error object (it can carry the RPC URL and its API key).
    console.warn("Deposit not built: the Solana RPC endpoint did not answer. Set VITE_SOLANA_RPC_URL to your RPC provider.");
    return null;
  }
  const blockhash = latest.value;
  const payer = createNoopSigner(address(account.address)); // the wallet signs, not this page
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) =>
      appendTransactionMessageInstruction(
        getTransferSolInstruction({ source: payer, destination: address(to), amount: lamports(BigInt(amountLamports)) }),
        m,
      ),
  );
  return new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
}

/** Asks the wallet to sign and send a built deposit. Returns the signature. */
export async function sendDeposit(wallet: Wallet, account: WalletAccount, transaction: Uint8Array): Promise<string> {
  const [result] = await (wallet.features[SIGN_AND_SEND] as SignAndSendFeature).signAndSendTransaction({
    account,
    chain: SOLANA_CHAIN,
    transaction,
  });
  return getBase58Decoder().decode(result!.signature);
}

const USER_REJECTED_CODE = 4001; // EIP-1193 code most wallets reuse
/**
 * True only when the wallet says the user declined: nothing was sent. Kept strict on purpose: any
 * other error (even one that says "cancelled") may hide a payment that was sent.
 */
export function isWalletRejection(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === USER_REJECTED_CODE || (typeof message === "string" && /user (rejected|declined|denied|cancell?ed)/i.test(message));
}
