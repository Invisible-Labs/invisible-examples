# Web app: private SOL transfer with a wallet

**Live demo:** _link added once deployed._

> **Real funds.** The page runs on Solana **Mainnet**: deposits are real SOL (1.5 SOL minimum).

A React page: connect a Solana wallet, enter amount, destination and payout window, click
**Send privately**, then **Pay with wallet** to send the exact deposit in one click. The page
follows the transfer to its outcome and resumes it after a reload. While a transfer is refundable
the page shows **Cancel and refund**; a **Recovery Code** form refunds a deposit even after the page
lost its data.

```sh
npm install
cp .env.example .env
npm start               # http://localhost:5173 (.env is optional)
```

| Setting               | Default                 | Meaning                                         |
| --------------------- | ----------------------- | ----------------------------------------------- |
| `VITE_SOLANA_RPC_URL` | public Mainnet endpoint | Only used to build the deposit transaction; use your own provider in production |

## Deploy in 5 minutes

The page is a static site: no server, no secret, **no required variable**.

1. `npm install && npm run build` writes the site to `dist/` (try it with `npx vite preview`).
2. Upload `dist/` to any static host, or connect the repository to one:
   - **Cloudflare Pages**: root directory `web-app`, build command `npm run build`, build output
     directory `dist`. The current build image already runs Node 22; set `NODE_VERSION=22` to pin it.
   - Any other static host: same build command and output folder.
3. Optional build-time variable (set it on the host before building):

| Variable              | Required | How to get it                                                |
| --------------------- | -------- | ------------------------------------------------------------ |
| `VITE_SOLANA_RPC_URL` | no       | Your RPC provider URL; the public Mainnet endpoint otherwise |

`VITE_*` values end up in the public JavaScript: an RPC URL that embeds an API key becomes public
too, so restrict that key on the provider side (allowed origins). Serve the page over HTTPS: the
browser user ID below needs a secure context.

## How it works

- [`src/App.tsx`](src/App.tsx): `connect` once, `createTransfer` on submit, `waitForTransfer` for
  each open transfer, `listTransfers` at load to show and resume stored transfers.
- [`src/userId.ts`](src/userId.ts): the `userId` passed to every `createTransfer`, with
  `appNamespace` on `connect`. The coordinator never pays a transfer with SOL from a deposit that
  carries the same ID, so a user's own deposit never pays their own payout. The page has no login,
  so the ID is a random value created once per browser profile (under a Web Lock, so two tabs never
  create two), stored in `localStorage` and never changed. It is not tied to the wallet: one person
  often connects several wallets. Keep its key when your app clears its other data. Another browser
  or device gets another ID. Without Web Locks or a secure context the page refuses to create a
  transfer. No secret is used in the browser.
- [`src/refund.ts`](src/refund.ts): the **Cancel and refund** button, shown only while the last
  update says `refundable` (`refundTransfer(client, transferId)`), and
  [`src/RecoveryCodeForm.tsx`](src/RecoveryCodeForm.tsx), a form that refunds with the Recovery Code
  alone (`refundTransfer(client, { recoveryCode })`), with no stored data. Refund errors are shown as
  plain sentences. The refund goes back to the wallet the deposit came from.
- [`src/wallet.ts`](src/wallet.ts): Wallet Standard (`@wallet-standard/app`). Any installed wallet
  with `standard:connect` and `solana:signAndSendTransaction` is listed. The deposit is a plain
  System Program transfer of exactly `amountLamports`, built with `@solana/kit`.
- [`src/DepositRequest.tsx`](src/DepositRequest.tsx) shows a QR code for mobile wallets: a
  [Solana Pay](https://github.com/solana-foundation/pay) transfer request
  `solana:<depositAddress>?amount=<exact SOL>&label=Private%20transfer`, generated with `uqr`. The
  amount comes from `amountLamports` without floating point ([`src/solanaPay.ts`](src/solanaPay.ts)).
  No `reference` or `memo`: both would put a public marker on the deposit transaction.
- The QR code and the pay button disappear when `depositWindowRemainingMs` reaches 0 (the SDK keeps a
  5 minute margin before the deadline); the page then asks to create a new transfer.
- [`src/RecoveryCode.tsx`](src/RecoveryCode.tsx) shows the Recovery Code once, right after
  creation, with **Copy** and **Download**. With it the user can refund the deposit to the sending
  wallet from the Recovery Code form of this page, until the payout is locked. The page never logs it.
- The SDK keeps nothing by default. The page turns persistence on (`clientPersistence: true`) so a
  reload resumes open transfers: the SDK then stores each transfer (id, status secret, Recovery
  Code, deposit data) in `localStorage`. See [Sync and reconnect](https://docs.invisible.exchange/docs/sdk/sync/). `localStorage` is
  readable by any script on the page: keep the page free of third-party scripts, or use a server
  for real funds.
