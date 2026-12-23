# Mollie adapter 0.1.0 against Mollie's test mode: end to end run

Measured 2026-12-18, 17:10 to 17:40 UTC, on branch `mollie`. Every row is a payment created by the
package through the plugin's own `initiate` endpoint, completed (or not) on Mollie's hosted test
checkout in headless Chromium, with Mollie's webhook delivered by Mollie itself over a public tunnel.

## Setup

| Part | Version or setting |
|---|---|
| Payload, `@payloadcms/plugin-ecommerce`, `@payloadcms/db-sqlite` | 3.96.0, SQLite with transactions off (the default) |
| Adapter | `@wellmade-online/payload-ecommerce-mollie` 0.1.0 built from this branch, on core v2 |
| Host | [`packages/mollie/dev`](../packages/mollie/dev/README.md): `server.mts` behind a password gate, Node 22.24.0 |
| Mollie | Payments API v2, a `test_` key of a real account, hosted checkout in English |
| Webhook path | Mollie to a `cloudflared` quick tunnel (2026.12.2) to the host; webhook address derived by the adapter from `NEXT_PUBLIC_SERVER_URL` |
| Browser | Playwright 1.63.0, headless Chromium, no human in the loop |
| Each payment | a fresh product with stock 5, a guest cart with one unit at 49.00 PLN |

The host can hold one path until the other has been answered (`webhook-first`, `return-first`) or
release both at once (`together`); without a knob both run as they arrive. "Return" is the buyer's
browser coming back to `redirectUrl` and the host calling the plugin's `confirm-order` with the
cart and its secret, as a shop's return page does.

## Payments

| # | Method | Outcome chosen on Mollie's page | Order of arrival | Webhook from Mollie | Buyer's return (`confirm-order`) | Transaction | Orders | Stock before, after | Cart purchased | `status` endpoint |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Card (Mastercard test number) | paid | webhook first (return held until the webhook was answered) | 200 | 200 `Order already confirmed` | `succeeded` | 1 | 5, 4 | yes | `succeeded` with `orderID` |
| 2 | Card | paid | return first (on its own: the webhook arrived after the return had its answer) | 200 | 200 `Order confirmed successfully` | `succeeded` | 1 | 5, 4 | yes | `succeeded` with `orderID` |
| 3 | BLIK | paid | as they came (return first) | 200 | 200 `Order confirmed successfully` | `succeeded` | 1 | 5, 4 | yes | `succeeded` with `orderID` |
| 4 | Przelewy24 | paid | together: webhook started 3 ms before the return | 200 | 200 `Order confirmed successfully` | `succeeded` | 1 | 5, 4 | yes | `succeeded` with `orderID` |
| 5 | BLIK, fixed method | canceled | return first (webhook held 224 ms) | 200 | 500 `Error confirming order.` (adapter: not completed, Mollie status `canceled`) | `cancelled` | 0 | 5, 5 | no | `cancelled` |
| 6 | BLIK, fixed method | failed | webhook first (129 ms before the return) | 200 | 500 `Error confirming order.` | `failed` | 0 | 5, 5 | no | `failed` |
| 7 | BLIK, fixed method | expired | webhook only: Mollie keeps the buyer on its page | 200 | none | `expired` | 0 | 5, 5 | no | `expired` |

Every return address carried the right `transactionID`. Every webhook answered in 103 to 228 ms,
well inside Mollie's 15 s. Row 7 was run twice (the second time with the finished driver), with
the same result.

## Calls made by hand against the same host

| Call | Answer | Effect |
|---|---|---|
| Webhook `id=nonsense` | 200 | none; Mollie not asked |
| Webhook `id=tr_doesnotexist1` | 200 | Mollie answered 404 to the adapter; nothing written |
| Webhook for the paid payment of row 1, three times over the tunnel | 200, 200, 200 | still 1 order, stock 4 |
| Webhook for the canceled payment of row 5 | 200 | still `cancelled`, no order |
| Return address opened by hand for a payment nobody paid | 500 `Error confirming order.` twice (adapter: `Payment is not completed yet (Mollie status: open)`) | `pending`, 0 orders, stock 5, cart usable |
| `confirm-order` with a stranger's own cart and secret, naming row 1's transaction | 500 `Error confirming order.` (adapter: `You are not allowed to access this payment.`) | none |
| The same with a transaction id that does not exist | 500 `Error confirming order.`, the same body | none |
| `confirm-order` with row 1's cart and a guessed secret | 404 `Not Found` from the plugin's own cart check, before the adapter | none |
| `status` with a guessed secret, for row 1 and for a nonexistent id | 403 `You are not allowed to access this payment.` for both | none |
| Password gate over the tunnel: `/health`, `/dev/seed`, `initiate`, `/return`, `/login` with a wrong password | 200, 401, 401, 401, 401 | none |

