# Telegram bot: private SOL transfers

A Telegram bot that opens a private transfer, shows the deposit address, the accepted range and the
Recovery Code, and reports the amount received and the outcome. One file: [`src/bot.ts`](src/bot.ts).

> Uses `@invisible-labs/sdk` 0.4.0, pinned in `package.json`: open-amount deposits, the request carries no amount.

**Live demo:** [@InvisibleDemoBot](https://t.me/InvisibleDemoBot), on Solana Mainnet with real SOL.
It runs the [Cloudflare Workers variant](cloudflare-worker): private chats only, at most 2 open
transfers per chat.

> **Real funds.** The bot runs on Solana **Mainnet**: users send real SOL (one transfer of 1.5 to 100 SOL).

```
/send <destination> [instant|1h|24h|7d]
/status
/refund [transferId]
/recover <Recovery Code>
```

## 1. Create the bot (BotFather)

1. In Telegram, open a chat with [@BotFather](https://t.me/BotFather).
2. Send `/newbot`, choose a display name, then a username ending in `bot`.
3. BotFather replies with a token like `123456789:AA...`. Keep it secret.
4. Optional: send `/setcommands`, pick your bot, and paste:
   ```
   send - Send SOL privately: /send <destination> [window]
   status - Transfers of this chat
   refund - Refund an open transfer
   recover - Refund with a Recovery Code: /recover <code>
   ```

No channel or group id is needed: users talk to the bot in a private chat (or add it to a group).

## 2. Quick test (local, one variable)

```sh
npm install
cp .env.example .env      # paste TELEGRAM_BOT_TOKEN; DEMO_MODE=true is already set
npm start
```

`DEMO_MODE=true` generates the storage key and the user id secret inside `data/`. Use it on your
own machine only: anyone who copies `data/` can read the Recovery Codes.

## 3. Deploy in 5 minutes

Any host that runs a Docker image with a persistent volume works (a VPS, a container platform).
The bot polls Telegram: no public URL or open port is needed.

1. Create the bot with BotFather (section 1) and copy its token.
2. Generate two secrets once and store them in your password manager or secret store:
   ```sh
   openssl rand -base64 32   # STORAGE_KEY
   openssl rand -base64 32   # USER_ID_SECRET
   ```
3. Set the three variables below on your host (or export them in your shell).
4. Start it with Docker Compose, from this folder:
   ```sh
   docker compose up -d --build
   docker compose logs -f     # "@<your bot> running on mainnet"
   ```
   Or with Docker alone: `docker build -t invisible-telegram-bot .`, then
   `docker run -d --restart unless-stopped -e TELEGRAM_BOT_TOKEN -e STORAGE_KEY -e USER_ID_SECRET -v bot-data:/app/data invisible-telegram-bot`.
5. Send `/start` to your bot.

| Variable             | Required | How to get it                                       |
| -------------------- | -------- | --------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN` | yes      | BotFather, `/newbot` (section 1)                    |
| `STORAGE_KEY`        | yes      | `openssl rand -base64 32`, once                     |
| `USER_ID_SECRET`     | yes      | `openssl rand -base64 32`, once                     |
| `ALLOWED_USER_IDS`   | no       | Comma-separated Telegram user ids; empty = everyone |

Other optional settings: `DATA_DIR` (default `./data`, `/app/data` in the image),
`INVISIBLE_COORDINATOR_URL` (another coordinator, `wss://` only), `TELEGRAM_API_BASE_URL`
(self-hosted Bot API server). Every setting is an environment variable; `.env` is optional.

- **Keep `STORAGE_KEY` in your platform's secret store, never inside `DATA_DIR` or the repository,
  and never change it.** Losing it loses every stored Recovery Code.
- Keep the `/app/data` volume and back it up: it holds the only server copy of each open
  transfer. The image runs as the unprivileged `node` user (uid 1000): the volume must be writable
  by it. Run one bot per volume.
- **Keep `USER_ID_SECRET` separate from `STORAGE_KEY`, in the same secret store, and never change
  it**: it keys the hash of Telegram user ids, and a new value no longer excludes earlier deposits.
  At least 32 bytes, no surrounding whitespace, never logged.
- Outside `DEMO_MODE`, the bot refuses to start without `STORAGE_KEY` and `USER_ID_SECRET`, if
  `USER_ID_SECRET` is too short, and if its records would not be stored durably.

## How it works

- `/send <destination> [window]` calls `createTransfer` without an amount, then replies with the
  deposit address, the accepted range ("Send between 1.5 and 100 SOL", from
  `minDepositLamports` / `maxDepositLamports`), the deadline and the rule: one transfer, from a
  wallet you own; the first transfer in the range sets the amount, and another amount, a second
  transfer or a late one is not credited. The Recovery Code follows in a separate message. If a
  user still types an amount first (`/send 2 <destination>`), the bot answers that the amount is no
  longer needed and opens nothing.
- The bot calls `waitForTransfer`: it posts the amount received once the deposit is credited
  (`receivedLamports`), then `paid` (received and sent amounts), `refunded`, `expired` or `failed`.
  `/status` shows the amount received, or "waiting for a deposit".
- `/refund` refunds an open transfer of the chat while it is refundable. `/recover <Recovery Code>`
  refunds with the code alone, in a private chat only: it works even if the bot lost its data, until
  the payout is locked.
  The refund goes back to the sending wallet. The bot never logs the code, and refund errors are
  answered as plain sentences.
- A transfer belongs to the chat that created it (`metadata.chatId`, kept locally, never sent).
  `/status` and `/refund` only see that chat's transfers.
- The SDK keeps nothing on disk by default. The bot turns persistence on (`clientPersistence: true`
  with `fileStorage`) so a restart can resume every open transfer: each record holds the transfer
  id, status secret, Recovery Code and deposit data, encrypted with `STORAGE_KEY` in `DATA_DIR`.
  See [Sync and reconnect](https://docs.invisible.exchange/docs/sdk/sync/).
- At startup the bot lists active transfers and resumes them, so a crash or restart loses nothing.
- Every transfer carries `userId` = the sender's Telegram user id, hashed locally with
  `USER_ID_SECRET`: a user's own deposits never pay that same user. A message without a real
  sender (channel post, anonymous group admin, message sent on behalf of a chat) is refused: the bot
  never falls back to the chat id, which is shared by every member of a group.
- Users should deposit from a wallet they control: a refund goes back to the sending address.

## Serverless variant (Cloudflare Workers)

The same bot also runs on Cloudflare Workers, without a server or a disk (webhook, one Durable Object, encrypted records, alarm-based resume): see [`cloudflare-worker/`](cloudflare-worker).
