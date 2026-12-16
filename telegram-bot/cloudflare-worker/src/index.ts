// Telegram bot on Cloudflare Workers that sends private SOL transfers with the Invisible SDK.
//
//   /send <destination> [instant|1h|24h|7d]   open a transfer (the user then sends 1.5 to 100 SOL)
//   /status                                    transfers of this chat
//   /refund [transferId]                       refund before the payout is locked
//   /recover <Recovery Code>                   refund with the code alone (no stored data needed)
//
// Telegram calls the Worker (webhook). The Worker hands every update to ONE Durable Object, which
// keeps the SDK client, the transfer records (encrypted, in its own storage) and an alarm. While a
// transfer is open, the alarm fires every ALARM_INTERVAL_MS: it restarts watching after the object
// was evicted or restarted, so no permanent process is needed. A transfer belongs to the private
// chat that created it. The bot runs on Solana Mainnet: these are real SOL.
import "./frostWasm.js"; // first: lets the SDK load its FROST wasm on Workers
import { DurableObject } from "cloudflare:workers";
import { Bot, webhookCallback } from "grammy";
import { CommandError, normalizeError, PolicyValidationError, TransportError } from "@invisible-labs/sdk";
import {
  connect,
  createTransfer,
  listTransfers,
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  refundTransfer,
  removeTransfer,
  waitForTransfer,
  type PayoutWindow,
  type TransferClient,
  type TransferRecord,
  type TransferResult,
} from "@invisible-labs/sdk/transfer";
import { durableObjectStorage, STORAGE_KEY_BYTES } from "./doStorage.js";

const WEBHOOK_PATH = "/telegram";
const SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";
const BOT_OBJECT_NAME = "bot";
const PRIVATE_CHAT = "private";
const LAMPORTS_PER_SOL = 1_000_000_000n;
const SOL_DECIMALS = 9;
const PAYOUT_WINDOWS = ["instant", "1h", "24h", "7d"] as const satisfies readonly PayoutWindow[];
const NETWORK = "mainnet";
const SEND_USAGE = "Usage: /send <destination> [instant|1h|24h|7d]";
/** A first argument like "1.5": the amount of the old `/send <amount> <destination>` form. */
const AMOUNT_ARGUMENT = /^\d+(?:[.,]\d+)?$/;
const AMOUNT_NOT_NEEDED_TEXT =
  "The amount is no longer needed: open the transfer, then send any amount in the range shown.\n" + SEND_USAGE;
const DEPOSIT_RULE_TEXT =
  "One transfer, from a wallet you own. The first transfer in this range sets the amount; " +
  "another amount, a second transfer or a late one is not credited.";
const WAITING_FOR_DEPOSIT_TEXT = "waiting for a deposit";
/** Names this app in the hash of Telegram user ids. Never change it. */
const APP_NAMESPACE = "telegram-bot-worker.invisible-examples";
const MIN_USER_ID_SECRET_BYTES = 32;
const REFUND_TEXT = {
  requestedUntracked: "Refund requested. The SOL goes back to the wallet you paid from; check it there.",
  invalidCode: "This Recovery Code is not valid. Check it and try again.",
  refused: "This transfer cannot be refunded now.",
  unknown: "Your refund request may have gone through. Check the wallet you paid from.",
  busy: "The service is busy or paused. Nothing was refunded yet. Try again later.",
  generic: "Something went wrong. Please try again.",
} as const;
const NO_SENDER_TEXT = "I cannot tell who is sending this. Message me from your own account, in a private chat.";
/** A public demo bot: at most this many open transfers per chat (created or being created). */
const MAX_OPEN_TRANSFERS_PER_CHAT = 2;
/** /status lists at most this many transfers, newest first. */
const MAX_STATUS_LINES = 10;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
/** While a transfer is open, wake up this often to restart watching after an eviction. */
const ALARM_INTERVAL_MS = 30_000;
/** Delay before watching a transfer again after waitForTransfer rejected (attestation, network). */
const REWATCH_DELAY_MS = 15_000;
/**
 * A transfer still without outcome this long after its last deadline (deposit, or payout once
 * known) is no longer watched nor counted against the chat limit. /status still shows it.
 */
