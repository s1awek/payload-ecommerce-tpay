# Changelog

All notable changes to this package are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-23

### Fixed

- The npm page of the package shows the English README. npm had picked the Polish one, which is
  now in `docs/README.pl.md`. No code changes.

## [0.1.0] - 2026-12-23

First version. Requires `payload` and `@payloadcms/plugin-ecommerce` 3.90.0 or later, 3.x.

### Added

- `mollieAdapter` and `mollieAdapterClient` for the plugin's `PaymentAdapter` contract, on the
  Mollie Payments API (v2) with an API key: `test_` or `live_`, and the key decides the mode.
- Payment creation with the amount as Mollie's two decimal string, the Payload transaction id in
  the payment's metadata and in the return address, an `Idempotency-Key` per transaction
  document, a description cut to 255 characters, and optional `cancelUrl`, `locale` and
  `method`.
- `POST /api/payments/mollie/webhook`: treats Mollie's unsigned `id=tr_...` body as a hint,
  reads the payment from the API, settles a paid payment exactly once through the shared core,
  records canceled, expired and failed payments, marks a fully refunded or charged back payment
  as refunded, and answers so that Mollie retries only when a retry can change the outcome.
- `confirm-order` through the plugin's `finalizeOrder`, proving the payment with Mollie first:
  status `paid`, the payment recorded on this transaction, its amount, currency and mode.
- `POST /api/payments/mollie/status`, read only, for the checkout to poll.
- A refusal to start a payment whose webhook address Mollie cannot reach (missing, `localhost`,
  `.local`, private or loopback IP), with the setting to fix named in the message.
- Timeouts on every request to Mollie: 15 s while a buyer waits, 8 s inside the webhook, so the
  webhook stays within Mollie's 15 s limit.
- Unit tests against an in-memory fake of the Mollie API and the plugin's real `confirm-order`
  handler, and a development host with a script that drives Mollie's hosted test checkout.

[Unreleased]: https://github.com/s1awek/payload-ecommerce-payments/compare/mollie-v0.1.1...HEAD
[0.1.1]: https://github.com/s1awek/payload-ecommerce-payments/compare/mollie-v0.1.0...mollie-v0.1.1
[0.1.0]: https://github.com/s1awek/payload-ecommerce-payments/releases/tag/mollie-v0.1.0
