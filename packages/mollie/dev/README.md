# Development host

A real Payload 3.96.0 instance with `@payloadcms/plugin-ecommerce`, SQLite and this adapter,
plus the script that drives Mollie's hosted checkout in test mode. Unit tests run the adapter
against a stub; this host is where it meets the plugin's real collections and Mollie's real API
and webhook.

## Install and run

```bash
cd ..                      # packages/mollie
npm install && npm run build
cd dev
pnpm install               # see pnpm-workspace.yaml for the build-script gate

# a public address for Mollie's webhook
cloudflared tunnel --url http://127.0.0.1:8098

# then, in another terminal (the key file holds MOLLIE_API_KEY=test_...)
DEV_SHOP_PASSWORD='something-long' \
NEXT_PUBLIC_SERVER_URL=https://<the tunnel address> \
node --env-file=../.env --import tsx server.mts
```

Use a `test_` key. `node --env-file` reads the key without putting it into your shell's
environment or history.

A quick tunnel can be handed out without ever resolving: on 18.12.2026 the first two
`trycloudflare.com` addresses answered NXDOMAIN from Cloudflare's own name servers for more than
three minutes, and the third worked within a minute. Check the address with `GET /health`
before you start a payment; a webhook address that does not resolve means payments start and
their results never arrive.

## Password gate

The tunnel makes the host public, and `POST /api/payments/mollie/initiate` creates payments on
**your** Mollie key. So everything answers 401 until `POST /login` with `password=<DEV_SHOP_PASSWORD>`
sets a session cookie (`HttpOnly`, `SameSite=Lax`, a new secret on every start). Two routes stay
open on purpose:

| Route | Why it is open |
|---|---|
| `POST /api/payments/mollie/webhook` | Mollie has no password; the adapter treats the body as a hint and reads the payment from the API with the shop's own key |
| `GET /health` | so a tunnel check does not need the password |

Leaving `DEV_SHOP_PASSWORD` unset turns the gate off; keep the host local then.

## Routes

| Route | What it does |
|---|---|
| `/api/*` | The plugin's and the adapter's endpoints, dispatched through `createPayloadRequest` (a public export of `payload`). A public Payload error (NotFound, Forbidden) is answered with its status, as Payload's own REST layer does. |
| `GET /return?transactionID=...` | Stands in for a shop's return page: calls `confirm-order` with the transaction's cart and cart secret, which the host remembered when the cart was seeded. |
| `POST /dev/seed` | Creates a product (stock 5 by default) and a guest cart with one unit of it; answers `cartID` and `secret`. |
| `POST /dev/scenario` | Ordering knob for one transaction: `webhook-first` (the return page waits for the webhook), `return-first` (the webhook is held, at most 12 s, until the return has its answer), `together` (each waits for the other to arrive, then both run at once). |
| `GET /dev/state?transactionID=...` | Transaction status, orders linked to it, stock of its product, whether the cart is purchased, and every webhook and return answer the host gave for it. |

`MOLLIE_METHOD=blik` (or any Mollie method id) fixes the method on Mollie's page. The unpaid
outcomes need it: without a fixed method, choosing failed, canceled or expired on Mollie's test
page sends the buyer back to the method list and the payment stays `open`.

## The e2e run

```bash
DEV_SHOP_PASSWORD=... NEXT_PUBLIC_SERVER_URL=https://<the tunnel address> \
PLAYWRIGHT_MODULE=/abs/path/node_modules/playwright/index.mjs \
OUT=/tmp/results.json SHOTS=/tmp/shots \
ONLY=card-paid-webhook-first,card-paid-return-first,blik-paid,p24-paid-together \
node e2e-run.mjs

# restart server.mts with MOLLIE_METHOD=blik, then
ONLY=blik-canceled-return-first,blik-failed-webhook-first,blik-expired node e2e-run.mjs
```

Each scenario seeds a fresh product and cart, starts the payment through the plugin's
`initiate` endpoint, opens the checkout address in headless Chromium, picks the method (cards
with Mollie's Mastercard test number, Przelewy24 with an e-mail Mollie asks for on its page),
chooses the outcome on Mollie's test page, follows the redirect back and reads the state. The
measured table is in [`docs/mollie-e2e.md`](../../../docs/mollie-e2e.md) at the repository root.

Run artifacts (the database, logs, screenshots) stay outside the repository; `.gitignore`
covers `*.db`, `*.log` and `payload-types.ts` here anyway.
