import { randomBytes } from 'node:crypto'

import type { PayloadRequest } from 'payload'

import {
  assertCartNotPurchased,
  flattenCartItems,
  minorToDecimalString,
  minorUnitDecimals,
  TWO_DECIMALS,
} from '@wellmade-online/payload-ecommerce-core'

import type { MollieClient, MolliePaymentRequest } from './client.js'
import { assertModeMatches } from './remote.js'
import type { MollieAdapterArgs } from './types.js'
import { assertPublicHttpUrl, withTransactionID } from './url.js'

type AnyDoc = Record<string, any>

/**
 * The webhook address derived from the shop's public address and its API route
 * (`routes.api` in the Payload config, `/api` when not set). Built per request
 * because the route lives in the running config, not in the adapter options.
 */
export const derivedWebhookUrl = (serverUrl: string | undefined, req: PayloadRequest): string | undefined => {
  if (!serverUrl) {
    return undefined
  }

  const apiRoute = String(req.payload?.config?.routes?.api ?? '/api').replace(/\/+$/, '')
  const route = apiRoute.startsWith('/') ? apiRoute : `/${apiRoute}`

  return `${serverUrl.replace(/\/+$/, '')}${route}/payments/mollie/webhook`
}

export const MOLLIE_DESCRIPTION_MAX = 255

/**
 * The key Mollie deduplicates a create request by: one per transaction
 * document, so a retried request (a timeout, a double submit) returns the
 * payment already created for this transaction instead of a second one.
 *
 * The transaction id alone is not unique enough. Mollie keeps a key for one
 * hour per API key, and the same id comes back in another database on the
 * same key: a staging copy, a second shop, a database recreated in
 * development. Measured in test mode on 2026-12-18: a fresh database's
 * transaction 1 reused the key of the previous database's transaction 1, and
 * Mollie refused the payment with HTTP 400 ("idempotency key that you used
 * before with different parameters"). A random part generated once per
 * transaction keeps the key stable for retries of that transaction and
 * distinct everywhere else.
 */
export const idempotencyKeyFor = (transactionID: number | string, nonce: string): string =>
  `payload-transaction-${String(transactionID)}-${nonce}`

