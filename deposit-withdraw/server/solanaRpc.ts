// The few Solana RPC calls this server needs, over plain fetch. Reads are observations: a failed
// read never means "no payment". Errors carry no URL (it can hold an API key).
const TIMEOUT_MS = 10_000;
const CONFIRMED = "confirmed";
const FINALIZED = "finalized";

export class RpcError extends Error {
  /** `refused`: HTTP 401, 403 or 429, the endpoint does not want this server. */
  readonly kind: "refused" | "unreachable" | "rejected";
  constructor(kind: RpcError["kind"], method: string, detail: string) {
    super(`Solana RPC ${method}: ${detail}`);
    this.name = "RpcError";
    this.kind = kind;
  }
}

export type SignatureState = "succeeded" | "failed" | "unknown";

export interface SolanaRpc {
  getBalance(address: string): Promise<number>;
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  /** A block height that can no longer be rolled back. */
  getFinalizedBlockHeight(): Promise<number>;
  /** `unknown` means "not seen yet", never "failed". */
  getSignatureState(signature: string): Promise<SignatureState>;
  /** Hands a signed transaction to the network. Resolving is not a confirmation. */
  sendTransaction(wireTransaction: string): Promise<void>;
}

const REFUSED_STATUS = new Set([401, 403, 429]);

export function solanaRpc(url: string): SolanaRpc {
  let nextId = 0;
  async function call<T>(method: string, params: unknown[]): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new RpcError("unreachable", method, "no answer");
    }
    if (!response.ok) {
      throw new RpcError(REFUSED_STATUS.has(response.status) ? "refused" : "unreachable", method, `HTTP ${response.status}`);
    }
    const body = (await response.json().catch(() => null)) as { result?: T; error?: { code?: number } } | null;
    if (body === null) throw new RpcError("unreachable", method, "unreadable answer");
    if (body.error !== undefined || body.result === undefined) {
      throw new RpcError("rejected", method, `error ${body.error?.code ?? "without code"}`);
    }
    return body.result;
  }

  return {
    async getBalance(address) {
      return (await call<{ value: number }>("getBalance", [address, { commitment: CONFIRMED }])).value;
    },
    async getLatestBlockhash() {
      return (await call<{ value: { blockhash: string; lastValidBlockHeight: number } }>("getLatestBlockhash", [{ commitment: CONFIRMED }])).value;
    },
    getFinalizedBlockHeight() {
      return call<number>("getBlockHeight", [{ commitment: FINALIZED }]);
    },
    async getSignatureState(signature) {
      const statuses = await call<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>("getSignatureStatuses", [
        [signature],
        { searchTransactionHistory: true },
      ]);
      const status = statuses.value[0];
      if (status === null || status === undefined) return "unknown";
      // "processed" can still be dropped or replaced, success and failure alike: wait for "confirmed".
      if (status.confirmationStatus !== CONFIRMED && status.confirmationStatus !== FINALIZED) return "unknown";
      return status.err === null ? "succeeded" : "failed";
    },
    async sendTransaction(wireTransaction) {
      await call<string>("sendTransaction", [wireTransaction, { encoding: "base64", preflightCommitment: CONFIRMED }]);
    },
  };
}

/** One line for the operator at startup when the endpoint does not answer this server. */
export async function warnIfRpcUnusable(rpc: SolanaRpc): Promise<void> {
  try {
    await rpc.getLatestBlockhash();
  } catch (error) {
    const refused = error instanceof RpcError && error.kind === "refused";
    console.warn(
      refused
        ? "The Solana RPC endpoint refused this server (HTTP 401, 403 or 429). Set SOLANA_RPC_URL to your own RPC provider. Until then balances are hidden and withdrawals are refused."
        : "The Solana RPC endpoint did not answer. Check SOLANA_RPC_URL and the network. Until then balances are hidden and withdrawals are refused.",
    );
  }
}
