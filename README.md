# invisible-examples

Small, complete apps that send private SOL transfers with
[`@invisible-labs/sdk`](https://www.npmjs.com/package/@invisible-labs/sdk) and its managed
`/transfer` client (`connect`, `createTransfer`, `waitForTransfer`).

> **Real funds.** The examples run on Solana **Mainnet**: every transfer moves real SOL
> (one transfer of 1.5 to 100 SOL).

**Try it live:** two examples run as public demos:
the web app at [invisible-examples-web-app.pages.dev](https://invisible-examples-web-app.pages.dev/),
and the Telegram bot [@InvisibleDemoBot](https://t.me/InvisibleDemoBot) (open it in Telegram and send
`/start`). Both move real SOL on Mainnet: one transfer of 1.5 to 100 SOL, and the payout is the deposit minus the liquidity
provider fee and the Solana network fees.

| Example                         | What it shows                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [`telegram-bot/`](telegram-bot) | Node bot: `/send`, `/status`, `/refund`, `/recover`, Recovery Code message, encrypted storage, resume after restart, deploy |
| [`web-app/`](web-app)           | React page: Wallet Standard wallet, one-click deposit, Solana Pay QR code, refund button, Recovery Code form, resume after reload |
| [`backend/`](backend)           | Node HTTP service: API keys, per-key ownership, required `userId`, refund routes, encrypted storage, resume after restart, optional webhook |
| [`deposit-withdraw/`](deposit-withdraw) | App with Privy sign-in and one embedded Solana wallet per user: a Private toggle on the deposit and the withdraw screen, payment signed by the user in the wallet, fake mode to try it without funds or a Privy app |

## Requirements

- Node.js 22.21 or later (TypeScript runs directly, `--env-file-if-exists` is stable).
- `@invisible-labs/sdk` 0.4.0, pinned exactly in each `package.json` (open-amount deposits: the
  request carries no amount). To move to a newer release, run
  `npm install --save-exact @invisible-labs/sdk@<version>` in the folder and rerun its checks.

## Deploy

Each example README has a **Deploy in 5 minutes** section:

- `telegram-bot/` and `backend/`: a Dockerfile (Node 22 Alpine, non-root user, volume for the
  encrypted records) and a `docker-compose.yml`. Three variables, each generated with
  `openssl rand -base64 32` or given by BotFather.
- `web-app/`: a static site (`npm run build` -> `dist/`), no required variable.
- Serverless, on Cloudflare: the Telegram bot also runs on Workers, see [`telegram-bot/cloudflare-worker/`](telegram-bot/cloudflare-worker) (no server, no disk); the web app deploys to Cloudflare Pages as a static site (see its README).

## Conventions

- Each folder is standalone: `cd <example> && npm install`, then configure and `npm start`.
- Mainnet only: every example passes `network: "mainnet"`; there is no network setting.
- Every transfer carries a `userId`, so a user's own deposits never pay that same user: a random ID
  stored once per browser in the web app, the Telegram user id in the bots, your own user id in the
  backend. Servers key its hash with `USER_ID_SECRET` (32 bytes or more, never rotated, never logged).
- Refunds stay inside each example: a refund action while the transfer is refundable, and a way to
  refund with the Recovery Code alone when the app has no data left.
- No secret in the repository: `.env`, `data/`, `node_modules/` and `dist/` are ignored.
- Amounts: a request carries no amount. The user sends one transfer between 1.5 and 100 SOL
  (inclusive) before the deposit deadline; the first valid transfer sets the amount. Another
  amount, a second transfer or a late deposit is not credited. Each example credits and shows the
  amount actually received (`receivedLamports`).
- The Recovery Code of each transfer is shown to the user once and never logged.
- Persistence is off by default in the SDK; each example turns it on (`clientPersistence: true`) to
  resume open transfers after a restart or reload.
