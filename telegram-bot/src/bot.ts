// Telegram bot that sends private SOL transfers with the Invisible SDK.
//
//   /send <destination> [instant|1h|24h|7d]   open a transfer (the user then sends 1.5 to 100 SOL)
//   /status                                    transfers of this chat
//   /refund [transferId]                       refund before the payout is locked
//   /recover <Recovery Code>                   refund with the code alone (no stored data needed)
//
// Transfer records (with their Recovery Code) live in an encrypted folder, so a restart
// resumes every open transfer. A transfer belongs to the chat that created it.
// The bot runs on Solana Mainnet: these are real SOL.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Bot } from "grammy";
import { CommandError, normalizeError, PolicyValidationError, TransportError } from "@invisible-labs/sdk";
import { fileStorage } from "@invisible-labs/sdk/node";
import {
  connect,
  close,
  createTransfer,
  listTransfers,
  MAX_ENTRY_AMOUNT_LAMPORTS,
  MIN_ENTRY_AMOUNT_LAMPORTS,
  refundTransfer,
  waitForTransfer,
  type PayoutWindow,
  type TransferRecord,
  type TransferResult,
} from "@invisible-labs/sdk/transfer";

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
const APP_NAMESPACE = "telegram-bot.invisible-examples";
const SECRET_BYTES = 32;
const MIN_USER_ID_SECRET_BYTES = 32;
const REFUND_TEXT = {
  requestedUntracked: "Refund requested. The SOL goes back to the wallet you paid from; check it there.",
  invalidCode: "This Recovery Code is not valid. Check it and try again.",
  refused: "This transfer cannot be refunded now.",
  unknown: "Your refund request may have gone through. Check the wallet you paid from.",
  busy: "The service is busy or paused. Nothing was refunded yet. Try again later.",
  generic: "Something went wrong. Please try again.",
} as const;
const PRIVATE_CHAT = "private";
const RECOVER_IN_PRIVATE_TEXT = "Send /recover to me in a private chat: a Recovery Code must stay secret.";
const NO_SENDER_TEXT = "I cannot tell who is sending this. Message me from your own account, in a private chat.";
/** Delay before watching a transfer again after waitForTransfer rejected (attestation, network). */
const REWATCH_DELAY_MS = 30_000;
const MS_PER_MINUTE = 60_000;

// Every setting comes from the environment (a .env file is optional, see package.json "start").
const env = process.env;
function fail(message: string): never {
  console.error(`Configuration error: ${message}`);
  process.exit(1);
}
const token = env.TELEGRAM_BOT_TOKEN || fail("set TELEGRAM_BOT_TOKEN (see README: BotFather)");
const dataDir = env.DATA_DIR || "./data";
const demoMode = env.DEMO_MODE === "true";
/** Optional allow list of Telegram user ids, comma separated. Empty: everyone may use the bot. */
const allowedUsers = new Set((env.ALLOWED_USER_IDS ?? "").split(",").filter(Boolean));

/**
 * STORAGE_KEY encrypts the transfer records (with their Recovery Codes) on disk; USER_ID_SECRET keys
 * the hash of Telegram user ids. Both must come from a secret store, outside DATA_DIR, and never
 * change. Only DEMO_MODE=true generates them into DATA_DIR, so a quick test needs a token only.
 */
function loadSecrets(): { storageKey: Buffer; userIdSecret: string } {
  if (env.STORAGE_KEY && env.USER_ID_SECRET) {
    return { storageKey: Buffer.from(env.STORAGE_KEY, "base64"), userIdSecret: env.USER_ID_SECRET };
  }
  if (!demoMode) fail("set STORAGE_KEY and USER_ID_SECRET (or DEMO_MODE=true for a quick test)");
  console.warn("DEMO_MODE: secrets generated in DATA_DIR. Do not use this for real users.");
  const file = join(dataDir, "demo-secrets.json");
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const fresh = {
      storageKey: randomBytes(SECRET_BYTES).toString("base64"),
      userIdSecret: randomBytes(SECRET_BYTES).toString("base64"),
    };
    writeFileSync(file, JSON.stringify(fresh), { mode: 0o600, flag: "wx" });
  }
  const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  return { storageKey: Buffer.from(saved.storageKey!, "base64"), userIdSecret: saved.userIdSecret! };
}
const secrets = loadSecrets();
if (secrets.storageKey.length !== SECRET_BYTES) fail(`STORAGE_KEY must be ${SECRET_BYTES} bytes in base64`);
// Checked here: the SDK would only refuse a short secret at the first transfer.
if (
  Buffer.byteLength(secrets.userIdSecret, "utf8") < MIN_USER_ID_SECRET_BYTES ||
  secrets.userIdSecret.trim() !== secrets.userIdSecret
) {
  fail(`USER_ID_SECRET must be at least ${MIN_USER_ID_SECRET_BYTES} bytes, without leading or trailing whitespace`);
}