## A payment Mollie expired by itself

A card payment abandoned on Mollie's card form (no card submitted) was expired by Mollie 17
minutes after it was created, and Mollie called the webhook: 200, transaction `expired`, 0 orders,
stock 5, cart not purchased. The other abandoned payments (BLIK and Przelewy24 selected, or the
buyer gone back with "Previous page") were not watched until they lapsed.

The API key appears in none of the host's logs (searched for `test_` followed by 20 or more
characters, 0 hits in all six log files of the run).

## Findings

- **The idempotency key must not be the transaction id alone.** The first payment of a recreated
  database was refused by Mollie with HTTP 400, "You are using an idempotency key that you used
  before with different parameters": its transaction 1 reused the key of the previous database's
  transaction 1 within Mollie's one hour key lifetime. The key now carries a random part generated
  once per transaction (`payload-transaction-<id>-<16 hex>`), and a unit test pins it. The refused
  transaction ended `failed`, as designed.
- **Without a fixed method, unpaid outcomes are not final.** Choosing failed, canceled or expired
  on the test page of a payment created without `method` sent the browser back to Mollie's method
  list: no webhook, payment still `open`. With `method: 'blik'` the same choices ended the payment
  and returned the buyer (rows 5 to 7). "Previous page" on the method list sent the buyer to
  `redirectUrl` with the payment still `open`.
- **An expired payment does not return the buyer.** Mollie's page says so ("the customer won't
  return to your website"); only the webhook reports it (row 7).
- **Przelewy24 asks for the buyer's e-mail on Mollie's page** before the test page, although the
  shop already has it. Sending it with the payment might skip that step; not tried.
- **Quick tunnels can fail to resolve.** The first two `trycloudflare.com` addresses answered
  NXDOMAIN from Cloudflare's own name servers for more than three minutes; the third resolved
  within a minute.

## Independent acceptance run, 21.12.2026

A second, independent run against the frozen acceptance criteria. It used its own test shops installed from
packed tarballs (Payload 3.90.0, 3.96.0 and 3.97.0, db-sqlite), Mollie's test mode and a fake Mollie API for
cases test mode cannot produce. Result for commit 6e6b2a9: 26 of 27 criteria passed, one failed.

- **W1, failed: a second payment from the same cart returned 500.** After a failed, canceled, expired or
  abandoned payment, `initiate` for the same cart failed with `UNIQUE constraint failed: transactions_items.id`
  and left an orphan `pending` transaction. The cart rows' `id` values were copied into the transaction's
  `items`, so the second transaction reused them. Fixed in bdc0694 (row `id` dropped when items are
  flattened, unit test pinned). Rerun on the same kind of shop: the second `initiate` returned 200 both
  with the first payment still open and after it failed; fake-API suite 92 pass, 0 fail (89 pass, 3 fail
  before the fix). Tpay 0.1.0, already on npm, copies cart items the same way: a code reading, not a
  reproduction.
- **W2, open: a database failure halfway through settling, with database transactions off (the default
  on SQLite), leaves the transaction in `processing`.** Every webhook retry and the buyer's return then get
  500; Mollie keeps the money and no order is created. One run, with the failure forced by a SQLite trigger.
  The README now describes this cost, says a person has to create the order, and suggests watching for
  transactions stuck in `processing`; automatic recovery is not designed yet.
- **W3, fixed in bdc0694: the derived webhook address ignored a custom `routes.api`.** A shop with
  `routes: { api: '/backend' }` sent Mollie `/api/payments/mollie/webhook`, which answered 404. The address is
  now derived from the shop's API route; rerun: `/backend/payments/mollie/webhook` sent to Mollie, POST 200.
- **W4, imposed by the plugin: buyer-facing messages are generic.** `confirm-order` answers every refusal with
  the plugin's `500 Error confirming order.`, and adapter refusals at `initiate` reach the buyer as
  `500 Error initiating payment.`. "Not paid yet" is only distinguishable through the adapter's `/status`
  endpoint (403 for unknown or foreign ids). README corrected in bdc0694 (it claimed 403 from
  `confirm-order`).
- **W5, fixed in bdc0694: README said "Previous page" always leaves the payment `open`.** In one run Mollie
  marked it `canceled`. The README now says "usually".
