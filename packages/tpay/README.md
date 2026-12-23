# @wellmade-online/payload-ecommerce-tpay

[![npm](https://img.shields.io/npm/v/@wellmade-online/payload-ecommerce-tpay.svg)](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay)
[![license](https://img.shields.io/npm/l/@wellmade-online/payload-ecommerce-tpay.svg)](./LICENSE)
[![node](https://img.shields.io/node/v/@wellmade-online/payload-ecommerce-tpay.svg)](https://nodejs.org)

Tpay payment adapter for [`@payloadcms/plugin-ecommerce`](https://payloadcms.com). Gives a Payload CMS 3 shop the payment methods Polish customers actually use: BLIK, online bank transfers (pay-by-link) and cards, through a single [Tpay](https://tpay.com) account.

Written for the plugin's official `PaymentAdapter` contract, so it plugs in exactly where the built-in Stripe adapter would.

*Dokumentacja po polsku: [docs/README.pl.md](./docs/README.pl.md).*

> **Read this first (23 December 2026)**
>
> - **Version 0.1.0 does not work with plugin 3.90 and later.** The plugin changed how an order is closed, so a buyer who has paid gets an error (HTTP 500) and no stock is taken. On 3.90 and later use 0.2.0 or newer.
> - **Version 0.2.0 fixes that, but no payment in the Tpay sandbox has confirmed it yet.** Since 18 December 2026 the sandbox has refused the requests of this project (HTTP 403), which has been reported to Tpay. 0.2.0 has been checked on plugin 3.96.0 and 3.97.0 against a local fake of the Tpay API. Make a test payment on your own account before you take real orders.
>
> The result of the sandbox run will be added to [this file on GitHub](https://github.com/s1awek/payload-ecommerce-payments/blob/master/packages/tpay/README.md) once the sandbox answers again.

## Requirements

- Payload CMS and `@payloadcms/plugin-ecommerce` 3.90 or newer (for 3.83 to 3.89, use version 0.1.0 of this package)
- Node 20.9 or newer
- A Tpay merchant account (sandbox account: [register.sandbox.tpay.com](https://register.sandbox.tpay.com/))

Tested against Payload and `@payloadcms/plugin-ecommerce` 3.96.0 and 3.97.0. The plugin pins `payload` to an exact version in its own peer dependencies, so the two always move together; this package accepts the 3.x line from 3.90.0 and does not claim compatibility with 4.x.

**Why 3.90.** In 3.90.0 the plugin took over settling the order: its `confirm-order` hands the adapter a `finalizeOrder` callback and answers HTTP 500 unless the adapter calls it exactly once. Version 0.1.0 of this package predates that, so on 3.90 and later every buyer return fails and no stock is taken. 0.2.0 follows the new contract; the [CHANGELOG](./CHANGELOG.md) lists what changed for an upgrade.

## Install

```bash
npm install @wellmade-online/payload-ecommerce-tpay
```

## Configure

Server side, in your Payload config:

```ts
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { tpayAdapter, PLN } from '@wellmade-online/payload-ecommerce-tpay'

export default buildConfig({
  plugins: [
    ecommercePlugin({
      currencies: {
        defaultCurrency: 'PLN',
        supportedCurrencies: [PLN],
      },
      payments: {
        paymentMethods: [
          tpayAdapter({
            // every value below falls back to an environment variable
            clientId: process.env.TPAY_CLIENT_ID,
            clientSecret: process.env.TPAY_CLIENT_SECRET,
            merchantId: process.env.TPAY_MERCHANT_ID,
            securityCode: process.env.TPAY_SECURITY_CODE,
            sandbox: process.env.TPAY_SANDBOX === 'true',
            payerSuccessUrl: 'https://your-shop.example/order/confirmation',
            payerErrorUrl: 'https://your-shop.example/order/failed',
          }),
        ],
      },
    }),
  ],
})
```

**Leave the plugin's `access` configuration alone unless you know what each function guards.** The
development host in [`dev/`](dev/README.md) sets `isDocumentOwner: () => true` and
`publicAccess: () => true` so that scripts can drive it without logging in. Copied into a shop, that
configuration lets any signed in customer create an order with a plain `POST /api/orders`, without
paying anything: the plugin gives `orders` and `transactions` `create: isAdmin`, and the host's
`isAdmin` is "any logged in user". Nothing in this adapter can defend a shop whose own collections
accept orders from anyone. Keep the plugin defaults, or write access functions that check a role.

Client side, wherever you configure the storefront:

```ts
import { tpayAdapterClient } from '@wellmade-online/payload-ecommerce-tpay'

const paymentMethods = [tpayAdapterClient({ label: 'BLIK, transfer, card' })]
```

### Adapter options

Every option is optional; the credentials fall back to environment variables, and the adapter throws at startup if `clientId` or `clientSecret` ends up empty.

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `clientId` | `string` | `TPAY_CLIENT_ID` | OAuth client ID from the Tpay panel (Integration > API). |
| `clientSecret` | `string` | `TPAY_CLIENT_SECRET` | OAuth secret. |
| `merchantId` | `number \| string` | `TPAY_MERCHANT_ID` | Merchant number from the panel. Goes into the notification checksum. |
| `securityCode` | `string` | `TPAY_SECURITY_CODE` | Notification security code. Without it notifications are refused, never waved through. |
| `sandbox` | `boolean` | `TPAY_SANDBOX === 'true'` | Routes every call to the sandbox API. |
| `notificationUrl` | `string` | `NEXT_PUBLIC_SERVER_URL` (or `PAYLOAD_PUBLIC_SERVER_URL`) + the Next.js `basePath`, if any + the API route (`routes.api`, `/api` by default) + `/payments/tpay/notifications` | Absolute public URL Tpay sends the result to. |
| `payerSuccessUrl` | `string` | none | Where Tpay returns the payer after a successful payment. **Set it** - see the note below. |
| `payerErrorUrl` | `string` | none | Where Tpay returns the payer after a failed payment. |
| `verifyJws` | `boolean` | `true` | Verifies the `X-JWS-Signature` header over the whole notification body. `false` disables the layer explicitly. |
| `jwsRootCertificate` | `string` (PEM) | none | Tpay root certificate, so the certificate chain is checked too, not only the signature. |
| `timeoutMs` | `number` | `15000` | Ceiling on a single request to the Tpay API. `0` turns it off. |
| `cartsSlug` | `string` | `'carts'` | Slug of the carts collection. Set it if you renamed the collection - the plugin passes its own slug to `confirmOrder` but not to `initiatePayment` or to the adapter's own endpoints. |
| `ordersSlug`, `productsSlug`, `transactionsSlug`, `variantsSlug` | `string` | `'orders'`, `'products'`, `'transactions'`, `'variants'` | Slugs of the other collections settlement writes to. Set them if you renamed any, for the same reason. |
| `settlementWaitTimeoutMs` | `number` | `10000` | How long a notification or a BLIK status poll waits for a settlement that the other path has already started. Past it the notification answers `FALSE`, and Tpay delivers it again. |
| `apiBaseUrl` | `string` | the Tpay API of the active environment | Replaces the REST API address. Meant for tests against a local fake of the API; whoever answers at this address decides whether a payment counts as made, so never point it at anything you do not run yourself. |
| `lang` | `string` | `'pl'` | Language of the Tpay payment page. |
| `label` | `string` | `'Tpay'` | Readable name of the payment method. |
| `groupOverrides` | `object` | none | Overrides for the field group the adapter contributes to `transactions`. |

**`payerSuccessUrl` and `payerErrorUrl` are worth setting deliberately.** The adapter sends the return URLs to Tpay only when you provide them. Leave them out and Tpay returns the payer wherever the merchant panel points, which is outside your shop, so `confirm-order` is never called. The notification still settles the order and takes the stock, so nothing is lost on your side, but the buyer never sees your confirmation page.

### Schema change

The adapter contributes a `tpay` field group to the plugin's `transactions` collection: `transactionId`, `title`, `paymentUrl` and `shippingAddress`. Adding the adapter therefore changes your database schema - run your usual Payload migration step (`payload migrate:create` then `payload migrate`, or a dev push) after installing it.

**Upgrading from 0.1.0:** the `tpay.stockClaimedAt` field is no longer part of the schema. Before a migration drops its column, read it once: under 0.1.0 a succeeded transaction with an order and no `stockClaimedAt` is one whose stock nobody took, and nothing else records that.

### Database transactions

Settling a payment is five writes: claim the transaction, create the order, mark the cart as purchased, take the stock, close the transaction. Exactly once does not depend on a database transaction around them: the claim is a single conditional write (`pending` to `processing`, only if nothing claimed it first), the same one the plugin uses, so a second path that arrives in the meantime waits for the first one's order instead of writing its own.

What a database transaction adds is all or nothing. Without one, a failure halfway (a product deleted between checkout and payment, say) leaves the transaction in `processing`, which no path settles again; the plugin's own settlement behaves the same, and such a transaction needs a person to finish it. Look for an order linked to it first: after a deleted product the order is already there, unfinished, and creating another one would double it. The adapter opens a transaction whenever the database adapter offers one.

**On SQLite, leave transactions off, which is the default.** `@payloadcms/db-sqlite` opens none unless `transactionOptions` is set. Measured with it set, on plugin 3.96.0: the plugin's `confirm-order` begins an immediate write transaction before it calls the adapter, and holds it while the adapter asks Tpay about the payment. A notification arriving in that window was refused with `SQLITE_BUSY` (and answered `FALSE`, so Tpay would retry it), and the plugin's own commit then failed with `SQLITE_BUSY` too, so the buyer got a 500. Nothing was written half way - no order, stock untouched, the transaction still `pending` - but every overlap between the two paths turns into an error. Sequential runs, the common case, passed both ways.

### Environment variables

| Variable | Meaning |
|---|---|
| `TPAY_CLIENT_ID` | OAuth client ID, Tpay panel: Integration > API |
| `TPAY_CLIENT_SECRET` | OAuth client secret |
| `TPAY_MERCHANT_ID` | Numeric merchant ID, part of the notification checksum |
| `TPAY_SECURITY_CODE` | Notification security code, Tpay panel: Notifications > Security |
| `TPAY_SANDBOX` | `true` routes every call to the sandbox API |
| `NEXT_PUBLIC_SERVER_URL` | Used to derive the notification URL when you do not set one |

### Timeouts

Every call to the Tpay API carries a deadline of 15 seconds, and the certificate fetch behind JWS verification carries a shorter one of 5 seconds, because that request runs while a notification is waiting for its answer. A provider that accepts a connection and then goes quiet would otherwise hold a checkout request, or a BLIK status poll, open for as long as your host allows. Change the API ceiling with `timeoutMs` on the adapter; `timeoutMs: 0` turns it off and leaves only your host's own limits.

### Notification URL

The adapter mounts an endpoint at:

```
POST /api/payments/tpay/notifications
```

Set that full public URL as the notification address, either per transaction (the adapter sends it with every transaction it creates) or in the Tpay panel. It has to be reachable from the public internet, so a tunnel is needed while developing locally.

## How a payment runs

1. The storefront calls `POST /api/payments/tpay/initiate`. The adapter writes a `pending` transaction, creates the matching transaction in Tpay and returns `paymentUrl`.
2. The storefront redirects the customer to `paymentUrl`.
3. Tpay charges the customer and sends a server to server notification to the endpoint above. The adapter verifies it and settles the order: one order, the stock taken, the cart marked as purchased.
4. The customer comes back to `payerSuccessUrl`, and the storefront calls `POST /api/payments/tpay/confirm-order` with the `transactionID` returned in step 1 **and the `cartID`** (plus the cart `secret` for a guest cart). The plugin's handler rejects the request with `Cart ID is required.` before the adapter is ever reached, and the adapter then checks that same `secret` (or the logged in owner) against the transaction being confirmed, so send all of them.

Steps 3 and 4 both finish the order, whichever arrives first, and neither creates a second one or takes the stock twice. That matters because a redirect payment has no guarantee the browser ever comes back: the customer can pay with BLIK and close the tab.

If the buyer is back before the payment has gone through, `confirm-order` answers HTTP 500 (the plugin answers every refusal that way). `POST /api/payments/tpay/status` with `transactionID` (and `secret` for a guest cart) tells the checkout where things stand without settling anything: it answers `status`, and `orderID` once there is an order, from the database only.

Measured on live instances with plugin 3.96.0 and 3.97.0 and SQLite at its default settings, against a local fake of the Tpay API: notification first, buyer first, the notification landing while `confirm-order` was asking Tpay, and a BLIK poll first all ended with one order and the stock taken from 5 to 4 once; a repeated `confirm-order` answers `Order already confirmed`. Version 0.1.0 was also run against a real sandbox notification signed by Tpay, in [`dev/`](dev/README.md).

## BLIK in your own checkout (BLIK level 0)

The flow above sends the customer to Tpay to pick a method. BLIK level 0 keeps them where they already are: they type the six digit code from their banking app into your checkout, and nothing redirects anywhere. The adapter registers two endpoints for it.

| Endpoint | Body | Answers |
| --- | --- | --- |
| `POST /api/payments/tpay/blik` | `transactionID`, `blikToken`, and `secret` for a guest cart | the code has been sent |
| `POST /api/payments/tpay/blik-status` | `transactionID`, and `secret` for a guest cart | `pending`, `rejected`, `paid` or `failed` |

A logged in customer who owns the transaction may omit `secret`. Anything else is answered with HTTP 403, and so is an unknown `transactionID`, so the endpoints do not tell an attacker which identifiers exist.

1. Call `initiate` exactly as before. Keep `transactionID`; ignore `paymentUrl`, nobody opens it.
2. Show a six digit field. The adapter strips spaces and dashes, and rejects anything that is not six digits **before** contacting Tpay, because a BLIK code is single use and lives about two minutes.
3. `POST /blik` with the code, then poll `/blik-status` every second or two until it stops answering `pending`.

Three things here are measured against a live sandbox rather than assumed, and each of them will bite an integration that guesses instead:

- **Tpay answers `success` to a code that cannot possibly be valid.** The literal code `abcdef` came back as `result: success` with the payment pending. The response to `/blik` therefore means "your request arrived", never "the customer paid". This adapter never reports a payment on the strength of it.
- **A rejected code does not change the transaction status.** It stays `pending`, and the only trace of the refusal is `paymentErrorCode` on the last entry of `payments.attempts`. Measured with code `000000`, which produced error `63` while the transaction still read `pending`. `/blik-status` reads that entry and answers `rejected`, so your checkout can ask for another code instead of leaving the buyer watching a spinner forever. The payment stays open and the next code goes to the same transaction, with no second order and no second transaction.
- **These endpoints do not go through the plugin's `confirm-order`.** That handler answers every refusal, "not paid yet" included, with the same HTTP 500, which a loop cannot tell apart from a failure. When Tpay reports the payment complete, `/blik-status` settles it with the same compare-and-set the plugin uses, as the server to server notification does: one order and the stock taken once, whichever of the poll, the notification and a `confirm-order` gets there first. The checkout does not adjust stock itself.

The whole path runs against a real Payload instance with the plugin installed in [`dev/`](dev/README.md), including the refusal: a good code moves the payment to `paid` with one order, a refused code answers `rejected` and leaves the payment open, and a second code sent to that same payment completes it.

## What the adapter refuses to accept

A notification endpoint is a public URL, so everything about it assumes someone will try to fake a payment.

- **Checksum.** Every notification carries an md5 computed from the merchant ID, transaction ID, amount, `tr_crc` and your security code. A notification without a matching checksum is answered with HTTP 400 and no order is created. Missing configuration is a refusal too, never a silent pass.
- **What the checksum does not cover.** Those five inputs are the whole recipe, so `tr_status`, `tr_paid`, `tr_currency`, `tr_email` and `test_mode` sit outside it: change any of them and the same md5 still matches. Two of those, `tr_status` and `tr_paid`, are exactly the fields this adapter reads to decide that an order is paid. The checksum therefore authenticates *which* transaction a message is about, not *what it says happened* to it. Measured against a real sandbox notification and pinned in `test/notification-shape.test.js`.
- **JWS signature.** Second layer, **on by default**, and the only one that covers the whole body including the fields above. A notification without a valid `X-JWS-Signature` header is answered with HTTP 400. The certificate is fetched only from the Tpay host for the current environment, so a forged `x5u` pointing anywhere else is rejected before any outbound request is made. Pass `jwsRootCertificate` to also verify the chain against Tpay's root. `verifyJws: false` switches the layer off, which leaves a paid order one leaked notification body away from anyone who can reach the endpoint; do that knowingly.
- **`test_mode` is not an environment marker.** A sandbox notification arrives with `test_mode=0`. Do not branch on it to tell test traffic from real traffic; use your own configuration.
- **Underpayment.** With a plain bank transfer the payer types the amount themselves. If less arrives than the order is worth, the order is not created and the transaction stays pending with an error in the log. A transaction whose own amount cannot be read as a positive number is refused in the same way: a comparison that cannot be made must not report that nothing is owing.
- **Payment state comes from the Tpay API, never from the browser.** The return URL is client side and anyone can open it by hand, so `confirm-order` asks Tpay what actually happened.
- **The proof of payment has to be about this transaction.** `confirm-order` and `/blik-status` ask Tpay about the transaction ID stored on the document, never about one supplied in the request, and a `correct` answer only counts if Tpay reports the same amount and currency as the document. Without that, a buyer could pay for a cheap transaction and present that payment as proof for an expensive one. A mismatch is refused, and so is an API answer with no amount at all: a change in the API's shape stops sales loudly instead of waving everything through.
- **Nobody confirms a transaction they cannot prove is theirs.** Transaction IDs are sequential integers, and Payload's local API bypasses collection access, so `confirm-order` applies the same gate as the BLIK endpoints: the request has to come from the logged in owner of the transaction or carry the cart `secret`. That gate sits in front of the "already confirmed" answer too, so an order's `accessToken` is never handed to a stranger who guessed the ID. An identifier that matches nothing is refused with the same message and the same HTTP 403 as one that belongs to somebody else, so the endpoint cannot be walked to learn which transactions exist; the same holds when the cart the transaction points at has been deleted - a caller who cannot prove the payment is theirs gets the refusal, not a 500.
- **The address on the transaction wins.** The customer email recorded at `initiate` is what the order is created with. An email in a later request only fills the gap when the transaction has none, so knowing someone's transaction ID does not let you become the owner of their order.
- **The same products in a cart are paid for once.** A buyer who paid and never came back to the shop still has the paid products in the cart, and `initiatePayment` refuses to take money for them again. The plugin keeps using the same cart, with `purchasedAt` set, after every purchase, so the flag alone does not decide: a product added to the cart after the purchase can be paid for, one that was there when it was paid for cannot, also when its quantity was raised later. The buyer has to remove it and add it again. Call `clearCart()` once `confirm-order` has answered, as Payload's own template does, so this only meets buyers who never came back. When an item was added is read from the row id Payload generates (an ObjectId, which carries the time); if your shop writes cart row ids of its own, every item counts as already paid for once `purchasedAt` is set. Payments started before the cart was paid are not withdrawn: if the buyer pays two of them, each gets its own order and takes stock, and returning the surplus is up to you. The flag is read from the database rather than from the cart object handed in: the plugin's endpoint loads the cart without `purchasedAt`, so a check against what it passes would never fire. If you renamed the carts collection, give the adapter its slug as `cartsSlug` - the plugin passes its own slug to `confirmOrder` but not to `initiatePayment`. A cart that cannot be read at all leaves a warning in the log and does not block the checkout; that is not evidence of a second payment.
- **Errors leave the details in the log.** Anything that is not a deliberate answer (`403`, `409`) comes back from the BLIK endpoints as a fixed message; the text of the underlying exception, including Tpay API paths and status codes, is written to the Payload logger only.

## Amounts

Payload stores money in minor units (integer grosze), Tpay expects decimals. On the way out, and for every value that arrives as a string - a notification body, `tr_paid`, `tr_amount` - the conversion is digit shuffling only: strings padded and sliced, nothing divided or multiplied, because a one grosz drift changes the checksum and the payment is rejected with no readable reason.

The REST API is the exception, and it is worth knowing about. `GET /transactions/{id}` returns `amount` as a JSON number, so by the time the value reaches this package it is already a float; `apiAmountToMinor` scales it with `Math.round(value * 10 ** decimals)`. That is rounding rather than exact arithmetic, and for two decimal places it is exact for every amount a shop can realistically charge - the error of the product stays far below the half unit that would round to the wrong integer. `test/amount.test.js` pins the values instead of asking you to take that on trust.

```ts
import { minorToDecimalString, decimalStringToMinor } from '@wellmade-online/payload-ecommerce-tpay'

minorToDecimalString(1999) // '19.99'
decimalStringToMinor('19.99') // 1999
```

**Two decimal currencies only.** Every conversion here assumes a minor unit of two decimal places, which is the ISO 4217 default and holds for everything Tpay settles (PLN, EUR, USD, GBP). A currency with a different exponent - JPY has none, KWD has three - is refused by `initiatePayment` with a loud error rather than converted by the wrong power of ten, and the same table guards the checks on the way back, so such a currency cannot pass the amount gate by both ends making the same mistake. Take it out of the plugin's `supportedCurrencies`.

## Known limitations

- **Stock can go below zero.** Settlement takes stock the way the plugin does, with a plain
  decrement: nothing refuses a payment because the shelf emptied between checkout and payment.
  Two buyers paying for the last unit at once both get their order.
- **A notification waits for the other path, and that wait has a ceiling.** When the buyer's
  `confirm-order` has claimed the transaction, the notification waits up to
  `settlementWaitTimeoutMs` (10 seconds) for its order, then answers `FALSE` and leaves the rest
  to Tpay's redelivery. A shop whose settlement routinely takes longer should raise it.
- **A chargeback changes the transaction, not the order.** A `CHARGEBACK` notification sets the
  transaction to `refunded` and leaves the order in `processing`. A shop that watches orders alone
  will not see that the money went back; watch the transaction status, or add a hook that mirrors it.
- **The claim on a transaction bypasses collection hooks.** It is a single conditional write
  through the database adapter (`db.updateOne` with the `atomic` option), exactly as the plugin
  does it, because a find followed by an update leaves the window in which two paths both create an
  order. Hooks on `transactions` do not see the move to `processing`; they see the final update to
  `succeeded`. A transaction whose payment came through after a settled refusal (`failed`,
  `expired`, `cancelled`) is moved back to `pending` the same way before it is settled, so a late
  transfer does not cost the buyer their order.
- **The order is built from the transaction, not from the cart.** Items, amount, currency and the
  shipping address come from the snapshot taken when the payment started. A cart stays editable
  after `initiate` (another tab, a slow buyer), so the two lists can differ; the order and the stock
  follow what was paid for.
- **The guest cart `secret` is issued once, by the plugin, when the cart is created.** There is no
  rotation and this adapter does not add one: anyone holding a copy can prove that cart until it is
  purchased, which is exactly why it must not travel in a URL, a log line or an analytics event.
  Keep it where the cart lives and send it only in the request body.
- Recurring payments, card tokenisation, marketplace transactions and refunds through the API are not implemented.

## Development

```bash
npm install
npm test     # builds, then runs the suite
```

The suite runs offline against fixtures and a Payload stub: no Tpay account is needed. Certificates for the signature tests are generated at test time with `openssl`, so no private key is checked in.

### Running the demo shop

[`dev/`](dev/README.md) holds a real Payload instance with `@payloadcms/plugin-ecommerce` and this adapter installed, plus a click-through demo shop: a catalogue, a cart, and a checkout with a six digit BLIK field next to a "pay on the Tpay page" button. A side panel shows what each step actually wrote to the database. It is how the behaviour described in this README was measured, and the quickest way to see the adapter work before wiring it into your own shop.

```bash
npm install && npm run build          # the host imports the built ../dist
cd dev
pnpm install
export TPAY_CLIENT_ID=... TPAY_CLIENT_SECRET=... TPAY_MERCHANT_ID=... TPAY_SECURITY_CODE=...
export NEXT_PUBLIC_SERVER_URL=https://<public tunnel to 127.0.0.1:8099>
node --import tsx shop.mts            # then open http://127.0.0.1:8099/
```

Sandbox credentials are enough; the host sets `sandbox: true` itself. The BLIK path needs no tunnel, because it reads the payment state by asking Tpay rather than waiting for a notification; the redirect path does, since Tpay delivers the result as a server to server request that never reaches a local address. `dev/README.md` covers the tunnel, the scripted runs for an accepted and a refused BLIK code, and an instrument check to run before you trust a silent notification endpoint.

The access configuration in `dev/payload.config.ts` is deliberately wide open so scripts can drive the instance without logging in. Do not copy it into a shop; the Configure section above says why.

## Made by Wellmade

Built and maintained by [Wellmade](https://wellmade.online/en), a studio building Payload and headless commerce shops. It came out of running a Payload shop in production that needed the Polish payment methods Stripe does not cover.

Gaps are listed under Known limitations above; issues and pull requests are welcome, and paid work on this package is possible.

## License

MIT - see [LICENSE](./LICENSE). Copyright (c) 2026 Wellmade.
