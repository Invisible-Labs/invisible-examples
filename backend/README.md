# Backend: private SOL transfers over HTTP

A small HTTP service for your own app or website: it opens a private transfer, returns the deposit
request and the Recovery Code, follows the transfer to its outcome in the background and can call
your webhook. One file, `node:http` only: [`src/server.ts`](src/server.ts).

> Uses `@invisible-labs/sdk` 0.4.0, pinned in `package.json`: open-amount deposits, the request carries no amount.

**Live demo:** none on purpose (it holds an API key); run it locally in one minute (section 1).

> **Real funds.** The service runs on Solana **Mainnet**: users send real SOL (one transfer of 1.5 to 100 SOL).

## 1. Quick test (local, no variable)

```sh
npm install
cp .env.example .env      # DEMO_MODE=true is already set
npm start
```

In a second terminal, in the same folder, read the demo API key:

```sh
KEY=$(node -p "require('./data/demo-secrets.json').apiKey")
```

`DEMO_MODE=true` generates the storage key, the user id secret and one API key inside `data/`. Use it on your own
machine only: anyone who copies `data/` can read the Recovery Codes.

## 2. API

Every route needs `Authorization: Bearer <API key>`. Errors return `{ "error": "<readable text>" }`.

Open a transfer (`payoutWindow`: `instant` default, `1h`, `24h`, `7d`). `userId` is required: the
stable id of the paying user in your app, exactly as stored, the same on every transfer of that user.
The request carries no amount: an `amountSol` sent by an older client is ignored.

```sh
curl -s localhost:3000/transfers -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"destination":"<Solana address>","payoutWindow":"instant","userId":"user-42"}'
```

```json
{
  "transferId": "...",
  "depositAddress": "...",
  "minDepositSol": "1.5",
  "maxDepositSol": "100",
  "minDepositLamports": 1500000000,
  "maxDepositLamports": 100000000000,
  "depositExpiresAt": "2026-01-01T12:15:00.000Z",
  "payoutWindow": "instant",
  "recoveryCode": "..."
}
```

Show the user the deposit address, the range ("Send between 1.5 and 100 SOL") and the deadline, with
this rule: one transfer, from a wallet you own; the first transfer in this range sets the amount,
and another amount, a second transfer or a late one is not credited. A refund goes back to the
sending wallet. Credit your user with `receivedSol` (below), the amount actually received, never
an amount they typed in your app.

The `recoveryCode` is returned **once**, here, and never logged: hand it to your user, and give
your app a place to enter it. With it they can refund their deposit through `POST /refunds` (below)
even if your app or this service lost the transfer, until the payout is locked.

Status and last event (`state`: `awaiting_deposit`, `processing`, `refunding`, `paid`, `refunded`,
`expired`, `failed`). Each transfer has the range fields above, `receivedSol` / `receivedLamports`
(the credited deposit, `null` until a deposit is credited) and, once `paid`, `paidSol` (sent to the
destination) and `feeSol` (both `null` otherwise):

```sh
curl -s localhost:3000/transfers/<transferId> -H "Authorization: Bearer $KEY"
curl -s localhost:3000/transfers -H "Authorization: Bearer $KEY"     # all of this key's transfers
```

Refund before the payout is locked (the body is optional):

```sh
curl -s -X POST localhost:3000/transfers/<transferId>/refund -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' -d '{"recoveryCode":"<code>"}'
```

Refund with the Recovery Code alone, when the transfer id or the record is gone:

```sh
curl -s -X POST localhost:3000/refunds -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' -d '{"recoveryCode":"<code>"}'
```

Offer both in your app: a refund button while `refundable` is `true`, and a Recovery Code form that
calls `POST /refunds`. Never send your users to another app for a refund.

## 3. How it works

- **Callers and ownership.** One caller by default: your app, with `API_KEY`. For several callers,
  set `API_KEYS=name=key,name2=key2` instead. A transfer belongs to the key that created it
  (`metadata.owner`, kept locally, never sent): `GET` and `refund` on another key's transfer answer
  `404 unknown transfer`. `POST /refunds` is not scoped per key: the Recovery Code alone authorizes
  the refund, whoever opened the transfer. If you serve many end users behind one key, check their
  ownership in your own app.
- **Refund without data.** When the record is gone (lost `DATA_DIR`), a refund with the
  `recoveryCode` still works, by transfer id or through `POST /refunds`: the code alone authorizes it. The outcome then shows on chain at the
  sending wallet only (`tracked: false`). Just after the deposit is credited, a refund can be
  refused for a moment (`409`): retry after a second.
- **`userId`.** Required id of the paying user in your app, hashed locally (with the key name and
  `USER_ID_SECRET`) so a user's own deposits never pay that same user. Use your account id, one per
  person, never one per wallet, session or transfer. A request without it is refused (`400`):
  otherwise the protection would be silently off. `USER_ID_SECRET` is its own secret (32 bytes or
  more), separate from `STORAGE_KEY`; changing it, or the `userId` you send, no longer excludes
  earlier deposits.