const STALE_AFTER_MS = MS_PER_DAY;
/** Ended transfers are removed from storage this long after creation. */
const ENDED_RETENTION_MS = 7 * MS_PER_DAY;
/** Give up an outcome message after this many refused sends (bot blocked, chat deleted). */
const MAX_REPORT_ATTEMPTS = 20;
// Plain (not secret) storage entries about the messages of one transfer.
const DEPOSIT_SENT_PREFIX = "notified:deposit:";
const OUTCOME_PREFIX = "notified:outcome:";
const REPORT_ATTEMPTS_PREFIX = "notified:attempts:";
type OutcomeNotice = "sent" | "abandoned";

async function sameSecret(received: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all(
    [received, expected].map((value) => crypto.subtle.digest("SHA-256", encoder.encode(value))),
  );
  return crypto.subtle.timingSafeEqual(a!, b!);
}

// The Worker: accept Telegram webhooks on WEBHOOK_PATH, check the secret, forward to the object.
export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== WEBHOOK_PATH) return new Response("Not found", { status: 404 });
    // Checked here too, so anonymous requests never reach (or wake) the Durable Object.
    if (!(await sameSecret(request.headers.get(SECRET_HEADER) ?? "", env.TELEGRAM_WEBHOOK_SECRET))) {
      return new Response("Unauthorized", { status: 401 });
    }
    return env.BOT.get(env.BOT.idFromName(BOT_OBJECT_NAME)).fetch(request);
  },
} satisfies ExportedHandler<Env>;

function formatSol(lamports: number): string {
  const whole = BigInt(lamports) / LAMPORTS_PER_SOL;
  const fraction = (BigInt(lamports) % LAMPORTS_PER_SOL).toString().padStart(SOL_DECIMALS, "0");
  const trimmed = fraction.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : `${whole}`;
}

/** "between 1.5 and 100 SOL" */
function rangeText(minLamports: number, maxLamports: number): string {
  return `between ${formatSol(minLamports)} and ${formatSol(maxLamports)} SOL`;
}

/** Splits `/send` arguments: null when invalid, "amount" for the old form with a leading amount. */
function parseSend(args: string): { destination: string; payoutWindow: PayoutWindow } | "amount" | null {
  const [destination = "", windowText = "instant"] = args.trim().split(/\s+/);
  if (AMOUNT_ARGUMENT.test(destination)) return "amount";
  const payoutWindow = PAYOUT_WINDOWS.find((window) => window === windowText);
  if (!destination || !payoutWindow) return null;
  return { destination, payoutWindow };
}

/** The credited deposit for /status, or "waiting for a deposit" while none is credited. */
function receivedText({ last, result }: TransferRecord): string | null {
  const received = result?.outcome === "paid" ? result.receivedLamports : (last?.receivedLamports ?? 0);
  if (received > 0) return `received ${formatSol(received)} SOL`;
  return result ? null : WAITING_FOR_DEPOSIT_TEXT;
}

function statusLine(record: TransferRecord, state: string): string {
  const { transfer, last, result } = record;
  const refundable = !result && last?.refundable ? " (refundable)" : "";
  const received = receivedText(record);
  return `<code>${transfer.transferId}</code> ${transfer.payoutWindow}: ${state}${refundable}${received ? `, ${received}` : ""}`;
}

/** Sent once the deposit is credited, with the amount that counts. */
function depositReceivedText(transferId: string, receivedLamports: number): string {
  const received = receivedLamports > 0 ? `${formatSol(receivedLamports)} SOL received` : "Deposit received";
  return `💸 ${received} for <code>${transferId}</code>.`;
}

