# invisible-examples

Small, complete apps that send private SOL transfers with
[`@invisible-labs/sdk`](https://www.npmjs.com/package/@invisible-labs/sdk) and its managed
`/transfer` client (`connect`, `createTransfer`, `waitForTransfer`).

> **Real funds.** The examples default to Solana **Mainnet**: every transfer moves real SOL
> (1.5 SOL minimum). Set the network to `devnet` to try them without real funds.

| Example                         | What it shows                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [`telegram-bot/`](telegram-bot) | Node bot: `/send`, `/status`, `/refund`, Recovery Code message, encrypted storage, resume after restart, deploy |
| [`web-app/`](web-app)           | React page: Wallet Standard wallet, one-click deposit, Solana Pay QR code, Recovery Code, resume after reload   |
| [`backend/`](backend)           | Node HTTP service: API keys, per-key ownership, encrypted storage, resume after restart, optional webhook       |

## Requirements

- Node.js 22.21 or later (TypeScript runs directly, `--env-file-if-exists` is stable).
- An `@invisible-labs/sdk` release that includes `@invisible-labs/sdk/transfer` (see its
  changelog). Each SDK release serves one network: `npm install @invisible-labs/sdk@latest` for
  Mainnet, `@invisible-labs/sdk@devnet` for Devnet.

## Deploy

Each example README has a **Deploy in 5 minutes** section:

- `telegram-bot/` and `backend/`: a Dockerfile (Node 22 Alpine, non-root user, volume for the
  encrypted records) and a `docker-compose.yml`. Two or three variables, each generated with
  `openssl rand -base64 32` or given by BotFather.
- `web-app/`: a static site (`npm run build` -> `dist/`), no required variable.
- Serverless, on Cloudflare: the Telegram bot also runs on Workers, see [`telegram-bot/cloudflare-worker/`](telegram-bot/cloudflare-worker) (no server, no disk); the web app deploys to Cloudflare Pages as a static site (see its README).

## Conventions

- Each folder is standalone: `cd <example> && npm install`, then configure and `npm start`.
- `network` is always explicit (`mainnet` by default, `devnet` as an option).
- No secret in the repository: `.env`, `data/`, `node_modules/` and `dist/` are ignored.
- Amounts: 1.5 to 100 SOL. The user sends the exact amount before the deposit deadline; any other
  amount, or a late deposit, is not credited.
- The Recovery Code of each transfer is shown to the user once and never logged.
- Persistence is off by default in the SDK; each example turns it on (`clientPersistence: true`) to
  resume open transfers after a restart or reload.
