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
  ends in a 500. This is what the code says; it has not yet been reproduced on a running shop (to do on the Tpay
  development host upgraded to 3.96).
- Adapters built on the shared core from now on require `>=3.90.0` and settle through the plugin's `finalizeOrder`
  on the buyer's return. The provider notification path settles with the same compare-and-set as the plugin, so a
  payment whose buyer never comes back still ends with exactly one order and one stock decrement.