/** Text from outside (errors) inside an HTML message. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function outcomeText(result: TransferResult): string {
  switch (result.outcome) {
    case "paid":
      return `✅ Paid: received ${formatSol(result.receivedLamports)} SOL, sent ${formatSol(result.paidLamports)} SOL to the destination.`;
    case "refunded":
      return `↩️ Refunded: ${formatSol(result.refundedLamports)} SOL returned to the sending wallet.`;
    case "expired":
      // The SDK constants equal the range of every request (the SDK rejects any other range).
      return `⌛ Expired: no deposit ${rangeText(MIN_ENTRY_AMOUNT_LAMPORTS, MAX_ENTRY_AMOUNT_LAMPORTS)} arrived in time. Nothing was paid out.`;
    case "failed":
      return "❌ Failed: the transfer ended without payout or refund. Contact support with its id.";
  }
}

/** A sentence for the user; the raw error (codes, amounts) is never shown. */
function refundErrorText(error: unknown): string {
  if (error instanceof PolicyValidationError) return REFUND_TEXT.invalidCode;
  if (error instanceof CommandError && error.code === "REJECTED_STATE") return REFUND_TEXT.refused;
  if (error instanceof CommandError && error.code === "RETRYABLE_BUSY") return REFUND_TEXT.busy;
  if (error instanceof TransportError) return REFUND_TEXT.unknown;
  // The request left but its answer was lost: the refund may have been accepted.
  if (error instanceof CommandError && error.code === "REJECTED_STALE_JOB" && error.coordinatorCode === undefined) {
    return REFUND_TEXT.unknown;
  }
  return REFUND_TEXT.generic;
}

