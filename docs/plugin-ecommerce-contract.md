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
- Adapters built on the shared core from now on require `>=3.90.0` and settle through the plugin's `finalizeOrder`
  on the buyer's return. The provider notification path settles with the same compare-and-set as the plugin, so a
  payment whose buyer never comes back still ends with exactly one order and one stock decrement.
