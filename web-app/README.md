# Web app: private SOL transfer with a wallet

**Live demo:** [invisible-examples-web-app.pages.dev](https://invisible-examples-web-app.pages.dev/) (Solana Mainnet, real SOL).

> **Real funds.** The page runs on Solana **Mainnet**: deposits are real SOL (1.5 to 100 SOL).

Uses `@invisible-labs/sdk` 0.4.0, pinned in `package.json`: open-amount deposits, the request carries no amount.

A React page built as one dark card: **Connect wallet** (one button, one small dialog listing every
detected Solana wallet), enter recipient and payout window, click **Send privately**, then pick an
amount between 1.5 and 100 SOL and **Pay with wallet** to send the deposit in one click. The page
follows the transfer to its outcome and resumes it after a reload. While a transfer is refundable
the page shows **Cancel and refund**; **Recover with a code** refunds a deposit even after the page
lost its data.

```sh
npm install
cp .env.example .env
npm start               # http://localhost:5173 (.env is optional)
```

| Setting               | Default                 | Meaning                                         |
| --------------------- | ----------------------- | ----------------------------------------------- |
| `VITE_SOLANA_RPC_URL` | `https://solana-rpc.publicnode.com` | Only used to build the deposit transaction; use your own provider in production |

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
| `VITE_SOLANA_RPC_URL` | no       | Your RPC provider URL; a shared public endpoint otherwise    |

The default endpoint is shared and rate limited. `api.mainnet-beta.solana.com` does not work here:
it answers browsers with 403. If **Pay with wallet** says it could not reach the Solana network,
the endpoint refused the request: set `VITE_SOLANA_RPC_URL` to a provider that allows your origin.

`VITE_*` values end up in the public JavaScript: an RPC URL that embeds an API key becomes public
too, so restrict that key on the provider side (allowed origins). Serve the page over HTTPS: the
browser user ID below needs a secure context.

## How it works

- [`src/client.ts`](src/client.ts): `connect` once, outside render. [`src/App.tsx`](src/App.tsx):
  `createTransfer` on submit, `waitForTransfer` for each open transfer, `listTransfers` at load to
  show and resume stored transfers. One card, four views: the form
  ([`src/SendForm.tsx`](src/SendForm.tsx)), one transfer
  ([`src/TransferView.tsx`](src/TransferView.tsx)), **Your transfers**
  ([`src/TransferList.tsx`](src/TransferList.tsx)) and **Recover with a code**.
- The request carries no amount. The user sends **one** transfer between `minDepositLamports` and
  `maxDepositLamports` (1.5 to 100 SOL, inclusive) before the deadline: the first transfer in this
  range sets the amount. Another amount, a second transfer or a late one is not credited. Until a
  deposit is credited the page shows the range; then it shows the amount received
  (`receivedLamports` of the last update, or of the `paid` result) and, once paid, the amount paid
  out to the recipient.
- [`src/copy.ts`](src/copy.ts): every sentence shown for a phase, an outcome or a creation error. A
  phase, an outcome or an error is never rendered raw.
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
- [`src/wallet.ts`](src/wallet.ts): Wallet Standard (`@wallet-standard/app`), no wallet-specific
  code and no wallet adapter. Any installed wallet with `standard:connect` and
  `solana:signAndSendTransaction` is listed, including one installed while the page is open.
  [`src/useWallet.ts`](src/useWallet.ts) keeps the connected account, follows account changes
  (`standard:events`), remembers the **name** of the last wallet in `localStorage` and reconnects it
  after a reload with `connect({ silent: true })`, which must not open a prompt.
  [`src/WalletDialog.tsx`](src/WalletDialog.tsx) is the button and its native `<dialog>`: wallet
  list, or the account with **Change wallet** and **Disconnect**, or install links when no wallet
  is detected. The deposit is a plain System Program transfer, built with `@solana/kit`, of the
  amount the user types under the QR code, checked against the range of the request. This amount
  only builds the wallet payment: it is never sent to `createTransfer`.
- **Send privately** needs a connected wallet: a transfer is created only when the payer is ready,
  because each open transfer holds a shared slot. The QR code remains for paying from a phone.
- Paying: the button ignores a double click and rechecks the deposit window. If the wallet fails
  without a clear refusal, the page hides the button and the QR code instead of inviting a second
  payment (a second payment is not credited). This guard lives in memory only: for production, also
  keep a payment mark across reloads and check the signature on chain.
- [`src/DepositRequest.tsx`](src/DepositRequest.tsx) shows the range, the deadline, the address and
  a QR code for mobile wallets: a [Solana Pay](https://github.com/solana-foundation/pay) transfer
  request `solana:<depositAddress>?label=Private%20transfer`, generated with `uqr`
  ([`src/solanaPay.ts`](src/solanaPay.ts)). No `amount`: the user enters it in the wallet. No
  `reference` or `memo`: both would put a public marker on the deposit transaction.
- The QR code and the pay button disappear when `depositWindowRemainingMs` reaches 0 (the SDK keeps a
  5 minute margin before the deadline); the page then asks to create a new transfer.
- [`src/RecoveryCode.tsx`](src/RecoveryCode.tsx) shows the Recovery Code right after
  creation (never again after a reload), with **Copy** and **Download**. With it the user can refund the deposit to the sending
  wallet from **Recover with a code** on this page, until the payout is locked. The page never logs it.
- [`src/style.css`](src/style.css): one plain CSS file, colours and spacing as custom properties at
  the top. Geist is bundled with the page (`@fontsource-variable/geist`): no font CDN, no
  third-party request.
- The SDK keeps nothing by default. The page turns persistence on (`clientPersistence: true`) so a
  reload resumes open transfers: the SDK then stores each transfer (id, status secret, Recovery
  Code, deposit data) in `localStorage`. See [Sync and reconnect](https://docs.invisible.exchange/docs/sdk/sync/). `localStorage` is
  readable by any script on the page: keep the page free of third-party scripts, or use a server
  for real funds.