function base64ToBytes(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

/** No outcome long after its last known deadline: stop spending alarms on it. */
function isStale({ transfer, last, result }: TransferRecord, nowMs: number): boolean {
  if (result) return false;
  const lastDeadlineMs = Math.max(transfer.depositExpiresAtMs, last?.payoutDeadlineMs ?? 0);
  return nowMs > lastDeadlineMs + STALE_AFTER_MS;
}

export class TelegramBot extends DurableObject<Env> {
  private readonly bot: Bot;
  private readonly handleWebhook: (request: Request) => Promise<Response>;
  private clientPromise: Promise<TransferClient> | null = null;
  /** Transfers watched by this instance. Lost on eviction; the alarm restarts them. */
  private readonly watching = new Set<string>();
  /** Transfers being created, per chat, so quick repeated /send cannot pass the chat limit. */
  private readonly creating = new Map<string, number>();
  /** Messages of one transfer go out one after the other (deposit before outcome). */
  private readonly messageQueues = new Map<string, Promise<unknown>>();
  private resumed = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.bot = new Bot(env.TELEGRAM_BOT_TOKEN, {
      // Optional: another Bot API server (a self-hosted one, or a local fake in tests).
      client: env.TELEGRAM_API_ROOT ? { apiRoot: env.TELEGRAM_API_ROOT } : {},
    });
    this.registerCommands();
    this.handleWebhook = webhookCallback(this.bot, "cloudflare-mod", {
      secretToken: env.TELEGRAM_WEBHOOK_SECRET,
      // A slow handler (a cold connect, a refund) still answers Telegram in time; otherwise
      // Telegram would deliver the same update again. The handler goes on in this object.
      onTimeout: "return",
    });
  }

  /** One SDK client per Durable Object instance. A failed connect is retried on the next use. */
  private client(): Promise<TransferClient> {
    this.clientPromise ??= (async () => {
      const storageKey = base64ToBytes(this.env.STORAGE_KEY);
      if (storageKey.byteLength !== STORAGE_KEY_BYTES) throw new Error(`STORAGE_KEY must be ${STORAGE_KEY_BYTES} bytes in base64`);
      const userIdSecret = this.env.USER_ID_SECRET;
      // Checked here: the SDK would only refuse a short secret at the first transfer.
      if (
        new TextEncoder().encode(userIdSecret).byteLength < MIN_USER_ID_SECRET_BYTES ||
        userIdSecret.trim() !== userIdSecret
      ) {
        throw new Error(`USER_ID_SECRET must be at least ${MIN_USER_ID_SECRET_BYTES} bytes, without leading or trailing whitespace`);
      }
      const client = await connect({
        network: NETWORK,
        // Persistence is off by default. Turn it on, in this Durable Object's storage encrypted
        // with STORAGE_KEY, so a restart or an eviction loses nothing.
        clientPersistence: true,
        storage: await durableObjectStorage(this.ctx.storage, storageKey),
        // Hashes each Telegram user id locally (keyed with USER_ID_SECRET), so a user's own deposits
        // never pay that user. Never rotate the secret: earlier deposits would no longer be excluded.
        appNamespace: APP_NAMESPACE,
        userIdSecret,
      });
      if (!client.durableStorage) throw new Error("transfer records would live in memory only");
      return client;
    })();
    this.clientPromise.catch(() => {
      this.clientPromise = null;
    });
    return this.clientPromise;
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.resumed) {
      // First request after a start: pick up open transfers without waiting for the alarm.
      this.resumed = true;
      void this.resume().catch((error) => {
        this.resumed = false;
        console.error("resume:", normalizeError(error));
      });
    }
    return this.handleWebhook(request);
  }

  /** Restarts watching after an eviction, retries missed outcome messages, re-arms while needed. */
  async alarm(): Promise<void> {
    try {
      await this.resume();
    } catch (error) {
      console.error("alarm:", normalizeError(error));
      await this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
    }
  }

  private async resume(): Promise<void> {
    const client = await this.client();
    const nowMs = Date.now();
    let pending = 0;
    for (const record of await listTransfers(client)) {
      const { transferId, metadata, createdAtMs } = record.transfer;
      const chatId = metadata.chatId;
      if (!chatId) continue;
      if (record.result) {
        const notice = await this.ctx.storage.get<OutcomeNotice>(OUTCOME_PREFIX + transferId);
        if (notice === undefined) {
          // The SDK stored an outcome, but its message was refused or never sent.
          if (!(await this.report(transferId, chatId, record.result))) pending += 1;
        } else if (nowMs > createdAtMs + ENDED_RETENTION_MS) {
          await removeTransfer(client, transferId);
          await this.ctx.storage.delete([DEPOSIT_SENT_PREFIX + transferId, OUTCOME_PREFIX + transferId]);
        }
        continue;
      }
      if (isStale(record, nowMs)) continue;
      pending += 1;
      this.watch(record);
    }
    if (pending > 0) await this.armAlarm();
  }

  private async armAlarm(): Promise<void> {
    const next = Date.now() + ALARM_INTERVAL_MS;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > next) await this.ctx.storage.setAlarm(next);
    // An alarm already due sooner is kept; alarm() re-arms after each run.
  }

  private async say(chatId: string, text: string): Promise<boolean> {
    try {
      await this.bot.api.sendMessage(chatId, text, { parse_mode: "HTML" });
      return true;
    } catch (error) {
      console.error(`could not message chat ${chatId}:`, normalizeError(error));
      return false;
    }
  }

  /** Runs `task` after the previous message task of the same transfer. */
  private inOrder<T>(transferId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.messageQueues.get(transferId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.messageQueues.set(transferId, next);
    void next.finally(() => {
      if (this.messageQueues.get(transferId) === next) this.messageQueues.delete(transferId);
    });
    return next;
  }

  /** Sends the outcome once. Returns false while it is still to be sent. */
  private report(transferId: string, chatId: string, result: TransferResult): Promise<boolean> {
    return this.inOrder(transferId, async () => {
      if ((await this.ctx.storage.get<OutcomeNotice>(OUTCOME_PREFIX + transferId)) !== undefined) return true;
      if (await this.say(chatId, `${outcomeText(result)}\nTransfer <code>${transferId}</code>`)) {
        await this.ctx.storage.put(OUTCOME_PREFIX + transferId, "sent" satisfies OutcomeNotice);
        await this.ctx.storage.delete(REPORT_ATTEMPTS_PREFIX + transferId);
        return true;
      }
      const attempts = ((await this.ctx.storage.get<number>(REPORT_ATTEMPTS_PREFIX + transferId)) ?? 0) + 1;
      if (attempts < MAX_REPORT_ATTEMPTS) {
        await this.ctx.storage.put(REPORT_ATTEMPTS_PREFIX + transferId, attempts);
        return false;
      }
      await this.ctx.storage.put(OUTCOME_PREFIX + transferId, "abandoned" satisfies OutcomeNotice);
      await this.ctx.storage.delete(REPORT_ATTEMPTS_PREFIX + transferId);
      return true;
    });
  }

  private reportDeposit(transferId: string, chatId: string, receivedLamports: number): Promise<void> {
    return this.inOrder(transferId, async () => {
      const [deposit, outcome] = await Promise.all([
        this.ctx.storage.get(DEPOSIT_SENT_PREFIX + transferId),
        this.ctx.storage.get(OUTCOME_PREFIX + transferId),
      ]);
      if (deposit !== undefined || outcome !== undefined) return;
      if (await this.say(chatId, depositReceivedText(transferId, receivedLamports))) {
        await this.ctx.storage.put(DEPOSIT_SENT_PREFIX + transferId, true);
      }
    });
  }

  /** Follows one transfer to its outcome in the background. At most one watcher per transfer. */
  private watch(record: TransferRecord): void {
    const { transferId, metadata } = record.transfer;
    const chatId = metadata.chatId!;
    if (this.watching.has(transferId)) return;
    this.watching.add(transferId);
    const run = async () => {
      const client = await this.client();
      let latest = record;
      while (!isStale(latest, Date.now())) {
        try {
          const result = await waitForTransfer(client, transferId, {
            onUpdate: (update) => {
              latest = { ...latest, last: update };
              if (update.phase === "processing") void this.reportDeposit(transferId, chatId, update.receivedLamports);
            },
          });
          await this.report(transferId, chatId, result);
          return;
        } catch (error) {
          // The transfer goes on without us; watch it again a bit later.
          console.error(`watch ${transferId}:`, normalizeError(error));
          await new Promise((resolve) => setTimeout(resolve, REWATCH_DELAY_MS));
        }
      }
    };
    // Not awaited: a watcher runs for minutes. The open coordinator socket keeps the object in
    // memory; if it is evicted anyway, the alarm starts a new watcher from the stored record.
    void run()
      .catch((error) => console.error(`watch ${transferId}:`, normalizeError(error)))
      .finally(() => this.watching.delete(transferId));
  }

  private async chatTransfers(chatId: string): Promise<readonly TransferRecord[]> {
    const records = await listTransfers(await this.client());
    return records.filter((record) => record.transfer.metadata.chatId === chatId);
  }

  /** Open transfers of a chat that still count: not ended, not stale. */
  private async openTransfers(chatId: string): Promise<readonly TransferRecord[]> {
    const nowMs = Date.now();
    return (await this.chatTransfers(chatId)).filter((record) => !record.result && !isStale(record, nowMs));
  }

  private registerCommands(): void {
    const bot = this.bot;
    const allowedUsers = new Set(this.env.ALLOWED_USER_IDS.split(",").filter(Boolean));
    // Private chats only: in a group, every member would see the Recovery Code and could refund.
    bot.use((ctx, next) => (ctx.chat?.type === PRIVATE_CHAT ? next() : undefined));
    bot.use((ctx, next) => (allowedUsers.size === 0 || allowedUsers.has(String(ctx.from?.id)) ? next() : undefined));

    bot.command("start", (ctx) =>
      ctx.reply(
        `Send SOL privately (real SOL, one transfer ${rangeText(MIN_ENTRY_AMOUNT_LAMPORTS, MAX_ENTRY_AMOUNT_LAMPORTS)}).\n` +
          "/send <destination> [instant|1h|24h|7d]\n/status, /refund [transferId]\n/recover <Recovery Code>",
      ),
    );

    bot.command("send", async (ctx) => {
      // The sender's own Telegram id, on every transfer. Without a real sender (no `from`, or a
      // message sent on behalf of a chat) the transfer is refused: never fall back to the chat id.
      if (!ctx.from || ctx.from.is_bot || ctx.senderChat) return ctx.reply(NO_SENDER_TEXT);
      const userId = String(ctx.from.id);
      const parsed = parseSend(ctx.match);
      if (parsed === "amount") return ctx.reply(AMOUNT_NOT_NEEDED_TEXT);
      if (!parsed) return ctx.reply(SEND_USAGE);
      const { destination, payoutWindow } = parsed;
      const chatId = String(ctx.chat.id);
      // Reserve the slot before the first await, so concurrent /send see it.
      const creating = this.creating.get(chatId) ?? 0;
      this.creating.set(chatId, creating + 1);
      const release = () => {
        const left = (this.creating.get(chatId) ?? 1) - 1;
        if (left > 0) this.creating.set(chatId, left);
        else this.creating.delete(chatId);
      };
      try {
        if ((await this.openTransfers(chatId)).length + creating >= MAX_OPEN_TRANSFERS_PER_CHAT) {
          release();
          return ctx.reply(`This chat already has ${MAX_OPEN_TRANSFERS_PER_CHAT} open transfers. Wait for one to end.`);
        }
        await this.armAlarm();
      } catch (error) {
        release();
        throw error;
      }
      // Answer the webhook now: creation can retry for a few seconds.
      void this.openTransfer(chatId, userId, destination, payoutWindow).finally(release);
    });

    bot.command("status", async (ctx) => {
      const records = [...(await this.chatTransfers(String(ctx.chat.id)))].sort(
        (a, b) => b.transfer.createdAtMs - a.transfer.createdAtMs,
      );
      if (records.length === 0) return ctx.reply("No transfer in this chat.");
      const nowMs = Date.now();
      const lines = records.slice(0, MAX_STATUS_LINES).map((record) => {
        const { last, result } = record;
        const state = result?.outcome ?? (isStale(record, nowMs) ? "unknown" : (last?.phase ?? "awaiting_deposit"));
        return statusLine(record, state);
      });
      if (records.length > MAX_STATUS_LINES) lines.push(`and ${records.length - MAX_STATUS_LINES} older`);
      return ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
    });

    bot.command("refund", async (ctx) => {
      const open = await this.openTransfers(String(ctx.chat.id));
      const wanted = ctx.match.trim();
      const record = wanted
        ? open.find(({ transfer }) => transfer.transferId === wanted)
        : open.length === 1
          ? open[0]
          : undefined;
      if (!record) return ctx.reply("Usage: /refund <transferId> (one of this chat's open transfers)");
      try {
        const accepted = await refundTransfer(await this.client(), record.transfer.transferId);
        return ctx.reply(`Refund of ${formatSol(accepted.amountLamports)} SOL accepted, in progress.`);
      } catch (error) {
        return ctx.reply(refundErrorText(error));
      }
    });

    // Refund with the Recovery Code alone: works after the records were lost. Never logged.
    bot.command("recover", async (ctx) => {
      const recoveryCode = ctx.match.trim();
      if (!recoveryCode) return ctx.reply("Usage: /recover <Recovery Code>");
      try {
        const accepted = await refundTransfer(await this.client(), { recoveryCode });
        // tracked: this object still follows the transfer and reports "Refunded" to its chat.
        return ctx.reply(
          accepted.tracked
            ? `Refund of ${formatSol(accepted.amountLamports)} SOL accepted, in progress.`
            : REFUND_TEXT.requestedUntracked,
        );
      } catch (error) {
        return ctx.reply(refundErrorText(error));
      }
    });

    bot.catch(({ error, ctx }) => {
      console.error(`update ${ctx.update.update_id}:`, normalizeError(error));
      void ctx.reply("Something went wrong, please try again.").catch(() => {});
    });
  }

  private async openTransfer(
    chatId: string,
    userId: string,
    destination: string,
    payoutWindow: PayoutWindow,
  ): Promise<void> {
    try {
      const transfer = await createTransfer(await this.client(), {
        destination, // no amount: the first deposit in the range sets it
        payoutWindow,
        userId,
        metadata: { chatId }, // stays in this object's encrypted storage, never sent
      });
      const minutesLeft = Math.floor((transfer.depositExpiresAtMs - Date.now()) / MS_PER_MINUTE);
      await this.say(
        chatId,
        `Send ${rangeText(transfer.minDepositLamports, transfer.maxDepositLamports)} to\n` +
          `<code>${transfer.depositAddress}</code>\n` +
          `before ${new Date(transfer.depositExpiresAtMs).toISOString()} (${minutesLeft} min).\n` +
          `${DEPOSIT_RULE_TEXT}\n` +
          "A refund goes back to the wallet you paid from.\n" +
          `Transfer <code>${transfer.transferId}</code>`,
      );
      // Shown once, in its own message. Never logged, never stored in clear.
      await this.say(
        chatId,
        `🔑 Your Recovery Code for <code>${transfer.transferId}</code>:\n<code>${transfer.recoveryCode}</code>\n` +
          "Save it now. It is shown only once.\n" +
          "If this bot loses your transfer, send /recover &lt;Recovery Code&gt; to get your deposit back to " +
          "the wallet you paid from, until its payout is locked. After that, a refund is no longer possible.\n" +
          "It cannot send your SOL anywhere else. Do not share it: anyone with it can cancel your transfer. " +
          "Telegram keeps this chat's history.",
      );
      const [record] = (await listTransfers(await this.client())).filter(
        (stored) => stored.transfer.transferId === transfer.transferId,
      );
      if (record) this.watch(record);
    } catch (error) {
      await this.say(chatId, `Could not create the transfer: ${escapeHtml(normalizeError(error))}`);
    }
  }
}
