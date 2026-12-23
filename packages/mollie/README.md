# @wellmade-online/payload-ecommerce-mollie

Mollie payment adapter for [`@payloadcms/plugin-ecommerce`](https://payloadcms.com). Gives a Payload CMS 3 shop the payment methods of a [Mollie](https://www.mollie.com) account (cards, BLIK, Przelewy24, iDEAL, Bancontact, PayPal, bank transfer and [more](#payment-methods)) through Mollie's hosted checkout.

Mollie is a trademark of Mollie B.V. This is a community package, not an official Mollie product, and it is not affiliated with or endorsed by Mollie B.V.

Written for the plugin's official `PaymentAdapter` contract, so it plugs in exactly where the built-in Stripe adapter would.

*Dokumentacja po polsku: [docs/README.pl.md](./docs/README.pl.md).*

## Payment methods

Mollie's page shows the buyer every method your Mollie account has switched on for the currency and the amount. A method is switched on in the Mollie dashboard; nothing changes in the shop. The buyer pays on Mollie's page, and the adapter reads only the status, the amount and the currency of the payment, the same way for every method.

| | Methods |
| --- | --- |
| Paid end to end in Mollie's test mode | cards, BLIK, Przelewy24, iDEAL (with Wero), Bancontact, PayPal, SEPA bank transfer, EPS, KBC/CBC, Belfius, Pay by Bank, TWINT, Swish, MB WAY, Multibanco |
| The same flow, not yet paid by us | Apple Pay, Google Pay, MyBank, Satispay, gift cards |
| Not supported yet | Klarna, Billie, Riverty, Billink and vouchers: Mollie accepts them only with the order lines, which this adapter does not send. With Klarna switched on, Mollie's page leaves it out and the other methods work |

- **The currency decides.** A shop charging PLN gets cards, BLIK and Przelewy24; iDEAL, Bancontact and most of the others need EUR, TWINT needs CHF and Swish SEK. The package exports `PLN` and `EUR`; any other currency with two decimal places goes into the plugin's `supportedCurrencies` as `{ code: 'CHF', decimals: 2, label: 'Swiss franc', symbol: 'CHF' }`.
- **PayPal.** Mollie's test page did not list it among the methods; the payment went through with `method: 'paypal'` set on the adapter. If your buyers do not see it, check first that a PayPal Business account is [connected in the Mollie dashboard](https://help.mollie.com/hc/en-us/articles/213856625-How-do-I-activate-PayPal-and-link-it-to-my-Mollie-account-).
- **A bank transfer takes days.** The payment stays open at Mollie for two weeks and the transaction stays `pending`; the order is created when the money arrives. A buyer who returns before that should read on the return page that the shop is waiting for the transfer.
- **Test mode starts with a default set.** As long as no method has ever been switched on for the website profile, a test key shows Mollie's most popular ones. The first method you switch on replaces that set, so switch on every method you want to test.

## Requirements

- Payload CMS and `@payloadcms/plugin-ecommerce` 3.90 or newer, 3.x
- Node 20.9 or newer
- A Mollie account with an API key: `test_...` for test mode, `live_...` for real payments (Mollie dashboard: Developers > API keys)

Tested against Payload and `@payloadcms/plugin-ecommerce` 3.90.0, 3.96.0 and 3.97.0. The plugin pins `payload` to an exact version in its own peer dependencies, so the two always move together; this package accepts the 3.x line from 3.90.0 and does not claim compatibility with 4.x. 3.90.0 is where the plugin took over settling the order through the `finalizeOrder` callback, which this adapter relies on.

## Install

```bash
npm install @wellmade-online/payload-ecommerce-mollie
```

## Configure

Server side, in your Payload config:

```ts
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { EUR, mollieAdapter, PLN } from '@wellmade-online/payload-ecommerce-mollie'

export default buildConfig({
  plugins: [
    ecommercePlugin({
      currencies: {
        defaultCurrency: 'PLN',
        supportedCurrencies: [PLN, EUR],
      },
      payments: {
        paymentMethods: [
          mollieAdapter({
            // falls back to MOLLIE_API_KEY
            apiKey: process.env.MOLLIE_API_KEY,
            // where Mollie sends the buyer after paying; the adapter adds ?transactionID=...
            redirectUrl: 'https://your-shop.example/checkout/return',
          }),
        ],
      },
    }),
  ],
})
```

**Leave the plugin's `access` configuration alone unless you know what each function guards.** The plugin gives `orders` and `transactions` `create: isAdmin`; a shop whose `isAdmin` answers "any logged in user" lets any customer create an order with a plain `POST /api/orders` without paying, and nothing in a payment adapter can defend against that. Keep the plugin defaults, or write access functions that check a role.

Client side, wherever you configure the storefront:

```ts
import { mollieAdapterClient } from '@wellmade-online/payload-ecommerce-mollie'

const paymentMethods = [mollieAdapterClient({ label: 'Card, BLIK, Przelewy24' })]
```

### Adapter options

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `apiKey` | `string` | `MOLLIE_API_KEY` | Mollie API key. The prefix decides the mode: `test_` or `live_`. Anything else (an organization access token, a typo) stops the shop at startup. |
| `redirectUrl` | `string` | none, **required** | Where Mollie returns the buyer, paid or not. The adapter appends `transactionID=<id>`, keeping any query you put there. May be a local address while developing: only the buyer's browser follows it. |
| `cancelUrl` | `string` | none | Where Mollie sends a buyer who cancels on its page. Without it Mollie uses `redirectUrl`. |
| `webhookUrl` | `string` | `NEXT_PUBLIC_SERVER_URL` (or `PAYLOAD_PUBLIC_SERVER_URL`) + the Next.js `basePath`, if any + the API route (`routes.api`, `/api` by default) + `/payments/mollie/webhook` | Public address Mollie reports payment changes to. See [Webhook address](#webhook-address). |
| `description` | `({ cartID, transactionID }) => string` | `Order <cartID>` | Text the buyer sees on Mollie's page and on the statement. Cut to Mollie's 255 characters. |
| `locale` | `string` | Mollie's choice from the browser | Language of Mollie's page, e.g. `pl_PL`, `en_US`. |
| `method` | `string \| string[]` | none (Mollie shows every method the account has) | Restricts the methods on Mollie's page, e.g. `['blik', 'przelewy24']`. |
| `timeoutMs` | `number` | `15000` | Ceiling on a request to the Mollie API made for the buyer (creating a payment, confirming an order). `0` turns it off. |
| `webhookTimeoutMs` | `number` | `8000` | Ceiling on the request the webhook makes to Mollie. Kept short because Mollie gives a webhook call 15 seconds in total. |
| `settlementWaitTimeoutMs` | `number` | `5000` | How long the webhook waits for a settlement the buyer's return has already started. Past it the webhook answers an error and Mollie calls again. |
| `cartsSlug` | `string` | `'carts'` | Slug of the carts collection. Set it if you renamed the collection: the plugin passes its own slug to `confirmOrder` but not to `initiatePayment` or to the adapter's own endpoints. |
| `ordersSlug`, `productsSlug`, `transactionsSlug`, `variantsSlug` | `string` | `'orders'`, `'products'`, `'transactions'`, `'variants'` | Slugs of the other collections settlement writes to. Set them if you renamed any, for the same reason. |
| `apiBaseUrl` | `string` | `https://api.mollie.com/v2` | Replaces the API address. Meant for tests against a local fake of the API; whoever answers at this address decides whether a payment counts as made, so never point it at anything you do not run yourself. |
| `label` | `string` | `'Mollie'` | Readable name of the payment method. |
| `groupOverrides` | `object` | none | Overrides for the field group the adapter contributes to `transactions`. |

### Schema change

The adapter contributes a `mollie` field group to the plugin's `transactions` collection: `paymentId` (indexed), `mode`, `checkoutUrl` and `shippingAddress`, all read-only in the admin panel. Adding the adapter therefore changes your database schema: run your usual Payload migration step (`payload migrate:create` then `payload migrate`, or a dev push) after installing it.

### Database transactions

Settling a payment is five writes: claim the transaction, create the order, mark the cart as purchased, take the stock, close the transaction. Exactly once does not depend on a database transaction around them: the claim is a single conditional write (`pending` to `processing`, only if nothing claimed it first), the same one the plugin uses, so a second path that arrives in the meantime waits for the first one's order instead of writing its own. A database transaction adds all or nothing: the adapter opens one whenever the database adapter offers it.

**On SQLite, leave transactions off, which is the default.** With `transactionOptions` set, the plugin's `confirm-order` holds an immediate write transaction while the adapter asks the payment provider about the payment, and a webhook arriving in that window fails with `SQLITE_BUSY`. This was measured with the Tpay package from the same family, which shares the settlement code; nothing was written half way, but every overlap turns into an error.

The cost of running without a database transaction: a failure halfway through settlement (the database going away after the claim, or a product deleted between checkout and payment) leaves the transaction in `processing`, which no path settles again. Mollie's webhook retries and the buyer's return both end in an error, and the payment needs a person to finish it. Look for an order linked to that transaction first: after a deleted product the order is already there, unfinished (the cart not marked, the stock not taken), and creating another one would double it. Create an order only when there is none. The plugin's own settlement behaves the same. Measured once on SQLite with an induced database failure (acceptance run, December 2026). Watch for transactions that stay in `processing` for more than a few minutes; on Postgres, turn transactions on.

### Environment variables

| Variable | Meaning |
|---|---|
| `MOLLIE_API_KEY` | API key, `test_...` or `live_...` |
| `NEXT_PUBLIC_SERVER_URL` | The shop's public address; the webhook address is derived from it when `webhookUrl` is not set. `PAYLOAD_PUBLIC_SERVER_URL` is read when it is empty. |

### Timeouts

Every request to the Mollie API carries a deadline: 15 seconds for requests made while a buyer waits, 8 seconds for the one the webhook makes. Mollie counts a webhook call as failed after 15 seconds, so the webhook's own read (8 s) plus the longest wait for a settlement already in progress (5 s) stays inside that. A provider that accepts a connection and then goes quiet would otherwise hold a checkout request open for as long as your host allows.

### Webhook address

The adapter mounts:

```
POST /api/payments/mollie/webhook
```

and sends its full address with every payment it creates, so nothing has to be set in the Mollie dashboard. It has to be reachable from the public internet. Mollie refuses a `localhost` webhook outright and simply never reaches a private one, which is worse: payments start and their results never arrive. So the adapter refuses to start a payment when the webhook address is missing, or points at `localhost`, a `.local` name or a private, loopback or link-local IP, with a message naming the setting to fix. While developing, use a tunnel (for example `cloudflared tunnel --url http://127.0.0.1:3000`) and set `NEXT_PUBLIC_SERVER_URL` to its address.

The check happens when a payment starts, not at startup, so `payload generate:types` and similar commands run fine with a local `NEXT_PUBLIC_SERVER_URL`.

### Test mode and live mode

The key decides: a `test_` key creates test payments, a `live_` key real ones. Nothing else has to be switched. Every payment Mollie reports carries its mode, and a payment whose mode is not the key's mode never completes an order, in either direction. With an ordinary key Mollie does not return the other mode's payments at all; the check is a second lock against a proxied or faked API answer.

In test mode Mollie's page lets you choose the outcome (paid, failed, canceled, expired) after picking a method; for cards it first asks for one of Mollie's test card numbers, which the page lists, and for Przelewy24 for the buyer's e-mail. Three things measured there are worth knowing before you build the return page:

- **Without a fixed `method`, an unpaid outcome is not final.** Choosing failed, canceled or expired sends the buyer back to Mollie's method list, and the payment stays `open`: they can still pay another way. Only a payment created for one method (`method: 'blik'`, say) ends there and sends the buyer back to the shop.
- **"Previous page" on Mollie's method list returns the buyer to `redirectUrl`, usually with the payment canceled.** Mollie canceled it in all six tries of our last acceptance run (December 2026); after a refused attempt it stayed `open` until it is paid or lapses. The return page has to handle both: a payment that has ended and one still pending. Either way the cart stays usable and the buyer can start a new payment.
- **An expired payment does not bring the buyer back at all.** Mollie keeps them on its own page; only the webhook reports it.

## How a payment runs

1. The storefront calls `POST /api/payments/mollie/initiate` (with `cartID`, `customerEmail` and, for a guest cart, the cart `secret`). The adapter writes a `pending` transaction, creates the payment at Mollie and returns `paymentUrl`, `transactionID` and `molliePaymentID`.
2. The storefront redirects the buyer to `paymentUrl`.
3. Mollie calls the webhook with the payment's id. The adapter reads the payment from the Mollie API and, if it is paid for the right amount, settles the order: one order, the stock taken, the cart marked as purchased.
4. Mollie sends the buyer to `redirectUrl?transactionID=...`, and the storefront calls `POST /api/payments/mollie/confirm-order` with that `transactionID`, **the `cartID`**, and the cart `secret` for a guest cart. The plugin's handler refuses a request without `cartID` before the adapter is reached, and the adapter checks the `secret` (or the logged in owner) against the transaction being confirmed.

Steps 3 and 4 both finish the order, whichever arrives first, and neither creates a second one or takes the stock twice. That matters because the browser may never come back: the buyer can pay and close the tab.

If the buyer is back before Mollie has the payment as paid, `confirm-order` answers HTTP 500 (the plugin answers every refusal that way). `POST /api/payments/mollie/status` with `transactionID` (and `secret` for a guest cart) tells the checkout where things stand without settling anything: it answers `status`, and `orderID` once there is an order, from the database only. With database transactions on (Postgres), the plugin rolls back what a refused `confirm-order` wrote, so a failed, canceled or expired payment reads `pending` there until Mollie's webhook records its end.

Measured against Mollie's test mode with a real Payload 3.96.0 instance, SQLite and Mollie's own webhook over a public tunnel: card, BLIK and Przelewy24 payments, webhook first and return first, canceled, failed and expired. Every paid payment ended with one order and the stock taken from 5 to 4 once. The table, with the exact answers, is in `docs/mollie-e2e.md` of the source repository.

### Statuses

| Mollie status | Transaction | Order |
|---|---|---|
| `open`, `pending`, `authorized` | stays `pending` | none yet |
| `paid` | `succeeded` | created once |
| `paid`, fully refunded or charged back | `refunded` | kept as it is |
| `canceled` | `cancelled` | none |
| `expired` | `expired` | none |
| `failed` | `failed` | none |

A transaction closed as `failed`, `cancelled` or `expired` that Mollie later reports as paid is reopened and settled: money taken is never left without an order. A `succeeded` transaction only ever moves to `refunded`.

## What the adapter refuses to accept

The webhook is a public URL, so everything about it assumes someone will try to fake a payment.

- **The webhook body is a hint, not a proof.** Mollie's webhook carries one field, `id=tr_...`, and no signature. The adapter uses it only to know which payment to ask about, and reads the status, amount, currency and mode from the Mollie API with the shop's own key. A stranger can make the endpoint ask Mollie about an id, and that is all: an id this key cannot read, or one that matches no transaction, is answered 200 with no effect.
- **Payment state comes from the Mollie API, never from the browser.** The return address is client side and anyone can open it by hand, so `confirm-order` asks Mollie what happened.
- **The proof of payment has to be about this transaction.** `confirm-order` asks Mollie about the payment id stored on the transaction, never about one supplied in the request, and `paid` only counts if Mollie reports the same amount and currency as the transaction. Otherwise a buyer could pay a cheap payment and present it as proof for an expensive transaction. A mismatch is refused, logged, and the webhook is acknowledged (asking again would read the same answer).
- **Nobody confirms a transaction they cannot prove is theirs.** `confirm-order` requires the logged in owner of the transaction or the cart `secret`. An identifier that matches nothing gets the same answer as one that belongs to somebody else (from `confirm-order` the plugin's generic HTTP 500 `Error confirming order.`, which the plugin gives every adapter refusal; from the status endpoint HTTP 403), so neither endpoint can be walked to learn which transactions exist.
- **The same products in a cart are paid for once.** A buyer who paid and never came back to the shop still has the paid products in the cart, and starting another payment for them is refused. The plugin keeps using the same cart, with `purchasedAt` set, after every purchase, so the flag alone does not decide: a product added to the cart after the purchase can be paid for, one that was there when it was paid for cannot, also when its quantity was raised later. The buyer has to remove it and add it again. Call `clearCart()` once `confirm-order` has answered, as Payload's own template does, so this only meets buyers who never came back. When an item was added is read from the row id Payload generates (an ObjectId, which carries the time); if your shop writes cart row ids of its own, every item counts as already paid for once `purchasedAt` is set. Payments started before that moment are not withdrawn: a buyer with two payment pages open can pay both. Each payment then gets its own order and takes stock, because money taken is never left without an order, and returning the surplus is up to you.
- **The key stays on the server.** Errors from the Mollie API are reduced to Mollie's own message and HTTP status before they reach a log line or a response; the key and the API address are never in them.

## Amounts

Payload stores money in minor units (integer cents), Mollie takes and returns a decimal string with exactly two places (`"19.99"`). Both directions are string shuffling only, nothing divided or multiplied, so no rounding drift is possible.

**Two decimal currencies only.** A currency whose minor unit is not a hundredth (JPY has none, KWD has three) is refused when a payment starts, with a message telling you to take it out of the plugin's `supportedCurrencies`, rather than charged wrong by a power of ten. The package exports `PLN` and `EUR` currency definitions.

## Known limitations

- **Stock can go below zero.** Settlement takes stock the way the plugin does, with a plain decrement: nothing refuses a payment because the shelf emptied between checkout and payment.
- **The webhook waits for the other path, and that wait has a ceiling.** When the buyer's `confirm-order` has claimed the transaction, the webhook waits up to `settlementWaitTimeoutMs` (5 seconds) for its order, then answers an error and Mollie calls again later. A shop whose settlement routinely takes longer should raise it, keeping the total under Mollie's 15 seconds.
- **A refund changes the transaction, not the order.** A payment refunded or charged back in full sets the transaction to `refunded` and leaves the order as it was. A refund first waits at Mollie as `pending`, and the transaction follows once Mollie reports the money as returned. Partial refunds change nothing. Refunds themselves are made in the Mollie dashboard; this package does not create them.
- **The claim on a transaction bypasses collection hooks**, exactly as the plugin's own claim does: hooks on `transactions` see the final update to `succeeded`, not the move to `processing`.
- **The order is built from the transaction, not from the cart.** Items, amount, currency and the shipping address come from the snapshot taken when the payment started.
- **Not implemented:** order lines, and with them Klarna, Billie, Riverty, Billink and vouchers (see [Payment methods](#payment-methods)), the Orders API, manual capture (an `authorized` payment stays `pending`), recurring payments and mandates, Mollie Connect and organization access tokens, the signed "next generation" webhooks, and refunds through the API.

## Development

```bash
npm install
npm test     # builds, then runs the suite
```

The suite runs offline against an in-memory fake of the Mollie API, a Payload stub and the plugin's real `confirm-order` handler: no Mollie account is needed. [`dev/`](dev/README.md) holds a real Payload instance with the plugin and this adapter, and the script that drove Mollie's hosted test checkout for the measurements above.

## Made by Wellmade

Built and maintained by [Wellmade](https://wellmade.online/en), a studio building Payload and headless commerce shops. A sibling package covers Tpay: [`@wellmade-online/payload-ecommerce-tpay`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay).

Gaps are listed under Known limitations above; issues and pull requests are welcome, and paid work on this package is possible.

## License

MIT - see [LICENSE](./LICENSE). Copyright (c) 2026 Wellmade.
