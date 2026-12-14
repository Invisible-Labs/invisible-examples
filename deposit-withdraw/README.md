# Deposit and withdraw with a Private toggle

An app with accounts, where each user has a wallet inside the app. Its Deposit screen and its
Withdraw screen each get one switch: **Private**.

- **Off**: the usual flow. Deposit: the user sends SOL to their wallet address. Withdraw: one direct
  transfer to the address they give. Both are public.
- **On**: the SOL goes through [Invisible](https://docs.invisible.exchange). There is no direct link
  on Solana between the user's outside wallet and their wallet in the app.

It is the "private toggle" pattern for apps with embedded wallets (Privy, Turnkey and others). A
small Node server does everything that touches money or the SDK; the React page only asks and shows.

> **Real funds.** `npm start` runs on Solana **Mainnet**. A private transfer is 1.5 to 100 SOL.
> `npm run start:fake` shows every screen with no network and no SOL.

## Run it

Node.js `^22.23.4`, `^24.22.1` or `^26.12.1` (the range of the SDK).

```bash
cd deposit-withdraw
npm ci

# Look around first: fake network, fake SOL, transfers finish by themselves.
npm run start:fake

# The real thing, on Mainnet.
cp .env.example .env    # DEMO_MODE=true: secrets are generated in ./data for a first local run
npm start
```

Open http://localhost:5180 and sign in with any name.

`npm start` runs the API server (port 8787, this machine only) and the page (port 5180, Vite, which
forwards `/api` to the server). `npm run server` and `npm run web` start them separately.

| Command | What it does |
| --- | --- |
| `npm start` | Server and page, Mainnet |
| `npm run start:fake` | Server and page against the scripted fake of `test/` |
| `npm test` | The server against that fake: 22 tests, no network |
| `npm run typecheck` | Strict TypeScript for the page and the server |
| `npm run build` | Typecheck, then the static page in `dist/` |

## What happens

### Private deposit

1. The user types an amount. The server calls `createTransfer` with `destination` = the user's
   wallet in the app and `userId` = the account id.
2. The page shows "Send exactly X SOL", the send-before time with a countdown, the one-time deposit
   address, a QR code, then the Recovery Code. The wallet address is no longer on screen: a user who
   pays it directly gets a normal, public deposit.
3. The user pays from a wallet they own (not an exchange). When the transfer is `paid`, the page
   shows what arrived (`paidLamports`) and the balance is read again from the chain.

### Private withdraw

1. The user gives an amount and an outside address, and confirms. The server calls `createTransfer`
   with `destination` = that address and the same `userId`.
2. The user's wallet in the app pays the deposit address: one direct System Program transfer of the
   exact amount, signed on the server, sent once.
3. A refund comes back to the wallet in the app, so the user gets the Recovery Code here too.

### One payment, never two

A second payment to a deposit address is not credited. The server keeps two rules
(`server/operations.ts`):

- a signed transaction is written to disk **before** it leaves the server, so after a crash the same
  bytes are sent again, never a new payment;
- no new payment is signed while an earlier one may still land. Only the chain decides: confirmed,
  failed, or expired for good. "Pay now" appears only when no payment can still land: none was
  signed, the last one failed on chain, or its blockhash expired for good.

Each account also runs one wallet action at a time, and each click carries a request id: a double
click or a repeated request returns the same operation.

## What is simulated, and what to replace

| In this example | Where | Replace it with |
| --- | --- | --- |
| **Sign-in by name, no password.** Anyone who types a name opens that account. | `server/accounts.ts` | Your authentication. Keep one private, stable id per person: it is the `userId` |
| **Wallet keys generated and stored by the server**, encrypted with `WALLET_KEY`. | `server/embeddedWallet.ts` | Your embedded wallet provider. It must sign one direct transfer from a key-based wallet |
| **One JSON file** for accounts, sessions and operations. | `server/store.ts` | Your database |
| **A shared public RPC endpoint.** | `SOLANA_RPC_URL` | Your RPC provider |
| **No priority fee.** A payment can fail to land when the network is busy; it is then offered again. | `server/embeddedWallet.ts` | Your fee policy |

Because the sign-in has no password, the server refuses to listen anywhere but on this machine.
Do not put real funds on a demo wallet you do not control end to end.

Embedded wallets that pay through a program (smart wallets, multisigs) cannot use the withdraw
toggle: Invisible only detects a direct transfer from the paying wallet. The deposit toggle still
works for them.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEMO_MODE` | off | `true` generates the three secrets into `DATA_DIR`. First local run only |
| `STORAGE_KEY` | required | 32 bytes, base64. Encrypts the SDK transfer records and their Recovery Codes |
| `USER_ID_SECRET` | required | 32 bytes or more. Keys the hash of account ids. Never rotate it |
| `WALLET_KEY` | required | 32 bytes, base64. Encrypts the simulated wallet keys |
| `SOLANA_RPC_URL` | `https://solana-rpc.publicnode.com` | RPC used by the server. If it refuses the server, the log says so, balances are hidden and withdrawals are refused with a sentence |
| `PORT` | `8787` | API port |
| `HOST` | `127.0.0.1` | Loopback only: any other value stops the server |
| `WEB_ORIGIN` | `http://localhost:5180,http://127.0.0.1:5180` | Pages allowed to call the API |
| `DATA_DIR` | `./data` | App data and encrypted transfer records |
| `INVISIBLE_COORDINATOR_URL` | SDK default | Another coordinator (`wss://`) |

The server stops at startup when a secret is missing, too short, or used twice. The three secrets
are separate on purpose: changing `USER_ID_SECRET` would silently turn off the protection that
keeps a user's own deposit from paying that same user.

## Files

```text
server/
  main.ts             starts the real server
  app.ts              wires the parts (also used by the fake)
  config.ts           settings and secrets, checked at startup
  accounts.ts         DEMO sign-in: replace
  embeddedWallet.ts   SIMULATED wallet: replace with your provider
  privateTransfers.ts the only file that imports the Invisible SDK
  operations.ts       deposit, withdraw, payment, refund, resume after restart
  solanaRpc.ts        the five RPC calls the server needs
  http.ts             routes, session cookie, same-origin check
  errors.ts           every refusal as a plain sentence
  store.ts            the JSON file database
shared/api.ts         what the API answers
src/                  the page (React, one CSS file, no SDK, no secret)
test/                 scripted fake of the SDK and of a Solana RPC, and the tests
```

## What users are told

- Exact amount, one payment, before the time shown, from a wallet they own.
- A wrong amount, a late payment or a second payment is not credited.
- The Recovery Code is shown once. "Recover with a code" refunds a deposit to the wallet that paid
  it, until the payout is locked.
- Errors are sentences. No code, no lamports, no raw error reaches the page or a log line with a
  Recovery Code.

## Limits of this example

- The privacy is on chain, not against this app: the server sees both sides of every transfer.
- The user's wallet in the app is the same destination on every deposit: that one address, and what
  it does next, stay public.
- Withdrawing to the same outside wallet that deposited makes the link easy to guess.
- A private deposit is paid by hand, so the server cannot mark the payment itself. It hides the
  request once it sees SOL on the deposit address; if the RPC does not answer, the request stays
  visible. Pay once.
- "Never sent" is concluded from the RPC: use a provider that keeps transaction history.
- The fake proves the app's logic, not Mainnet: run one real transfer yourself before you rely on it.
