// The one transaction the user's wallet is ever asked to sign: a direct System Program transfer of
// the amount the user chose. The server builds it; the user's embedded wallet signs it in the
// browser, in the wallet provider's confirmation screen; the server accepts the result only if it is
// that very message, signed by that very wallet.
//
// The wallet must be key-based (its address is a plain ed25519 public key). A smart wallet,
// multisig or PDA pays through a program: Invisible does not detect that payment.
import { getTransferSolInstruction } from "@solana-program/system";
import {
  address,
  appendTransactionMessageInstruction,
  blockhash as toBlockhash,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  getTransactionEncoder,
  isSignatureBytes,
  lamports,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  verifySignature,
  type Transaction,
} from "@solana/kit";

const BASE64 = "base64";

/** What the browser sent back is not the expected message signed by the expected wallet. */
export class BadSignedTransaction extends Error {}

export type TransferToBuild = { from: string; to: string; amountLamports: number; blockhash: string; lastValidBlockHeight: number };

/** The unsigned transaction, base64: one instruction, no memo, no extra account. A memo would mark the deposit publicly. */
export function buildTransfer({ from, to, amountLamports, blockhash, lastValidBlockHeight }: TransferToBuild): string {
  const payer = address(from);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: toBlockhash(blockhash), lastValidBlockHeight: BigInt(lastValidBlockHeight) }, m),
    (m) =>
      appendTransactionMessageInstruction(
        getTransferSolInstruction({ source: createNoopSigner(payer), destination: address(to), amount: lamports(BigInt(amountLamports)) }),
        m,
      ),
  );
  return Buffer.from(getTransactionEncoder().encode(compileTransaction(message))).toString(BASE64);
}

function decode(base64: string): Transaction {
  try {
    return getTransactionDecoder().decode(Buffer.from(base64, BASE64));
  } catch {
    throw new BadSignedTransaction();
  }
}

/**
 * Checks what the wallet returned against what the server built, then returns the transaction to
 * send. The bytes sent are the server's own message with the wallet's signature: nothing else
 * that came from the browser reaches the network.
 */
export async function acceptSignature(unsigned: string, signed: string, walletAddress: string): Promise<{ signature: string; wireTransaction: string }> {
  const ours = decode(unsigned);
  const theirs = decode(signed);
  const wallet = address(walletAddress);
  // Same message, byte for byte: same payer, destination, amount and blockhash, and nothing added.
  if (!Buffer.from(ours.messageBytes).equals(Buffer.from(theirs.messageBytes))) throw new BadSignedTransaction();
  const signatureBytes = theirs.signatures[wallet];
  if (Object.keys(theirs.signatures).length !== 1 || !signatureBytes || !isSignatureBytes(signatureBytes)) throw new BadSignedTransaction();
  if (!(await verifySignature(await getPublicKeyFromAddress(wallet), signatureBytes, ours.messageBytes))) throw new BadSignedTransaction();
  const transaction = { messageBytes: ours.messageBytes, signatures: { [wallet]: signatureBytes } } as Transaction;
  return { signature: getBase58Decoder().decode(signatureBytes), wireTransaction: getBase64EncodedWireTransaction(transaction) };
}