- **Persistence.** The SDK keeps nothing on disk by default. The service turns persistence on
  (`clientPersistence: true` with `fileStorage`) so a restart resumes every open transfer: each
  record holds the transfer id, status secret, Recovery Code and deposit data, encrypted with
  `STORAGE_KEY` in `DATA_DIR`. See
  [Sync and reconnect](https://docs.invisible.exchange/docs/sdk/sync/).
- **Background follow-up.** `waitForTransfer` follows each transfer; at startup the service lists
  the open ones and resumes them, so a crash or restart loses nothing.
- **Webhook (optional).** When a transfer ends, the service `POST`s `{ owner, outcome, ... }` (a
  `paid` outcome adds `receivedSol`, `paidSol` and `feeSol`) to
  `WEBHOOK_URL`, with header `x-webhook-signature: sha256=<HMAC-SHA256 of the body>` when
  `WEBHOOK_SECRET` is set. Best effort: 3 attempts, no replay after a restart; `GET` stays the
  source of truth.

## 4. Deploy in 5 minutes

Any host that runs a Docker image with a persistent volume works (a VPS, a container platform).

1. Generate three secrets once and store them in your password manager or secret store:
   ```sh
   openssl rand -base64 32   # STORAGE_KEY
   openssl rand -base64 32   # USER_ID_SECRET
   openssl rand -base64 32   # API_KEY
   ```
2. Set the three variables below on your host (or export them in your shell).
3. Start it with Docker Compose, from this folder:
   ```sh
   docker compose up -d --build
   curl -s localhost:3000/transfers -H "Authorization: Bearer $API_KEY"   # []
   ```
   Or with Docker alone: `docker build -t invisible-backend .`, then
   `docker run -d --restart unless-stopped -e API_KEY -e STORAGE_KEY -e USER_ID_SECRET -p 127.0.0.1:3000:3000 -v backend-data:/app/data invisible-backend`.
4. Put HTTPS in front (a reverse proxy or your platform's TLS) before your app calls it from
   another machine: the API key and the Recovery Codes travel in the requests.

| Variable            | Required | How to get it                                                  |
| ------------------- | -------- | -------------------------------------------------------------- |
| `API_KEY`           | yes      | `openssl rand -base64 32`, once; your app sends it as Bearer    |
| `STORAGE_KEY`       | yes      | `openssl rand -base64 32`, once                                 |
| `USER_ID_SECRET`    | yes      | `openssl rand -base64 32`, once; not the same as `STORAGE_KEY`  |
| `WEBHOOK_URL`       | no       | Your endpoint that receives each final outcome                 |
| `WEBHOOK_SECRET`    | no       | `openssl rand -base64 32`; signs the webhook body (HMAC-SHA256) |

Other optional settings: `API_KEYS` (several named callers, replaces `API_KEY`), `PORT` / `HOST` (default `3000` / `127.0.0.1`; the image uses
`0.0.0.0`), `DATA_DIR` (default `./data`, `/app/data` in the image), `INVISIBLE_COORDINATOR_URL`
(another coordinator, `wss://` only). Every setting is an environment variable; `.env` is optional.

- **Keep `STORAGE_KEY` in your platform's secret store, never inside `DATA_DIR` or the repository,
  and never change it.** Losing it loses every stored Recovery Code.
- **Keep `USER_ID_SECRET` in the same secret store, and never change it**: a new value no longer
  excludes a user's earlier deposits. It is never logged.
- Keep the `/app/data` volume and back it up: it holds the only server copy of each open
  transfer. The image runs as the unprivileged `node` user (uid 1000): the volume must be writable
  by it. Run one server per volume.
- Keep the service reachable by your app only.
- Outside `DEMO_MODE`, the service refuses to start without `STORAGE_KEY`, `USER_ID_SECRET` and
  `API_KEY`, if `USER_ID_SECRET` is too short, and if its records would not be stored durably.

## Upgrading an earlier copy of this example

- **`USER_ID_SECRET` is now required** and no longer derived from `STORAGE_KEY`. A new value starts
  new user ids: deposits made before the change are no longer excluded for their user. To keep them
  excluded, set `USER_ID_SECRET` to the value the earlier version derived:
  ```sh
  node -e 'const k=Buffer.from(process.env.STORAGE_KEY,"base64");console.log(Buffer.from(require("node:crypto").hkdfSync("sha256",k,Buffer.alloc(0),"invisible-examples/backend/user-id-secret",32)).toString("base64"))'
  ```
  If you already set `USER_ID_SECRET` yourself, keep it unchanged.
- **Demo folder.** A `data/demo-secrets.json` written by the earlier version has no `userIdSecret`:
  add the field (`openssl rand -base64 32`, or the derived value above). Do not delete `data/` while
  it holds open transfers.
- **`userId` is now required** on `POST /transfers`: a request without it answers `400`.
- **No amount on `POST /transfers`.** `amountSol` is ignored; the response and `GET` return
  `minDepositSol` / `maxDepositSol` (and lamports) instead of `amountSol` / `amountLamports`, plus
  `receivedSol` / `receivedLamports` once a deposit is credited. Credit that amount.
- **`INVISIBLE_NETWORK` is no longer read**: the service always runs on Mainnet.
