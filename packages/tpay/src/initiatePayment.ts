import type { PayloadRequest } from 'payload'

import {
  assertCartNotPurchased as coreAssertCartNotPurchased,
  flattenCartItems,
  publicEndpointUrl,
} from '@wellmade-online/payload-ecommerce-core'

import { minorToDecimalString } from './amount.js'
import { TpayClient, type TpayPayer, type TpayTransactionRequest } from './client.js'
import { minorUnitDecimals, TPAY_CURRENCY_DECIMALS } from './currencies.js'
import type { TpayAdapterArgs } from './types.js'

type AnyDoc = Record<string, any>

export const buildPayer = (args: {
  billingAddress?: AnyDoc
  customerEmail: string
}): TpayPayer => {
  const { billingAddress, customerEmail } = args
  const address = billingAddress || {}

  const personName = [address.firstName, address.lastName].filter(Boolean).join(' ').trim()
  const name = personName || String(address.company || '').trim() || customerEmail

  return {
    ...(address.addressLine1 ? { address: String(address.addressLine1) } : {}),
    ...(address.city ? { city: String(address.city) } : {}),
    ...(address.postalCode ? { code: String(address.postalCode) } : {}),
    ...(address.country ? { country: String(address.country).toUpperCase() } : {}),
    email: customerEmail,
    name,
    ...(address.phone ? { phone: String(address.phone) } : {}),
  }
}

export { flattenCartItems } from '@wellmade-online/payload-ecommerce-core'

/**
 * Refuses a cart that has already been paid for (the reason, and why the flag is
 * read from the database, are documented in the shared core, `cart.ts`).
 */
export const assertCartNotPurchased = (args: {
  cart: AnyDoc
  cartsSlug: string
  req: PayloadRequest
}): Promise<void> => coreAssertCartNotPurchased({ ...args, logPrefix: 'Tpay' })

export const initiatePayment =
  (props: TpayAdapterArgs & { client: TpayClient; serverUrl?: string }) =>
  async ({
    cartsSlug,
    data,
    req,
    transactionsSlug,
  }: {
    cartsSlug?: string
    customersSlug?: string
    data: {
      billingAddress: any
      cart: any
      currency: string
      customerEmail: string
      shippingAddress?: any
    }
    req: PayloadRequest
    transactionsSlug: string
  }) => {
    const payload = req.payload
    const { client, lang, payerErrorUrl, payerSuccessUrl, serverUrl } = props
    const notificationUrl =
      props.notificationUrl || publicEndpointUrl({ path: '/payments/tpay/notifications', req, serverUrl })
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

    // Refuse loudly instead of scaling by the wrong power of ten. The gate that
    // compares the amount coming back from Tpay uses the same table, so a
    // currency slipping through here could not be caught later either: both
    // sides would be wrong by exactly the same factor and would agree.
    if (decimals !== TPAY_CURRENCY_DECIMALS) {
      throw new Error(
        `Tpay settles in two decimal currencies only. ${currencyCode} has ${decimals} minor unit decimal places, so sending it would charge an amount wrong by a power of ten. Remove it from the plugin's supportedCurrencies.`,
      )
    }

    if (!cart || !cart.items || cart.items.length === 0) {
      throw new Error('Cart is empty or not provided.')
    }

    if (!customerEmail || typeof customerEmail !== 'string') {
      throw new Error('A valid customer email is required to make a purchase.')
    }

    if (!amount || typeof amount !== 'number' || amount <= 0) {
      throw new Error('A valid amount is required to initiate a payment.')
    }

    if (!notificationUrl) {
      throw new Error(
        'A notification URL is required. Set `notificationUrl` on the adapter or NEXT_PUBLIC_SERVER_URL in the environment.',
      )
    }

    await assertCartNotPurchased({ cart, cartsSlug: carts, req })

    const items = flattenCartItems(cart.items, { req, transactionsSlug })

    // The transaction document is created BEFORE the request to Tpay, so that
    // the notification has something to land on even when writing the Tpay
    // identifier fails. Its identifier travels to Tpay as `hiddenDescription`
    // and comes back in the notification as `tr_crc`.
    const transaction = (await payload.create({
      collection: transactionsSlug,
      data: {
        ...(req.user ? { customer: req.user.id } : { customerEmail }),
        amount,
        billingAddress,
        cart: cart.id,
        currency: currencyCode,
        items,
        paymentMethod: 'tpay',
        status: 'pending',
        tpay: {
          ...(shippingAddress ? { shippingAddress } : {}),
        },
      },
      req,
    })) as AnyDoc

    try {
      const request: TpayTransactionRequest = {
        amount: Number(minorToDecimalString(amount, TPAY_CURRENCY_DECIMALS)),
        callbacks: {
          notification: { url: notificationUrl },
          ...(payerSuccessUrl || payerErrorUrl
            ? {
                payerUrls: {
                  ...(payerErrorUrl ? { error: payerErrorUrl } : {}),
                  ...(payerSuccessUrl ? { success: payerSuccessUrl } : {}),
                },
              }
            : {}),
        },
        currency: currencyCode,
        description: `Order ${String(cart.id)}`,
        hiddenDescription: String(transaction.id),
        lang: lang || 'pl',
        payer: buildPayer({ billingAddress, customerEmail }),
      }

      const tpayTransaction = await client.createTransaction(request)

      if (!tpayTransaction?.transactionId) {
        throw new Error('Tpay did not return a transaction ID.')
      }

      await payload.update({
        id: transaction.id,
        collection: transactionsSlug,
        data: {
          tpay: {
            ...(shippingAddress ? { shippingAddress } : {}),
            paymentUrl: tpayTransaction.transactionPaymentUrl,
            title: tpayTransaction.title,
            transactionId: tpayTransaction.transactionId,
          },
        },
        req,
      })

      return {
        message: 'Payment initiated successfully',
        paymentUrl: tpayTransaction.transactionPaymentUrl,
        title: tpayTransaction.title,
        tpayTransactionID: tpayTransaction.transactionId,
        transactionID: transaction.id,
      }
    } catch (error) {
      // A transaction with no counterpart in Tpay will never be paid. Leaving
      // it in `pending` would litter the panel with entries waiting for a
      // notification that cannot arrive.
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
          msg: `Tpay: could not mark transaction ${String(transaction.id)} as failed`,
        })
      }

      payload.logger.error({ err: error, msg: 'Error initiating payment with Tpay' })

      throw new Error(
        error instanceof Error ? error.message : 'Unknown error initiating payment with Tpay',
      )
    }
  }
