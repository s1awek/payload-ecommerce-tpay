import type { PaymentAdapterArgs, PaymentAdapterClientArgs } from '@payloadcms/plugin-ecommerce/types'

export type MollieAdapterArgs = {
  /**
   * Overrides the Mollie API address (`https://api.mollie.com/v2`). Meant for
   * tests against a local fake of the API. Whoever answers at this address
   * decides whether a payment counts as made, so never point it at anything you
   * do not run yourself.
   */
  apiBaseUrl?: string
  /**
   * Organisation API key from the Mollie dashboard (Developers > API keys):
   * `test_...` or `live_...`. The prefix decides the mode; nothing else has to
   * be switched. Defaults to `process.env.MOLLIE_API_KEY`.
   */
  apiKey?: string
  /**
   * Where Mollie sends the buyer who cancels on the payment page. Without it
   * Mollie sends them to `redirectUrl`, which is fine: the return page asks
   * the shop for the status either way.
   */
  cancelUrl?: string
  /**
   * Slug of the carts collection. The plugin passes its slugs to
   * `confirmOrder` but not to `initiatePayment` or to the adapter's own
   * endpoints (webhook, status), which settle orders too, so a shop that
   * renamed a collection has to name it here. Defaults to `'carts'`.
   */
  cartsSlug?: string
  /**
   * Text Mollie shows the buyer and puts on the bank statement, at most 255
   * characters (longer text is cut here, Mollie would cut it silently).
   * Defaults to `Order <cart id>`.
   */
  description?: (args: { cartID: number | string; transactionID: number | string }) => string
  /** Language of the Mollie payment page, e.g. `pl_PL`, `en_US`, `nl_NL`. Mollie picks one when omitted. */
  locale?: string
  /**
   * Payment method(s) to offer, e.g. `'blik'` or `['blik', 'przelewy24']`.
   * Omitted, Mollie's page lets the buyer choose among every method enabled on
   * the profile for the currency.
   */
  method?: string | string[]
  /** Slug of the orders collection (see `cartsSlug`). Defaults to `'orders'`. */
  ordersSlug?: string
  /** Slug of the products collection, whose stock a settlement takes (see `cartsSlug`). Defaults to `'products'`. */
  productsSlug?: string
  /**
   * The shop page Mollie sends the buyer back to after paying (or failing to).
   * The adapter appends `transactionID=<id>` to it, so the page knows which
   * payment to confirm. Required: Mollie refuses a payment without it.
   */
  redirectUrl?: string
  /**
   * How long the webhook waits, in milliseconds, for a settlement another
   * request has started on the same transaction (typically the plugin's
   * `confirm-order` for the buyer's return). When it has not finished by then,
   * the webhook answers with an error so that Mollie calls it again.
   * Defaults to 5000, which keeps a webhook call inside Mollie's 15 second
   * limit together with `webhookTimeoutMs`.
   */
  settlementWaitTimeoutMs?: number
  /**
   * Ceiling on a single request to the Mollie API from `initiate` and
   * `confirm-order`, in milliseconds. Defaults to 15000; `0` turns it off.
   */
  timeoutMs?: number
  /** Slug of the transactions collection (see `cartsSlug`). Defaults to `'transactions'`. */
  transactionsSlug?: string
  /** Slug of the variants collection, whose stock a settlement takes (see `cartsSlug`). Defaults to `'variants'`. */
  variantsSlug?: string
  /**
   * Ceiling on the request the webhook makes to Mollie to read the payment, in
   * milliseconds. Defaults to 8000. Mollie gives a webhook call 15 seconds;
   * an answer after that counts as a failure and is retried.
   */
  webhookTimeoutMs?: number
  /**
   * Absolute public URL Mollie reports payment changes to. Usually
   * `https://your-shop.example/api/payments/mollie/webhook`. Built by default,
   * per request, from `process.env.NEXT_PUBLIC_SERVER_URL` (or
   * `process.env.PAYLOAD_PUBLIC_SERVER_URL`) and the shop's API route
   * (`routes.api`, `/api` by default). Mollie cannot reach `localhost`
   * or a private address, so the adapter refuses those up front.
   */
  webhookUrl?: string
} & PaymentAdapterArgs

export type MollieAdapterClientArgs = PaymentAdapterClientArgs
