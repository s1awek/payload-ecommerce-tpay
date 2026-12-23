# Changelog

All notable changes to this package are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-23

### Fixed

- The npm page of the package shows the English README. npm had picked the Polish one, which is
  now in `docs/README.pl.md`. No code changes.

## [0.2.0] - 2026-12-23

Requires `payload` and `@payloadcms/plugin-ecommerce` **3.90.0 or later**. A shop on 3.83 to
3.89 stays on 0.1.0.

**Not confirmed in the Tpay sandbox yet.** The sandbox has refused the requests of this project
(HTTP 403) since 18 December 2026, which has been reported to Tpay. This version has been checked
against a local fake of the Tpay API; make a test payment on your own account before you take
real orders.

### Breaking

- Peer dependencies are now `>=3.90.0 <4.0.0`. Plugin 3.90.0 changed the `confirmOrder`
  contract: the plugin settles the order itself, and the adapter has to call the
  `finalizeOrder` callback it is handed exactly once. 0.1.0 predates that callback, so on 3.90
  and later every buyer return answered HTTP 500 `Error confirming order.` and took no stock
  (reproduced on a live instance with 3.96.0).
- The `tpay.stockClaimedAt` field is gone from the `transactions` collection. It existed only to
  ration the stock trigger of the old contract. Before a migration drops its column, reconcile
  what it recorded under 0.1.0: a succeeded transaction with an order and no `stockClaimedAt` is one whose stock nobody
  took.
- The `finalizeOrder` export and its `FinalizeResult` type are removed. `settleTransaction` and
  `buildOrderData` replace them; `markTransactionStatus` stays.
- The provider-independent code now lives in `@wellmade-online/payload-ecommerce-core`, a new
  dependency of this package.

### Fixed

- The buyer's return through `confirm-order` works on plugin 3.90 and later: the adapter checks
  the payment with Tpay (status, amount, currency of this very transaction) and hands the plugin
  the order data through `finalizeOrder`.
- Stock is taken exactly once on every path that closes a payment: the buyer's return, the
  server to server notification and the BLIK status poll. In 0.1.0 a payment closed only by the
  notification, and every BLIK level 0 payment, took no stock at all, and the shop had to do it.
- The notification and the buyer's return can no longer both create an order. Settlement is the
  plugin's own compare-and-set on the transaction (`pending` to `processing` in one conditional
  write), mirrored for the paths that do not go through `confirm-order`.
