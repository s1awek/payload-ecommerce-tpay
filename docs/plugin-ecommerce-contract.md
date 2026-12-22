# The `confirmOrder` contract of @payloadcms/plugin-ecommerce, and what changed in 3.90.0

Measured 2026-12-18 by reading the published `dist/endpoints/confirmOrder.js` of every release from 3.88.0 to
3.97.0 (registry tarballs).

## Up to 3.89.x

- The plugin's `confirm-order` endpoint calls the adapter's `confirmOrder({ cartsSlug, data, ordersSlug, req,
  transactionsSlug, ... })`. The adapter creates the order itself.
- When the adapter's answer carries `transactionID`, the endpoint decrements stock (`if
  (paymentResponse.transactionID)`), on every call. Its attempt to strip the key afterwards tests the literal string
  `'paymentResponse.transactionID'` and never fires. The Tpay adapter 0.1.0 therefore hands `transactionID` out at
  most once per transaction (`tpay.stockClaimedAt`).

## From 3.90.0 (published 2026-09-18)

- The endpoint passes a `finalizeOrder({ orderData, transactionID })` callback to the adapter. The adapter must call
  it exactly once; otherwise the endpoint throws `Payment adapter did not finalize the order.` and answers 500
  `Error confirming order.`. A second call throws as well.
- `finalizeOrder` settles the transaction itself: an atomic compare-and-set through `payload.db.updateOne(...,
  { options: { atomic: true } })` from `pending` (with no order) to `processing`; then it creates the order with
  `transactions: [transactionID]`, sets `purchasedAt` on the cart, decrements inventory with `$inc` per item
  (variant or product), and sets the transaction to `succeeded` with the order attached. A caller that loses the
  compare-and-set waits for the canonical order instead (`waitForCanonicalOrder`).
- The answer must carry a valid `transactionID`, and it must be the one that was settled.
- Every error inside the endpoint becomes the same 500 `Error confirming order.`; the adapter's message only reaches
  the log.
- The official Stripe adapter (3.96.0) creates orders only through this path; its webhook does not create orders.

## Consequences for the packages in this repository

- An adapter written for the old contract does not call `finalizeOrder`, so on 3.90.0 and later every buyer return
  ends in a 500.
- Reproduced 2026-12-18 on two running Payload instances (local API plus HTTP, SQLite) that differ only in the plugin
  version, both with the published `@wellmade-online/payload-ecommerce-tpay` 0.1.0 from npm. Sequence: a transaction
  created the way 0.1.0 `initiate` creates it; the paid notification closes the order first, through 0.1.0's own
  exported `finalizeOrder`; then the buyer's return calls `confirm-order` once.

  | plugin | `confirm-order` | orders for the transaction | stock (before 5) |
  |---|---|---|---|
  | 3.88.0 | 200 `{"message":"Order already confirmed","orderID":1,"transactionID":2}` | 1 | 4 |
  | 3.96.0 | 500 `{"message":"Error confirming order."}`, log `Payment adapter did not finalize the order.` | 1 | 5 |

  So on 3.90.0 and later a shop running Tpay 0.1.0 shows the buyer an error after a successful payment, the order
  exists (the notification created it), and stock is never decremented. The other order of events (buyer back
  before the notification) ends in the same 500 by the same check; that one needs a real sandbox payment and was not
  run, because the Tpay sandbox answered the authentication request with a Cloudflare 403 block page that day.
- The answer is core v2 and Tpay 0.2.0 (packages `payload-ecommerce-core` 0.1.0 and `payload-ecommerce-tpay` 0.2.0). Adapters built on the core require
  `>=3.90.0`. On the buyer's return the adapter verifies the payment with the provider and calls the plugin's
  `finalizeOrder` exactly once (`confirmWithPlugin`); when the transaction is already settled it skips the provider
  and calls `finalizeOrder` anyway, which returns the canonical order. Every path the plugin does not see (the
  provider notification, the Tpay BLIK status poll) settles through `settleTransaction`, a mirror of the plugin's
  `finalizeTransactionOrder`: the same compare-and-set, order, `purchasedAt` and `$inc` per item, and the same
  wait for the canonical order when the compare-and-set is lost (10 s by default instead of the plugin's 0.5 s,
  answered `FALSE` past it so the provider redelivers). A payment whose buyer never comes back therefore still ends
  with exactly one order and one stock decrement, and `tpay.stockClaimedAt` is gone.
- Tpay 0.2.0 on the same 3.96.0 host (packed workspace build, SQLite at default settings, a local fake of the Tpay
  REST API through the new `apiBaseUrl` option, no traffic to Tpay; script `repro-020.mts`, run 2026-12-18):

  | sequence | `confirm-order` | orders | stock (before 5) |
  |---|---|---|---|
  | notification first (the row above, rerun through 0.2.0's `settleTransaction`) | 200 `{"message":"Order already confirmed","orderID":1,"transactionID":1}` | 1 | 4 |
  | notification first, over HTTP | 200 `Order already confirmed` | 1 | 4 |
  | buyer first, then notification (`TRUE`), then the buyer again | 200 `Order confirmed successfully`, then 200 `Order already confirmed` | 1 | 4 |
  | notification arrives while `confirm-order` waits for the Tpay API | 200 `Order confirmed successfully` (notification `TRUE`) | 1 | 4 |
  | BLIK status poll first (`paid`, twice), then buyer, then notification | 200 `Order already confirmed` | 1 | 4 |
  | Tpay reports 1.00 instead of 12.34 (and the notification carries `tr_paid=1.00`) | 500 `Error confirming order.` | 0 | 5 |

  A new payment for a cart settled this way is refused at `initiate` (log: `Cart <id> was already paid for`; HTTP 500 `Error initiating payment.`, no request to the Tpay API).
- With `transactionOptions` set on `@payloadcms/db-sqlite` (SQLite transactions on; off by default) every sequential
  row above came out the same, but the overlapping one failed: the plugin's `confirm-order` begins an immediate
  write transaction before it calls the adapter and holds it across the adapter's request to the provider, so the
  notification got `SQLITE_BUSY` at `BEGIN` (answered `FALSE`) and the plugin's own `COMMIT` got `SQLITE_BUSY` as
  well (500 to the buyer). Nothing was half written (no order, stock 5, transaction `pending`); the next write from
  a second process on the same file also got `SQLITE_BUSY`, and why the lock outlived the failed request was not
  established. On SQLite the packages document leaving transactions off; this is the plugin's transaction scope,
  not something an adapter can change.
