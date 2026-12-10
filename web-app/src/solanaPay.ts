// Solana Pay transfer request URI (spec: github.com/solana-foundation/pay, "Transfer Request").
// Amount in SOL with at most 9 decimals, computed from lamports without floating point.
// No `reference` or `memo`: both would add a public on-chain marker to the deposit.
const LAMPORTS_PER_SOL = 1_000_000_000n;
const SOL_DECIMALS = 9;
const LABEL = "Private transfer";

export function lamportsToSolString(lamports: number): string {
  const value = BigInt(lamports);
  const whole = value / LAMPORTS_PER_SOL;
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(SOL_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/** "1.5" -> 1_500_000_000, exact. Returns null for anything that is not a plain SOL amount. */
export function solToLamports(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,9}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(BigInt(match[1]!) * LAMPORTS_PER_SOL + BigInt((match[2] ?? "").padEnd(SOL_DECIMALS, "0")));
}

export function solanaPayUri(recipient: string, amountLamports: number): string {
  return `solana:${recipient}?amount=${lamportsToSolString(amountLamports)}&label=${encodeURIComponent(LABEL)}`;
}