- A buyer can buy again. The plugin keeps using the same cart after a purchase, with `purchasedAt`
  still set, and 0.1.0 refused every payment from such a cart, so the second purchase of the same
  buyer ended in `Cart ... was already paid for`. Now only products that were in the cart when it
  was paid for are refused (found and checked in Payload's own ecommerce template, plugin 3.97.0).
- A second payment from the same cart (after a failed, canceled or abandoned first one) works on
  the SQL database adapters. The transaction copied the cart rows' own `id`s, which are primary
  keys of the transaction items table, so the second `initiate` failed with a unique constraint
  error and left an empty `pending` transaction (reproduced on 0.1.0). The row ids of lists a
  shop added inside a cart item (personalisations, options) are dropped for the same reason.
- The derived notification address follows the shop's API route (`routes.api`) and the Next.js
  `basePath`. It was always `/api/...`, so a shop on another route never got Tpay's result.

### Added

- `POST /api/payments/tpay/status`: reads the transaction status and its order from the
  database, behind the same access gate as the BLIK endpoints. It never asks Tpay and never
  settles anything.
- Options `ordersSlug`, `productsSlug`, `transactionsSlug` and `variantsSlug`, for shops that
  renamed the plugin's collections: the plugin passes no slugs to an adapter's own endpoints.
- Option `settlementWaitTimeoutMs` (default 10000): how long a notification or a BLIK status
  poll waits for a settlement already running on the other path.
- Option `apiBaseUrl`, to point the REST client at a local fake of the Tpay API in tests.

### Changed

- A paid notification that cannot be settled (the other path did not finish within the wait,
  a write failed) is answered `FALSE` with HTTP 500, so Tpay delivers it again. A notification
  for a payment that is already settled is answered `TRUE`.
- A refusal that settled into `failed`, `expired` or `cancelled` and is followed by a payment
  that did go through (a late transfer, a second BLIK code) still gets its order, as in 0.1.0;
  the transaction is now first reopened to `pending`, because the plugin's settlement starts
  only from there. A refunded transaction is never reopened.
- The demo shop in `dev/` no longer takes stock itself.

## [0.1.0] - 2026-09-14

First public release.

### Added

- Tpay payment adapter implementing the `PaymentAdapter` contract of
  [`@payloadcms/plugin-ecommerce`](https://www.npmjs.com/package/@payloadcms/plugin-ecommerce),
  so it registers wherever the built-in Stripe adapter would.
- Redirect payment flow: `initiatePayment` creates a Tpay transaction and returns
  `paymentUrl`; the payer is sent to Tpay and returns to `payerSuccessUrl`.
- Notification endpoint `POST /api/payments/tpay/notifications` for the
  server-to-server payment result.
- BLIK level 0 endpoints `POST /api/payments/tpay/blik` and
  `POST /api/payments/tpay/blik-status`, so the six digit code can be entered in
  the shop's own checkout without a redirect.
- `confirmOrder` closes the order after the payer returns, and shares one
  idempotent path with the notification, so whichever arrives first wins and
  neither creates a second order.
- md5 checksum verification of every notification, with a refusal when the
  security code is not configured.
- JWS signature verification (`X-JWS-Signature`), **on by default**, covering the
  whole notification body. The certificate is fetched only from the Tpay host for
  the active environment, so a forged `x5u` is rejected before any outbound
  request is made. Optional chain verification against a supplied
  `jwsRootCertificate`.
- Access gate on `confirm-order`, `/blik` and `/blik-status`: the caller must be
  the logged in owner of the transaction or present the guest cart `secret`. An
  unknown transaction and somebody else's transaction get the same refusal, so the
  endpoints cannot be walked to learn which identifiers exist.
- Amount and currency of the payment are checked against the transaction document
  before an order is closed, and the payment state is always read from the Tpay
  API rather than from the returning browser.
- Two decimal minor units only: a currency with a different ISO 4217 exponent is
  refused by `initiatePayment` and by the checks on the way back, instead of being
  converted by the wrong power of ten.
- Underpayment and unreadable amounts fail closed: no order is created.
- `tpay.stockClaimedAt` on the transaction, a conditional write that hands the
  plugin's stock decrement trigger to at most one `confirm-order` call per
  transaction.
- Deadline on every outgoing request (15 s by default, configurable with
  `timeoutMs`), with a shorter one on the certificate fetch that runs while a
  notification is waiting.
- Exported helpers for amount conversion, BLIK token handling, checksum and
  signature verification, and order finalisation.
- Development host in `dev/`: a real Payload instance with the plugin installed,
  a click-through demo shop, and scripts that exercise the redirect and BLIK paths
  end to end against the Tpay sandbox.

### Known limitations

- Refunds through the API, recurring payments, card tokenisation and marketplace
  transactions are not implemented.
- A payment finished only by the notification adjusts no stock, and a BLIK-only
  checkout never reaches the plugin's decrement at all. Both cases are the shop's
  to reconcile; see "Known limitations" in the README.

[Unreleased]: https://github.com/s1awek/payload-ecommerce-payments/compare/tpay-v0.2.1...HEAD
[0.2.1]: https://github.com/s1awek/payload-ecommerce-payments/compare/tpay-v0.2.0...tpay-v0.2.1
[0.2.0]: https://github.com/s1awek/payload-ecommerce-payments/releases/tag/tpay-v0.2.0
[0.1.0]: https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay/v/0.1.0