const client = await connect({
  network: NETWORK,
  // Persistence is off by default. Turn it on so encrypted records survive restarts:
  // a crash after the deposit loses nothing.
  clientPersistence: true,
  storage: fileStorage(join(dataDir, "transfers"), { encryptionKey: secrets.storageKey }),
  // Hashes each Telegram user id locally (keyed with USER_ID_SECRET), so a user's own deposits
  // never pay that user. Never rotate the secret: earlier deposits would no longer be excluded.
  appNamespace: APP_NAMESPACE,
  userIdSecret: secrets.userIdSecret,
  ...(env.INVISIBLE_COORDINATOR_URL && { coordinatorUrl: env.INVISIBLE_COORDINATOR_URL }),
});
if (!client.durableStorage) fail("transfer records would live in memory only; check DATA_DIR");

const bot = new Bot(token, {
  // Optional: a self-hosted Bot API server (https://github.com/tdlib/telegram-bot-api).
  client: env.TELEGRAM_API_BASE_URL ? { apiRoot: env.TELEGRAM_API_BASE_URL } : {},
});

// Optional allow list: ignore everyone else.
bot.use((ctx, next) =>
  allowedUsers.size === 0 || allowedUsers.has(String(ctx.from?.id)) ? next() : undefined,
);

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

const say = (chatId: string, text: string) =>
  bot.api.sendMessage(chatId, text, { parse_mode: "HTML" }).catch((error) => {
    console.error(`could not message chat ${chatId}:`, normalizeError(error));
  });

/** Follows one transfer to its outcome and reports to its chat. Never throws. */
async function watch(transferId: string, chatId: string): Promise<void> {
  let phase: string | null = null;
  for (;;) {
    try {
      const result = await waitForTransfer(client, transferId, {
        onUpdate(update) {
          if (update.phase === "processing" && phase !== "processing") {
            void say(chatId, depositReceivedText(transferId, update.receivedLamports));
          }
          phase = update.phase;
        },
      });
      await say(chatId, `${outcomeText(result)}\nTransfer <code>${transferId}</code>`);
      return;
    } catch (error) {
      // The transfer goes on without us; watch it again a bit later.
      console.error(`watch ${transferId}:`, normalizeError(error));
      await new Promise((resolve) => setTimeout(resolve, REWATCH_DELAY_MS));
    }
  }
}

async function chatTransfers(chatId: string, active?: boolean): Promise<TransferRecord[]> {
  const records = await listTransfers(client, active === undefined ? {} : { active });
  return records.filter((record) => record.transfer.metadata.chatId === chatId);
}

bot.command("start", (ctx) =>
  ctx.reply(
    `Send SOL privately (real SOL, one transfer ${rangeText(MIN_ENTRY_AMOUNT_LAMPORTS, MAX_ENTRY_AMOUNT_LAMPORTS)}).\n` +
      "/send <destination> [instant|1h|24h|7d]\n" +
      "/status, /refund [transferId]\n" +
      "/recover <Recovery Code>",
  ),
);

