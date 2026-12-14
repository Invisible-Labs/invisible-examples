// SOL amounts as text, lamports as safe integers. BigInt only: never a float.
const LAMPORTS_PER_SOL = 1_000_000_000n;
const SOL_DECIMALS = 9;

/** "1.5" -> 1500000000, exact. Null for anything that is not a plain SOL amount. */
export function solToLamports(text: unknown): number | null {
  const match = typeof text === "string" ? /^(\d{1,12})(?:\.(\d{1,9}))?$/.exec(text.trim()) : null;
  if (!match) return null;
  const lamports = BigInt(match[1]!) * LAMPORTS_PER_SOL + BigInt((match[2] ?? "").padEnd(SOL_DECIMALS, "0"));
  return lamports <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(lamports) : null;
}

export function lamportsToSol(lamports: number): string {
  const value = BigInt(lamports);
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(SOL_DECIMALS, "0").replace(/0+$/, "");
  return fraction ? `${value / LAMPORTS_PER_SOL}.${fraction}` : `${value / LAMPORTS_PER_SOL}`;
}
