// SOL amounts for the screen, computed from lamports without floating point, and the Solana Pay
// link of a payment (spec: github.com/solana-foundation/pay, "Transfer Request").
const LAMPORTS_PER_SOL = 1_000_000_000n;
const SOL_DECIMALS = 9;

export function lamportsToSolString(lamports: number): string {
  const value = BigInt(lamports);
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(SOL_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${value / LAMPORTS_PER_SOL}.${fraction}` : `${value / LAMPORTS_PER_SOL}`;
}

/** "1.5" -> 1500000000, exact. Null for anything that is not a plain SOL amount. */
export function solToLamports(text: string): number | null {
  const match = /^(\d{1,12})(?:\.(\d{1,9}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(BigInt(match[1]!) * LAMPORTS_PER_SOL + BigInt((match[2] ?? "").padEnd(SOL_DECIMALS, "0")));
}

export const sol = (lamports: number) => `${lamportsToSolString(lamports)} SOL`;

/**
 * `solana:<address>` with an exact amount when there is one. Never a `reference` or a `memo`: both
 * would put a public marker on the payment.
 */
export function solanaPayUri(recipient: string, amountLamports?: number): string {
  return amountLamports === undefined ? `solana:${recipient}` : `solana:${recipient}?amount=${lamportsToSolString(amountLamports)}`;
}

/** Shape check only, to guide typing. The server decides if the address is valid. */
export const looksLikeAddress = (text: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text);
