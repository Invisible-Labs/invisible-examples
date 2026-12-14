// =================================================================================================
// SIMULATED EMBEDDED WALLET. REPLACE THIS FILE WITH YOUR EMBEDDED WALLET PROVIDER (Privy, Turnkey, ...).
//
// A real app does not hold user keys like this. Here each account gets a plain ed25519 keypair,
// generated on the server and encrypted at rest with WALLET_KEY, so the example runs with no
// third-party account. Whoever holds WALLET_KEY and the data folder holds every wallet.
//
// What your provider must give you instead, and nothing more:
//   - create(accountId): the Solana address of the user's wallet;
//   - signTransfer(...): ONE direct System Program transfer of an exact amount, signed by that
//     wallet, returned signed and NOT yet sent, so its signature can be stored before it leaves.
//     If your provider only offers "sign and send", store its request id before the call and read
//     the outcome before any retry.
// The wallet must be key-based (its address is a plain ed25519 public key). A smart wallet,
// multisig or PDA pays through a program: Invisible does not detect that payment.
//
// A private key never leaves this file, is never logged and is never sent to the browser.
// =================================================================================================
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  address,
  appendTransactionMessageInstruction,
  blockhash as toBlockhash,
  createKeyPairSignerFromPrivateKeyBytes,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";

const CIPHER = "aes-256-gcm";
const SEED_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SignedTransfer = { signature: string; wireTransaction: string };
export type TransferToSign = {
  /** Selects the wallet: the account id and the encrypted key stored with it. */
  accountId: string;
  walletSecret: string;
  to: string;
  amountLamports: number;
  blockhash: string;
  lastValidBlockHeight: number;
};

export interface EmbeddedWallets {
  /** A new wallet for this account: its address, and what to store to use it later. */
  create(accountId: string): Promise<{ address: string; walletSecret: string }>;
  /** Signs one direct transfer of exactly `amountLamports`. Sends nothing. */
  signTransfer(request: TransferToSign): Promise<SignedTransfer>;
}

export function simulatedWallets(walletKey: Buffer): EmbeddedWallets {
  // The account id is bound to the ciphertext: a key copied onto another account does not decrypt.
  function seal(seed: Buffer, accountId: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(CIPHER, walletKey, iv).setAAD(Buffer.from(accountId));
    const sealed = Buffer.concat([cipher.update(seed), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64");
  }
  function open(walletSecret: string, accountId: string): Buffer {
    const blob = Buffer.from(walletSecret, "base64");
    const decipher = createDecipheriv(CIPHER, walletKey, blob.subarray(0, IV_BYTES)).setAAD(Buffer.from(accountId));
    decipher.setAuthTag(blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const parts = [decipher.update(blob.subarray(IV_BYTES + TAG_BYTES)), decipher.final()];
    const seed = Buffer.concat(parts);
    for (const part of parts) part.fill(0); // the caller wipes `seed` after use
    return seed;
  }

  return {
    async create(accountId) {
      const seed = randomBytes(SEED_BYTES);
      try {
        const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
        return { address: signer.address, walletSecret: seal(seed, accountId) };
      } finally {
        seed.fill(0);
      }
    },

    async signTransfer({ accountId, walletSecret, to, amountLamports, blockhash, lastValidBlockHeight }) {
      const seed = open(walletSecret, accountId);
      try {
        const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
        // One instruction only: no memo, no extra account. A memo would mark the deposit publicly.
        const message = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayerSigner(signer, m),
          (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: toBlockhash(blockhash), lastValidBlockHeight: BigInt(lastValidBlockHeight) }, m),
          (m) =>
            appendTransactionMessageInstruction(
              getTransferSolInstruction({ source: signer, destination: address(to), amount: lamports(BigInt(amountLamports)) }),
              m,
            ),
        );
        const signed = await signTransactionMessageWithSigners(message);
        return { signature: getSignatureFromTransaction(signed), wireTransaction: getBase64EncodedWireTransaction(signed) };
      } finally {
        seed.fill(0);
      }
    },
  };
}
