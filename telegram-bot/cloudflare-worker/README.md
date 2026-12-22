# Telegram bot on Cloudflare Workers

> **Real funds.** The bot runs on Solana **Mainnet**: deposits are real SOL (one transfer of 1.5 to 100 SOL).

> Uses `@invisible-labs/sdk` 0.4.0, pinned in `package.json`: open-amount deposits, the request carries no amount.

**Live demo:** [@InvisibleDemoBot](https://t.me/InvisibleDemoBot) runs this Worker.

The same bot as [the Node version](..) (`/send <destination> [window]` without an amount, accepted
range, amount received, `/status`, `/refund`, `/recover`, Recovery Code message), built for
Cloudflare Workers: no server, no disk, no long-running process.

- Telegram calls the Worker over a **webhook** (grammY `webhookCallback`, `cloudflare-mod`).
- One **Durable Object** (`TelegramBot`, SQLite storage) keeps
  the SDK client and the transfer records. Its storage is strongly consistent, so the SDK always
  reads its own writes. Workers KV is eventually consistent and is not used.
- Records are **encrypted** with AES-256-GCM (WebCrypto) before they reach storage
  ([`src/doStorage.ts`](src/doStorage.ts)): the key is the `STORAGE_KEY` secret, never stored. A
  wrong key throws instead of reading records as missing.
- **Following transfers without a process:** while a transfer is open, the Durable Object sets an
  **alarm** every 30 s. A coordinator WebSocket keeps the object in memory; if Cloudflare evicts or
  restarts it anyway, the next alarm (or the next Telegram update) restarts watching from the stored
  record. Messages already sent are recorded, so a restart does not repeat them.
- The Recovery Code is sent once, in its own message, and never logged or stored in clear.
  `/recover <Recovery Code>` refunds with the code alone, even if the records were lost, until the
  payout is locked.
- Every transfer carries `userId` = the sender's Telegram user id, hashed locally with
  `USER_ID_SECRET`: a user's own deposits never pay that same user. A message without a real
  sender is refused; the bot never falls back to the chat id.
- **Private chats only**: in a group, every member would see the Recovery Code and could refund.
  A transfer belongs to the chat that created it. At most 2 open transfers per chat, including
  transfers still being created (quick repeated `/send` cannot pass the limit).
- The Worker checks the webhook secret before anything reaches the Durable Object, and the bot
  answers Telegram within its timeout even when a command is slow, so Telegram does not deliver
  the same update twice.

## Deploy to Cloudflare

Requirements: a Cloudflare account, Node.js 22+, a bot token from [@BotFather](https://t.me/BotFather).
Workers Paid plan recommended: the Free plan allows 10 ms of CPU per invocation, and opening an
attested coordinator session may need more (check `npx wrangler tail` for `exceededCpu`).

```sh
npm install
npx wrangler login

# First deploy: the secrets go with it (a file with mode 600, never printed, deleted after).
umask 077
SECRETS=$(mktemp)
{
  echo "TELEGRAM_BOT_TOKEN=<token from BotFather>"
  echo "TELEGRAM_WEBHOOK_SECRET=$(openssl rand -hex 32)"
  echo "STORAGE_KEY=$(openssl rand -base64 32)"
  echo "USER_ID_SECRET=$(openssl rand -base64 32)"
} > "$SECRETS"
npx wrangler deploy --secrets-file "$SECRETS"   # prints https://invisible-demo-telegram-bot.<account>.workers.dev
```

Copy `STORAGE_KEY` and `USER_ID_SECRET` from `$SECRETS` to your password manager, then
`rm "$SECRETS"`: Cloudflare never shows a secret again, and a new `STORAGE_KEY` makes the stored
transfers unreadable. Later, change one secret with `npx wrangler secret put <NAME>`.

### Deploy from GitHub Actions

`.github/workflows/deploy-telegram-worker.yml` redeploys the worker on every push to `main` that
touches this folder, or by hand from the Actions tab. It only uploads the code: the bot secrets
stay in Cloudflare. Add two repository secrets once, in the `production` environment:

- `CLOUDFLARE_API_TOKEN`: an API token of the account that hosts the worker, with the
  "Edit Cloudflare Workers" template.
- `CLOUDFLARE_ACCOUNT_ID`: that account's id.

Then point Telegram at the Worker (same secret as `TELEGRAM_WEBHOOK_SECRET`):

```sh
curl -s "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  --data-urlencode "url=https://invisible-demo-telegram-bot.<account>.workers.dev/telegram" \
  --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>" \
  --data-urlencode 'allowed_updates=["message"]' \
  --data-urlencode "drop_pending_updates=true"
curl -s "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

Telegram sends the secret in the `X-Telegram-Bot-Api-Secret-Token` header; the Worker answers 401
to any request without it. A bot has either a webhook or long polling: stop any `getUpdates` bot
that uses the same token.

## WebAssembly on Workers

`createTransfer` loads the SDK's FROST WebAssembly module. Workers refuse to compile WebAssembly
from bytes at run time (`CompileError: Wasm code generation disallowed by embedder`) and only run a
module compiled at upload time, imported from a `.wasm` file. Two files handle it:

- [`scripts/extract-frost-wasm.mjs`](scripts/extract-frost-wasm.mjs) copies the wasm bytes out of
  the installed SDK into `src/generated/` (ignored by git). `wrangler.jsonc` runs it before every
  `wrangler dev` and `wrangler deploy`, so the wasm always matches the installed SDK.
- [`src/frostWasm.ts`](src/frostWasm.ts) imports that file as a compiled module and redirects the
  one `WebAssembly.instantiate` call with exactly those bytes to it. Other calls are untouched.

The script fails loudly if the SDK layout changes (no inlined wasm found). Node, browsers and
Docker do not need any of this.

## Settings

| Name                      | Kind   | Default   | Meaning                                                  |
| ------------------------- | ------ | --------- | -------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | secret | required  | Token from BotFather                                     |
| `TELEGRAM_WEBHOOK_SECRET` | secret | required  | 1-256 chars `A-Z a-z 0-9 _ -`, same as `secret_token`    |
| `STORAGE_KEY`             | secret | required  | 32 random bytes, base64. Encrypts the records. Never change it |
| `USER_ID_SECRET`          | secret | required  | 32+ random bytes, separate from `STORAGE_KEY`. Keys the hash of Telegram user ids. Never change it |
| `ALLOWED_USER_IDS`        | var    | empty     | Comma-separated Telegram user ids; empty lets everyone in |
| `TELEGRAM_API_ROOT`       | var    | empty     | Another Bot API server; empty uses `api.telegram.org`    |

Vars live in [`wrangler.jsonc`](wrangler.jsonc). For `wrangler dev`, copy
[`.dev.vars.example`](.dev.vars.example) to `.dev.vars`.

## Limits

- Cloudflare may restart a Durable Object at any time (deploys, runtime updates). Watching resumes
  within one alarm interval; a message can be late, not lost. If the object stops between the SDK
  storing an outcome and Telegram accepting the message, the next alarm sends it. An outcome
  message refused 20 times (bot blocked, chat deleted) is given up.
- A transfer still without outcome 24 h after its last deadline (deposit, or payout once known) is
  no longer watched nor counted against the chat limit; `/status` shows it as `unknown`.
- Ended transfers are removed from storage 7 days after creation. `/status` lists the 10 newest.
- If `createTransfer` is interrupted by a restart before the deposit message is sent, the user sees
  nothing and can send `/send` again; the unused transfer expires without funds.
- Free plan: 100,000 Durable Object requests and 100,000 written rows per day. Each alarm is one
  written row (2 per minute while a transfer is open).
- The Worker upload (SDK and FROST wasm included) is about 2.3 MB, 0.53 MB gzip; Workers allow 64 MiB.