export const initiatePayment =
  (props: MollieAdapterArgs & { client: MollieClient; serverUrl?: string }) =>
  async ({
    cartsSlug,
    data,
    req,
    transactionsSlug,
  }: {
    cartsSlug?: string
    customersSlug?: string
    data: {
      billingAddress?: any
      cart: any
      currency: string
      customerEmail: string
      shippingAddress?: any
    }
    req: PayloadRequest
    transactionsSlug: string
  }) => {
    const payload = req.payload
    const { cancelUrl, client, description, locale, method, redirectUrl, serverUrl, webhookUrl } = props
    // The plugin hands `cartsSlug` to `confirmOrder` but not here, so the
    // adapter option is what a renamed collection travels through.
    const carts = cartsSlug || props.cartsSlug || 'carts'

    const { billingAddress, cart, currency, customerEmail, shippingAddress } = data
    const amount = cart?.subtotal

    if (!currency) {
      throw new Error('Currency is required.')
    }

    const currencyCode = String(currency).toUpperCase()
    const decimals = minorUnitDecimals(currencyCode)

    // The amount goes to Mollie as a decimal string built from minor units.
    // A currency whose minor unit is not a hundredth would be sent wrong by a
    // power of ten, and the comparison on the way back uses the same table, so
    // it could not catch the mistake either. Refuse it here, loudly.
    if (decimals !== TWO_DECIMALS) {
      throw new Error(
        `This Mollie adapter settles in two decimal currencies only. ${currencyCode} has ${decimals} minor unit decimal places, so sending it would charge an amount wrong by a power of ten. Remove it from the plugin's supportedCurrencies.`,
      )
    }

    if (!cart || !cart.items || cart.items.length === 0) {
      throw new Error('Cart is empty or not provided.')
    }

    if (!customerEmail || typeof customerEmail !== 'string') {
      throw new Error('A valid customer email is required to make a purchase.')
    }

    if (!amount || typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0) {
      throw new Error('A valid amount is required to initiate a payment.')
    }

    const webhook = assertPublicHttpUrl(
      webhookUrl ?? derivedWebhookUrl(serverUrl, req),
      'set `webhookUrl` on the adapter or NEXT_PUBLIC_SERVER_URL in the environment',
    )

    if (!redirectUrl) {
      throw new Error('Mollie needs a return address: set `redirectUrl` on the adapter.')
    }

    let redirectBase: URL

    try {
      redirectBase = new URL(redirectUrl)
    } catch {
      throw new Error('`redirectUrl` is not an absolute URL.')
    }

    await assertCartNotPurchased({ cart, cartsSlug: carts, logPrefix: 'Mollie', req })

    const items = flattenCartItems(cart.items)

    // The transaction document exists BEFORE the request to Mollie, so its id
    // can travel in the payment's metadata and in the return address, and the
    // webhook has something to land on even if writing the Mollie payment id
    // back fails.
    const transaction = (await payload.create({
      collection: transactionsSlug,
      data: {
        ...(req.user ? { customer: req.user.id } : { customerEmail }),
        amount,
        ...(billingAddress ? { billingAddress } : {}),
        cart: cart.id,
        currency: currencyCode,
        items,
        mollie: {
          ...(shippingAddress ? { shippingAddress } : {}),
        },
        paymentMethod: 'mollie',
        status: 'pending',
      },
      req,
    })) as AnyDoc

    try {
      const text = description
        ? description({ cartID: cart.id, transactionID: transaction.id })
        : `Order ${String(cart.id)}`

      const request: MolliePaymentRequest = {
        amount: { currency: currencyCode, value: minorToDecimalString(amount, TWO_DECIMALS) },
        ...(cancelUrl ? { cancelUrl } : {}),
        description: String(text).slice(0, MOLLIE_DESCRIPTION_MAX),
        ...(locale ? { locale } : {}),
        metadata: { transactionID: transaction.id },
        ...(method ? { method } : {}),
        redirectUrl: withTransactionID(redirectBase.toString(), transaction.id),
        webhookUrl: webhook,
      }

      const payment = await client.createPayment(request, {
        idempotencyKey: idempotencyKeyFor(transaction.id, randomBytes(8).toString('hex')),
      })

      if (!payment?.id || !payment._links?.checkout?.href) {
        throw new Error('Mollie did not return a payment ID and a checkout address.')
      }

      assertModeMatches(payment, client.mode)

      await payload.update({
        id: transaction.id,
        collection: transactionsSlug,
        data: {
          mollie: {
            ...(shippingAddress ? { shippingAddress } : {}),
            checkoutUrl: payment._links.checkout.href,
            mode: payment.mode,
            paymentId: payment.id,
          },
        },
        req,
      })

      return {
        message: 'Payment initiated successfully',
        molliePaymentID: payment.id,
        paymentUrl: payment._links.checkout.href,
        transactionID: transaction.id,
      }
    } catch (error) {
      // A transaction with no payment behind it at Mollie will never be paid.
      // Leaving it `pending` would litter the panel with entries waiting for a
      // webhook that cannot come.
      try {
        await payload.update({
          id: transaction.id,
          collection: transactionsSlug,
          data: { status: 'failed' },
          req,
        })
      } catch (updateError) {
        payload.logger.error({
          err: updateError,
          msg: `Mollie: could not mark transaction ${String(transaction.id)} as failed`,
        })
      }

      payload.logger.error({ err: error, msg: 'Error initiating payment with Mollie' })

      throw new Error(error instanceof Error ? error.message : 'Unknown error initiating payment with Mollie')
    }
  }