bot.command("send", async (ctx) => {
  // The sender's own Telegram id, on every transfer. Without a real sender the transfer is refused:
  // a channel post has no `from`, and a message sent on behalf of a chat (anonymous group admin,
  // linked channel) carries a placeholder user shared by everyone. Never fall back to the chat id,
  // which is shared by every member of a group.
  if (!ctx.from || ctx.from.is_bot || ctx.senderChat) return ctx.reply(NO_SENDER_TEXT);
  const userId = String(ctx.from.id);
  const parsed = parseSend(ctx.match);
  if (parsed === "amount") return ctx.reply(AMOUNT_NOT_NEEDED_TEXT);
  if (!parsed) return ctx.reply(SEND_USAGE);
  const { destination, payoutWindow } = parsed;
  const chatId = String(ctx.chat.id);
  // Not awaited: creation can retry for a few seconds and must not block other chats.
  void (async () => {
    try {
      const transfer = await createTransfer(client, {
        destination, // no amount: the first deposit in the range sets it
        payoutWindow,
        userId,
        metadata: { chatId }, // stays in local storage, never sent
      });
      const minutesLeft = Math.floor((transfer.depositExpiresAtMs - Date.now()) / MS_PER_MINUTE);
      await say(
        chatId,
        `Send ${rangeText(transfer.minDepositLamports, transfer.maxDepositLamports)} to\n` +
          `<code>${transfer.depositAddress}</code>\n` +
          `before ${new Date(transfer.depositExpiresAtMs).toISOString()} (${minutesLeft} min).\n` +
          `${DEPOSIT_RULE_TEXT}\n` +
          "A refund goes back to the wallet you paid from.\n" +
          `Transfer <code>${transfer.transferId}</code>`,
      );
      // Shown once, in its own message. Never logged.
      await say(
        chatId,
        `🔑 Your Recovery Code for <code>${transfer.transferId}</code>:\n<code>${transfer.recoveryCode}</code>\n` +
          "Save it now. It is shown only once.\n" +
          "If this bot loses your transfer, send /recover &lt;Recovery Code&gt; to get your deposit back to " +
          "the wallet you paid from, until its payout is locked. After that, a refund is no longer possible.\n" +
          "It cannot send your SOL anywhere else. Do not share it: anyone with it can cancel your transfer. " +
          "Telegram keeps this chat's history.",
      );
      void watch(transfer.transferId, chatId);
    } catch (error) {
      await ctx.reply(`Could not create the transfer: ${normalizeError(error)}`);
    }
  })();
});

bot.command("status", async (ctx) => {
  const records = await chatTransfers(String(ctx.chat.id));
  if (records.length === 0) return ctx.reply("No transfer in this chat.");
  const lines = records.map((record) =>
    statusLine(record, record.result?.outcome ?? record.last?.phase ?? "awaiting_deposit"),
  );
  return ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
});

bot.command("refund", async (ctx) => {
  const active = await chatTransfers(String(ctx.chat.id), true);
  const wanted = ctx.match.trim();
  const record = wanted
    ? active.find(({ transfer }) => transfer.transferId === wanted)
    : active.length === 1
      ? active[0]
      : undefined;
  if (!record) return ctx.reply("Usage: /refund <transferId> (one of this chat's open transfers)");
  try {
    const accepted = await refundTransfer(client, record.transfer.transferId);
    return ctx.reply(`Refund of ${formatSol(accepted.amountLamports)} SOL accepted, in progress.`);
  } catch (error) {
    return ctx.reply(refundErrorText(error));
  }
});

// Refund with the Recovery Code alone: works after the bot lost its data. The code is never logged.
bot.command("recover", (ctx) => {
  // A Recovery Code typed in a group would be read by every member.
  if (ctx.chat.type !== PRIVATE_CHAT) return ctx.reply(RECOVER_IN_PRIVATE_TEXT);
  const recoveryCode = ctx.match.trim();
  if (!recoveryCode) return ctx.reply("Usage: /recover <Recovery Code>");
  // Not awaited: the request can take a few seconds and must not block other chats.
  void (async () => {
    try {
      const accepted = await refundTransfer(client, { recoveryCode });
      // tracked: the bot still follows this transfer and reports "Refunded" to the chat that opened it.
      await ctx.reply(
        accepted.tracked
          ? `Refund of ${formatSol(accepted.amountLamports)} SOL accepted, in progress.`
          : REFUND_TEXT.requestedUntracked,
      );
    } catch (error) {
      await ctx.reply(refundErrorText(error)).catch(() => {});
    }
  })();
});

bot.catch(({ error, ctx }) => {
  console.error(`update ${ctx.update.update_id}:`, normalizeError(error));
  void ctx.reply("Something went wrong, please try again.").catch(() => {});
});

// Resume every transfer that was open when the bot stopped.
for (const { transfer } of await listTransfers(client, { active: true })) {
  const chatId = transfer.metadata.chatId;
  if (!chatId) continue;
  void say(chatId, `🔄 Bot restarted, still following <code>${transfer.transferId}</code>.`);
  void watch(transfer.transferId, chatId);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void bot.stop().then(() => close(client)).then(() => process.exit(0)));
}
await bot.start({ onStart: (me) => console.log(`@${me.username} running on Solana ${NETWORK}`) });