- **W6, release order:** the core package is not on npm yet, and the Mollie package depends on it, so core
  must be published first.
- **W7, fixed in bdc0694:** the refusal for a localhost or private-IP webhook address read as two glued
  messages; each refusal is now one sentence (unit tests pinned).

Not covered by the acceptance run: live mode, Postgres, MongoDB, product variants.

## Second acceptance run, 22.12.2026

A narrowed, independent run on commit 88de445 (after the fixes above), again on shops installed from packed
tarballs: Payload 3.90.0 and 3.97.0, SQLite and Postgres, Mollie's test mode and a fake Mollie API. The retry test
that failed 24 of 36 checks on 6e6b2a9 passed 48 of 48 on SQLite. The run still failed C3 on one kind of cart, and
found one regression. The commit that adds this section fixes N1-N5, checked with the same tools: retry 48/48, two payments
from one cart 31/31, the full fake-API suite 92/92, on 3.90.0 and 3.97.0. One cart was then taken through Mollie's test
mode again (3.97.0, route `/backend/`): a payment left open, one canceled, one paid by card, then the open one paid too;
the webhook address at Mollie was right and both reports were answered with 200, 7/7. The Tpay package sends Tpay the
same three requests as the published 0.1.0 (compared on a fake API).

- **N1, failed C3, fixed: a list inside a cart item.** A shop that adds an array to cart items (personalisations)
  still got a 500 on the second payment, `UNIQUE constraint failed: transactions_items_customizations.id`: only the
  item row's own `id` was dropped. The core now drops the row ids of every array and blocks field inside an item,
  following the collection's schema, so ids of relationships and JSON values stay. Checked on SQLite (3.90.0,
  3.97.0) and Postgres (3.97.0), and for the Tpay package on SQLite 3.97.0.
- **N2, regression, fixed: an empty `webhookUrl`** (`webhookUrl: process.env.X` with `X=`) refused every payment.
  Empty means "not given" again.
- **N3, fixed: four README sentences** did not match the behaviour: how to finish a payment stuck in `processing`
  (the order may already exist), what "Previous page" does (Mollie canceled the payment in 6 of 6 tries), the message
  for `localhost`, and two payments started from one cart, which can both be paid.
- **N4, fixed: the refusal for `localhost` and private addresses** names the setting to change again.
- **N5, fixed: a shop under a Next.js `basePath`** got a webhook address without it, and Mollie's reports ended in a
  404. The core now builds the address from the public address, the base path and the API route, for Tpay as well.
- **N6, open, imposed by the plugin: on Postgres** a refused `confirm-order` is rolled back together with the final
  state the adapter wrote, so `/status` answers `pending` until Mollie's webhook arrives. Described in the README.

Not covered: MongoDB, live mode, Next.js with `trailingSlash`, the admin panel in a browser.

## In Payload's own ecommerce template, 22.12.2026

The first run inside a real Next.js shop: the template from `create-payload-app@3.97.0 -t ecommerce` (Next.js 16.4.6,
Turbopack production build, SQLite), Stripe replaced with this repository's three packed packages, prices in PLN. Mollie
in test mode with its webhook delivered over a tunnel, Tpay against a local fake of its API and payment page. Every
story was clicked through in headless Chromium, and the result was read from the shop's database.

| Story | Mollie | Tpay |
|---|---|---|
| A guest pays and comes back | one order, stock one lower | the same; also BLIK typed in the shop, a wrong code first |
| A signed in customer pays and comes back | one order | one order |
| Paid, the buyer never comes back | one order, from the webhook alone | one order, from the notification alone |
| Refused | no order, then paid from the same cart: one order | no order, transaction `failed` |
| The same buyer buys twice in a row | signed in: two orders | signed in: two orders; a guest, once with each provider: two orders |
| Paid without coming back, then "pay" again for the same cart | - | refused, also with one more unit added; paid for after the cart was emptied and filled again |

- **Found and fixed: the second purchase was refused.** The plugin keeps using the same cart after a purchase, with
  `purchasedAt` still set (`clearCart` only empties `items`), and `assertCartNotPurchased` refused every cart with that
  flag: `initiate` answered 500 to every later purchase of the same buyer, with both adapters, and in the published Tpay
  0.1.0 as well. The earlier runs missed it because each payment there had a fresh cart. The core now refuses only when
  the cart still holds a row that was in it when it was paid for, judged by the time in the row's ObjectId. Payload
  3.90.0, 3.96.0 and 3.97.0 all generate array row ids that way.
