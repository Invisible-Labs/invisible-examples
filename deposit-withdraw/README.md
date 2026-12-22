# Deposit and withdraw with a Private toggle, with Privy embedded wallets

An app where users sign in with [Privy](https://www.privy.io) (email or social) and each gets an
embedded Solana wallet. The page shows the balance with a **Deposit** and a **Withdraw** button. Each
opens one compact modal, laid out like the deposit modal of an exchange (token and network, QR code,
address with a copy button, one big button), and each tab gets one switch: **Private**.
The Deposit tab opens on the wallet address; turning Private on (off by default) fetches a one-time
private address and shows it in its place, turning it off shows the wallet address again.
The deposit (and a withdrawal) is then followed in place, in the same modal: payment received, one
progress bar, delivered with its Solscan link, then **Done** or **New deposit**. "Your transfers"
opens the same compact status.

- **Off**: the usual flow. Deposit: the user sends SOL to their wallet address. Withdraw: one direct
  transfer to the address they give. Both are public.
- **On**: the SOL goes through [Invisible](https://docs.invisible.exchange). There is no direct link
  on Solana between the user's outside wallet and their wallet in the app.

> Uses `@invisible-labs/sdk` 0.4.0, pinned in `package.json`: open-amount deposits, the request carries no amount.

It is the "private toggle" pattern for apps with embedded wallets. A small Node server runs the
Invisible SDK and decides everything about money; the React page asks, shows, and hands the user's
wallet the one transaction the server built.

> **Real funds.** `npm start` runs on Solana **Mainnet**. A private transfer is one payment between
> 1.5 and 100 SOL.
> `npm run start:fake` shows every screen with no network, no SOL and no Privy app.

## Run it

Node.js `^22.23.4`, `^24.22.1` or `^26.12.1` (the range of the SDK).

```bash
cd deposit-withdraw
npm ci

# Look around first: fake network, fake SOL, automatic fake sign-in, transfers finish by themselves.
npm run start:fake

# The real thing, on Mainnet, with your Privy app (next section).
cp .env.example .env    # then set PRIVY_APP_ID and PRIVY_APP_SECRET
npm start
```

Open http://localhost:5180. With `npm start`, press **Sign in**. With `npm run start:fake`, the page signs in by
itself with a new fake wallet (kept across reloads; **Sign out** gives a new one), and plays a demo
with no click: a few seconds after a deposit address is shown (the wallet's, or a private one), an
imaginary outside wallet pays it 2.5 SOL and the modal goes on to "Delivered" by itself (~5 s for the
wallet address, ~20 s for a private deposit, ~10 s of it waiting for a match). A withdrawal plays to
the end after **Confirm**: the fake wallet signs at once, with no confirmation screen.
`FAKE_CONTROL=1` turns the demo off, for scripted tests.

`npm start` runs the API server (port 8787, this machine only) and the page (port 5180, Vite, which
forwards `/api` to the server). `npm run server` and `npm run web` start them separately. Without
`PRIVY_APP_ID` and `PRIVY_APP_SECRET` the real server stops at startup and says what to set.

| Command | What it does |
| --- | --- |
| `npm start` | Server and page, Mainnet, your Privy app |
| `npm run start:fake` | Server and page against the scripted fakes of `test/`: no account anywhere |
| `npm test` | The server against those fakes, and `server/privy.ts` with the real Privy library against a local stand-in: 38 tests, no network |
| `npm run typecheck` | Strict TypeScript for the page and the server |
| `npm run build` | Typecheck, then the static page in `dist/` |

## Set up Privy

1. Create an app on the [Privy dashboard](https://dashboard.privy.io) ([guide](https://docs.privy.io/basics/get-started/dashboard/create-new-app)).
2. **Configuration > App settings > Basics**: copy the **App ID** and an **App Secret** into `.env`
   as `PRIVY_APP_ID` and `PRIVY_APP_SECRET`. The App ID is public. The App Secret stays on the server.
3. **Configuration > App settings > Domains**: add `http://localhost:5180` (the port is required),
   and later the origin you deploy the page on ([allowed domains](https://docs.privy.io/recipes/dashboard/allowed-domains)).
4. Login methods: enable email and the social logins you want, and turn wallet login off (this
   example passes no outside-wallet connector)
   ([guide](https://docs.privy.io/basics/get-started/dashboard/configure-login-methods)). The page
   shows whatever the dashboard enables.

Two things need no dashboard step, the page sets them in its Privy configuration
(`src/session/PrivySession.tsx`):

- one embedded Solana wallet per user, created at the first sign-in
  (`embeddedWallets.solana.createOnLogin`, `walletChainType: "solana-only"`);
- Privy's confirmation screen before every signature (`embeddedWallets.showWalletUIs: true`,
  [wallet UIs](https://docs.privy.io/recipes/react/manage-wallet-UIs)): the user sees and approves
  each payment.

Privy's embedded wallet only runs on `localhost` or on an HTTPS page.

Optional: copy the app's verification key (Configuration > App settings) into
`PRIVY_VERIFICATION_KEY`. The server then verifies tokens with no call to Privy. Without it the
server fetches Privy's keys, and refuses every token while it cannot.

If a signature fails with `Buffer is not defined` in the browser console, add a Buffer polyfill to
Vite ([Privy troubleshooting](https://docs.privy.io/basics/troubleshooting/react-frameworks)).

## How Privy is used

| What | Where | Privy docs |
| --- | --- | --- |
| Sign-in screen, session, access token | `src/session/PrivySession.tsx` (`PrivyProvider`, `usePrivy`) | [React setup](https://docs.privy.io/basics/react/setup), [access tokens](https://docs.privy.io/authentication/user-authentication/access-tokens) |
| One embedded Solana wallet per user | same file (`createOnLogin`, `useCreateWallet`) | [Solana with Privy](https://docs.privy.io/recipes/solana/getting-started-with-privy-and-solana), [create a wallet](https://docs.privy.io/wallets/wallets/create/create-a-wallet) |
| The wallet signs one transaction | same file (`useSignTransaction`) | [sign a transaction](https://docs.privy.io/wallets/using-wallets/solana/sign-a-transaction), [Solana networks](https://docs.privy.io/basics/react/advanced/configuring-solana-networks) |
| Token verified on every request | `server/privy.ts` (`@privy-io/node`, `verifyAccessToken`) | [Node setup](https://docs.privy.io/basics/nodeJS/setup), [access tokens](https://docs.privy.io/authentication/user-authentication/access-tokens) |
| The user's wallet address, read server to server | `server/privy.ts` (`users()._get`) | [querying users](https://docs.privy.io/user-management/users/managing-users/querying-users), [user object](https://docs.privy.io/api-reference/users/get) |

The server never trusts the browser about who the user is or which wallet is theirs:

- every API call carries the Privy access token (`Authorization: Bearer`); the server checks its
  signature, issuer, expiry and app on each request;
- the Invisible `userId` is the **Privy user id** (`did:privy:...`), never the wallet address, with
  the same `appNamespace` and `USER_ID_SECRET` on every call;
- the wallet address comes from Privy's API with the App Secret, and only a wallet Privy created
  for that user counts (not an outside wallet the user linked).

### Why the wallet signs in the browser

A private withdraw needs the user's wallet to pay the Invisible deposit address. Privy offers two
ways, and this example takes the first:

- **The user signs in the browser** (`useSignTransaction`). The server builds the transaction, the
  wallet shows Privy's confirmation screen, the user approves. The server holds no signing power:
  with its App Secret alone it cannot move a user's SOL. Setup is an App ID and an App Secret.
- **The server signs** ([signers](https://docs.privy.io/wallets/using-wallets/signers/quickstart)).
  It needs an authorization key on the server, a key quorum in the dashboard, and each user's
  consent. That key can then sign for every wallet it was added to. It fits payments made while the
  user is away; a withdrawal is made by a user who is there.

The page never sends a transaction: the wallet only signs, and the server sends.

## What happens

### Private deposit

1. The user turns Private on, on the deposit screen. There is no amount to type: the server calls
   `createTransfer` with `destination` = the user's Privy wallet and `userId` = the Privy user id,
   and no amount.
2. The page shows the one-time deposit address, a QR code of that address only (no amount in it),
   "Send between 1.5 and 100 SOL" (from `minDepositLamports` and `maxDepositLamports`), the
   send-before time with a countdown, the rule, then the Recovery Code. The wallet address is no
   longer on screen: a user who pays it directly gets a normal, public deposit.
3. The user sends one transfer, any amount in the range, from a wallet they own (not an exchange).
   Until it is credited, lists show "Waiting for a deposit" instead of an amount. Once credited, the
   operation shows the amount received (`receivedLamports`). When the transfer is `paid`, it shows
   what was received and what was paid out after fees (`paidLamports`), and the balance is read
   again from the chain.

### Private withdraw

1. The user chooses how much to withdraw from their wallet (1.5 to 100 SOL) and an outside address,
   and confirms. The server calls `createTransfer` with `destination` = that address and the same
   `userId`, and no amount: the amount is the payment the wallet makes, not a field of the request.
2. The server builds the payment: one direct System Program transfer of the chosen amount, from the
   user's wallet to the deposit address. It stores it, then hands it to the page. The transfer
   credits what arrives.
3. The wallet asks the user, signs, and the page posts the signed transaction back. The server
   accepts it only if it is the transaction it built, byte for byte, signed by that user's wallet.
   It stores it, then sends it.
4. A refund comes back to the user's wallet, so the user gets the Recovery Code here too.

### One payment, never two

A second payment to a deposit address is not credited. The server keeps three rules
(`server/operations.ts`, `server/walletPayment.ts`):

- it accepts a signature only for the transaction it built and stored, byte for byte: another
  amount, destination, blockhash or signer is refused and nothing is sent;
- a signed transaction is written to disk **before** it leaves the server, and only the server
  sends it, so after a crash the same bytes are sent again, never a new payment;
- no new transaction is built while an earlier one may still land. Until then the wallet is handed
  the same bytes again ("Sign payment"): signing them twice gives the same signature, which lands
  once. Only the chain decides: confirmed, failed, or expired for good. "Pay now" appears only when
  no payment can still land.

If Privy's screen offers to retry after an error, it may sign a fresh transaction of its own: the
server refuses it, nothing is sent, and "Sign payment" hands the wallet the stored one again.

Before a signed payment leaves, the server looks again: the transfer still waits for it, its time
is not over, and the deposit address holds nothing yet.

Each user also runs one wallet action at a time, and each click carries a request id: a double
click or a repeated request returns the same operation.

## What is still a demo, and what to replace

| In this example | Where | Replace it with |
| --- | --- | --- |
| **One JSON file** for accounts and operations. | `server/store.ts` | Your database |
| **A shared public RPC endpoint**, for the server and for Privy's confirmation screen. | `SOLANA_RPC_URL`, `WALLET_RPC_URL` | Your RPC provider |
| **Secrets generated on disk** by `DEMO_MODE=true`. | `server/config.ts` | Your secret store |
| **No priority fee.** A payment can fail to land when the network is busy; it is then offered again. | `server/walletPayment.ts` | Your fee policy |
| **The wallet address is read once**, at the user's first request. | `server/accounts.ts` | Your own rule if users can change wallets |

`npm run start:fake` replaces Privy with `test/fakePrivy.ts` (the page signs in by itself with a
generated name; a fake wallet signs at once in the demo, after an "Approve" box under
`FAKE_CONTROL=1`) and always listens on this machine only.

Embedded wallets that pay through a program (smart wallets, multisigs) cannot use the withdraw
toggle: Invisible only detects a direct transfer from the paying wallet. The deposit toggle still
works for them. Privy's embedded Solana wallet is key-based: it works for both.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PRIVY_APP_ID` | required | Your Privy app. Public: the server gives it to the page |
| `PRIVY_APP_SECRET` | required | Server only. Reads each user's wallet address from Privy |
| `PRIVY_VERIFICATION_KEY` | none | The app's verification key, on one line with `\n`. Verifies tokens with no call to Privy |
| `DEMO_MODE` | off | `true` generates the two secrets below into `DATA_DIR`. First local run only |
| `STORAGE_KEY` | required | 32 bytes, base64. Encrypts the SDK transfer records and their Recovery Codes |
| `USER_ID_SECRET` | required | 32 bytes or more. Keys the hash of user ids. Never rotate it |
| `SOLANA_RPC_URL` | `https://solana-rpc.publicnode.com` | RPC used by the server. Never sent to the browser. If it refuses the server, the log says so, balances are hidden and withdrawals are refused with a sentence |
| `WALLET_RPC_URL` | `https://solana-rpc.publicnode.com` | RPC given to the browser for Privy's confirmation screen. Public: no private key in it |
| `PORT` | `8787` | API port |
| `HOST` | `127.0.0.1` | Where the API listens. Keep it behind a TLS reverse proxy that serves the page and `/api` on one origin. Refused with `DEMO_MODE=true` unless it is this machine |
| `WEB_ORIGIN` | `http://localhost:5180,http://127.0.0.1:5180` | Pages allowed to call the API. Add the same origins in the Privy dashboard |
| `DATA_DIR` | `./data` | App data and encrypted transfer records |
| `INVISIBLE_COORDINATOR_URL` | SDK default | Another coordinator (`wss://`) |

The server stops at startup when a Privy setting or a secret is missing, when a secret is too short,
or when the two secrets are the same. They are separate on purpose: changing `USER_ID_SECRET` would
silently turn off the protection that keeps a user's own deposit from paying that same user.

## Files

```text
start.ts              `npm start` and `npm run start:fake`: the server and the page together
server/
  main.ts             starts the real server
  app.ts              wires the parts (also used by the fake)
  config.ts           settings and secrets, checked at startup
  privy.ts            the only server file that imports Privy: verify a token, read a wallet address
  accounts.ts         the account behind an access token
  walletPayment.ts    builds the one transfer the wallet signs, checks what comes back
  privateTransfers.ts the only file that imports the Invisible SDK
  operations.ts       deposit, withdraw, payment, refund, resume after restart
  solanaRpc.ts        the five RPC calls the server needs
  http.ts             routes, access token, same-origin check
  errors.ts           every refusal as a plain sentence
  store.ts            the JSON file database
shared/api.ts         what the API answers
src/                  the page (React, one CSS file, no Invisible SDK, no secret)
  ui.tsx              shared pieces: the modal (a native <dialog>), the Private switch, the QR code
  session/            sign-in and wallet: PrivySession.tsx (Privy), FakeSession.tsx (fake mode)
test/                 scripted fakes of the SDK, of a Solana RPC and of Privy, and the tests
                      (privy.test.ts runs the real Privy library against a local stand-in)
```

## What users are told

- The Private toggle is one line: the eye, "Private" and a switch. Its one-sentence explanation
  is a tooltip.
- Under the address: one transfer between 1.5 and 100 SOL, before the time shown, from their own
  wallet. The first transfer in this range sets the amount; another amount, a second transfer or a
  late one is not credited (this example keeps the screen short and does not spell this out).
- What is credited is the amount received, shown once it arrives. Each payout, refund and wallet
  payment links to its transaction on Solscan.
- The Recovery Code is available once, as soon as the transfer exists, folded under "Recovery code". "Recover with a code" refunds a
  deposit to the wallet that paid it, until the payout is locked.
- Errors are sentences. No code, no lamports, no raw error reaches the page or a log line with a
  Recovery Code.

## Limits of this example

- The privacy is on chain, not against this app or Privy: the server sees both sides of every
  transfer, and Privy knows which user owns which wallet.
- The user's wallet in the app is the same destination on every deposit: that one address, and what
  it does next, stay public.
- Withdrawing to the same outside wallet that deposited makes the link easy to guess.
- A private deposit is paid by hand, so the server cannot mark the payment itself. It hides the
  request once it sees SOL on the deposit address; if the RPC does not answer, the request stays
  visible. Pay once.
- A payment waits for the user's signature for about a minute (the life of its blockhash). After
  that it is declared unsent only once it can no longer land, a few minutes later, and can then be
  started again.
- "Never sent" is concluded from the RPC: use a provider that keeps transaction history.
- The fakes prove the app's logic, not Privy or Mainnet: sign in with your own Privy app and run
  one real transfer yourself before you rely on it.
- In real mode the page loads Privy's SDK, which calls Privy and WalletConnect from the browser.
- `@solana/kit` is pinned to 5.x because `@privy-io/node` asks for it; `@solana-program/memo` and
  `@solana-program/token` are there because Privy's React SDK asks for them.
- `npm audit` reports advisories in packages pulled in by `@privy-io/react-auth` (wallet
  connectors this example does not use). Check them against your own policy.
