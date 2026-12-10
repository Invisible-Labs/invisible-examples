// Wallet Standard: find installed Solana wallets, connect one, and let it pay the deposit.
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
const SIGN_AND_SEND = "solana:signAndSendTransaction";
const NETWORK = import.meta.env.VITE_INVISIBLE_NETWORK || "mainnet";
export const SOLANA_CHAIN = `solana:${NETWORK}` as const;
const PUBLIC_RPC = { mainnet: "https://api.mainnet-beta.solana.com", devnet: "https://api.devnet.solana.com" } as const;
// Public endpoints are rate limited: set VITE_SOLANA_RPC_URL to your provider in production.
const rpc = createSolanaRpc(import.meta.env.VITE_SOLANA_RPC_URL || PUBLIC_RPC[NETWORK as keyof typeof PUBLIC_RPC]);

type ConnectFeature = { connect(): Promise<{ accounts: readonly WalletAccount[] }> };
type SignAndSendFeature = {
  signAndSendTransaction(
    ...inputs: { account: WalletAccount; chain: string; transaction: Uint8Array }[]
  ): Promise<{ signature: Uint8Array }[]>;
};

/** Wallets that can connect and sign-and-send. Calls `onChange` when one is installed later. */
export function solanaWallets(onChange: (wallets: Wallet[]) => void): () => void {
  const { get, on } = getWallets();
  const usable = () => get().filter((w) => CONNECT in w.features && SIGN_AND_SEND in w.features);
  onChange(usable());
  return on("register", () => onChange(usable()));
}

export async function connectWallet(wallet: Wallet): Promise<WalletAccount> {
  const { accounts } = await (wallet.features[CONNECT] as ConnectFeature).connect();
  const account = accounts[0];
  if (!account) throw new Error(`${wallet.name} returned no account`);
  return account;
}

/** Sends exactly `amountLamports` from the connected account to `to`. Returns the signature. */
export async function paySol(wallet: Wallet, account: WalletAccount, to: string, amountLamports: number) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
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
  const transaction = new Uint8Array(getTransactionEncoder().encode(compileTransaction(message)));
  const [result] = await (wallet.features[SIGN_AND_SEND] as SignAndSendFeature).signAndSendTransaction({
    account,
    chain: SOLANA_CHAIN,
    transaction,
  });
  return getBase58Decoder().decode(result!.signature);
}