- The production build passes with the packages imported on the server and in the browser; the Mollie key and the
  adapters' server code are not in the files sent to the browser.
- After a refused BLIK attempt, "Previous page" left the payment `open` at Mollie and `pending` in the shop. The buyer
  could pay again from the same cart at once.

## Euro methods, 22.12.2026

Test mode on the development host (Payload 3.96.0, SQLite), a guest cart with one unit at 49.00 EUR, Mollie's own
webhook over a tunnel. Scenarios in [`e2e-run.mjs`](../packages/mollie/dev/e2e-run.mjs).

| Method | Order of arrival | Buyer's return | Webhook | Transaction | Orders | Stock |
|---|---|---|---|---|---|---|
| iDEAL (Mollie shows "iDEAL \| Wero" and asks for a bank) | webhook first | 200 `Order already confirmed` | 200 | `succeeded` | 1 | 5, 4 |
| Bancontact | return first | 200 `Order confirmed successfully` | 200 | `succeeded` | 1 | 5, 4 |
| Bank transfer | as they came | 200 `Order confirmed successfully` | 200 | `succeeded` | 1 | 5, 4 |
| Bank transfer, left open first, paid later | as they came | 200 `Order confirmed successfully` | 200 | `pending`, no order and stock 5 while open, then `succeeded` | 1 | 5, 4 |

A second round the same day, for the methods below, with no public tunnel to be had: the payments were made on Mollie's
test page and read from Mollie's API as before, but the webhook call was posted to the host by the script, after the
buyer's return.

| Method | Currency | Buyer's return | Webhook | Transaction | Orders | Stock |
|---|---|---|---|---|---|---|
| EPS, KBC/CBC (asks for a bank), Belfius, Pay by Bank, MB WAY, Multibanco, card | EUR, the card PLN | 200 each | 200 each | `succeeded` | 1 each | 5, 4 each |
| BLIK | PLN | 200 | 200 | `succeeded` | 1 | 5, 4 |
| TWINT | CHF | 200 | 200 | `succeeded` | 1 | 5, 4 |
| Swish | SEK | 200 | 200 | `succeeded` | 1 | 5, 4 |
| PayPal, with `method: 'paypal'` on the adapter | EUR | 200 | 200 | `succeeded` | 1 | 5, 4 |

- With Klarna and PayPal switched on, Mollie's page listed neither for a payment without order lines and without a fixed
  method; every other method stayed available. Asked for directly, Klarna answered 422 "A billing address is required".
- Mollie refused to switch on Przelewy24, MyBank and Satispay for this account ("method is unavailable"). Przelewy24 was
  paid earlier, while it was in the default set described below.
- An open bank transfer expires after 14 days (`expiresAt`).
- Until any method is switched on for the website profile, a test key gets Mollie's most popular methods (cards, BLIK and
  Przelewy24 in our case). Switching on the first one replaced that set, and switching the three off again (HTTP 204, twice)
  did not bring it back: the test key kept listing them.

## Refunds and chargebacks, 22 and 23.12.2026

Payload's own ecommerce template (3.97.0, SQLite), paid test payments of 25.00 EUR. The refunds were created through
Mollie's API or on its test screen (`_links.changePaymentState` of a paid test payment). The webhook call was posted to the shop
by hand; what the shop then read came from Mollie's API.

| What happened at Mollie | Payment read by the shop | Transaction | Order |
|---|---|---|---|
| Full refund, just created (card) | `amountRefunded` 0.00, the refund `pending` | stays `succeeded` | `processing` |
| Full refund, completed by the next morning (card, Bancontact, bank transfer) | `amountRefunded` 25.00 | `refunded` | `processing` |
| Refund in two parts, 10.00 and 15.00, both completed (iDEAL) | `amountRefunded` 25.00 | `refunded` | `processing` |
| Chargeback (card) | `amountChargedBack` 25.00 at once | `refunded` | `processing` |

A completed refund of only a part of the payment was not measured; unit tests cover it.

A buyer who chose "expired" for Multibanco on a payment without a fixed method was taken back to Mollie's list of methods,
the payment stayed open, and paying it by Bancontact three minutes later gave one order, with stock taken once.

## Not covered by the first run

- Refunds and chargebacks: measured later, see the section above.
- A live key, live mode payments, and the test-key-versus-live-payment check: unit tests only.
- SQLite with `transactionOptions` set, and other databases.
- Expiry of abandoned BLIK and Przelewy24 payments (see above).
