import type { PayloadRequest } from 'payload'

import {
  AdapterError,
  assertTransactionAccess,
  confirmWithPlugin,
  markTransactionStatus,
  notYours,
  type PluginFinalizeOrder,
} from '@wellmade-online/payload-ecommerce-core'

import type { MollieClient } from './client.js'
import {
  assertModeMatches,
  assertPaymentMatchesTransaction,
  isFullyReturned,
  MOLLIE_FINAL_UNPAID,
  MOLLIE_PAID,
} from './remote.js'
import type { MollieAdapterArgs } from './types.js'

type AnyDoc = Record<string, any>

/**
 * The buyer's return (`POST /api/payments/mollie/confirm-order`).
 *
 * The plugin (3.90.0 and later) settles the order itself through the
 * `finalizeOrder` callback it passes here; this adapter's part is to prove the
 * payment first, by asking Mollie about the payment recorded on the
 * transaction. The return address itself proves nothing: anyone can open it.
 */
export const confirmOrder =
  (props: MollieAdapterArgs & { client: MollieClient }) =>
  async ({
    cartsSlug = props.cartsSlug ?? 'carts',
    data,
    finalizeOrder,
    req,
    transactionsSlug = props.transactionsSlug ?? 'transactions',
  }: {
    cartsSlug?: string
    customersSlug?: string
    data: { [key: string]: any; customerEmail?: string }
    finalizeOrder?: PluginFinalizeOrder
    ordersSlug?: string
    req: PayloadRequest
    transactionsSlug?: string
  }) => {
    const payload = req.payload
    const { client } = props

    const transactionID = data.transactionID
    const molliePaymentID = data.molliePaymentID

    if (!transactionID && !molliePaymentID) {
      throw new AdapterError('Either transactionID or molliePaymentID is required to confirm an order.')
    }

    try {
      const results = await payload.find({
        collection: transactionsSlug,
        depth: 0,
        limit: 1,
        overrideAccess: true,
        req,
        where: transactionID
          ? { id: { equals: transactionID } }
          : { 'mollie.paymentId': { equals: molliePaymentID } },
      })

      const transaction = results.docs[0] as AnyDoc | undefined

      // The same answer for a transaction that does not exist and for one that
      // is somebody else's, so the endpoint cannot be walked to learn which
      // identifiers exist.
      if (!transaction || transaction.paymentMethod !== 'mollie') {
        throw notYours()
      }

      await assertTransactionAccess({ cartsSlug, logPrefix: 'Mollie', req, secret: data.secret, transaction })

      return await confirmWithPlugin({
        data,
        finalizeOrder,
        group: 'mollie',
        req,
        transaction,
        transactionsSlug,
        verifyPaid: async () => {
          // The Mollie payment id comes from the transaction document only.
          // One supplied in the request merely finds the document; as proof it
          // would let a buyer present their own cheap payment for an expensive
          // transaction.
          const paymentId = transaction.mollie?.paymentId

          if (!paymentId) {
            throw new Error('The transaction has no Mollie payment ID to verify against.')
          }

          const payment = await client.getPayment(String(paymentId))

          assertModeMatches(payment, client.mode)

          const status = String(payment.status ?? 'unknown')

          if (status !== MOLLIE_PAID) {
            const finalStatus = MOLLIE_FINAL_UNPAID[status]

            // A payment still in progress stays `pending`: the buyer may yet
            // finish it on Mollie's page or the bank may still confirm it.
            if (finalStatus) {
              await markTransactionStatus({ req, status: finalStatus, transaction, transactionsSlug })
            }

            throw new Error(`Payment is not completed yet (Mollie status: ${status}).`)
          }

          if (isFullyReturned(payment)) {
            // Paid, and every unit of it already went back (refund or
            // chargeback). There is nothing to sell against any more.
            await markTransactionStatus({ req, status: 'refunded', transaction, transactionsSlug })

            throw new AdapterError('This payment was refunded.', 409)
          }

          assertPaymentMatchesTransaction({ payment, transaction })
        },
      })
    } catch (error) {
      payload.logger.error({ err: error, msg: 'Error confirming order with Mollie' })

      // A refusal decided here keeps its status code; anything else is
      // flattened to a plain message so that API details stay in the log. The
      // plugin answers every error from here with the same 500 either way.
      if (error instanceof AdapterError) {
        throw error
      }

      throw new Error(error instanceof Error ? error.message : 'Unknown error confirming an order with Mollie')
    }
  }
