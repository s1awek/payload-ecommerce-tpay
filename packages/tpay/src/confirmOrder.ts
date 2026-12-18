import type { PayloadRequest } from 'payload'

import {
  AdapterError,
  confirmWithPlugin,
  markTransactionStatus,
  type PluginFinalizeOrder,
} from '@wellmade-online/payload-ecommerce-core'

import { assertTransactionAccess, BlikError } from './blik.js'
import type { TpayClient } from './client.js'
import { assertRemoteMatchesTransaction } from './remote.js'
import type { TpayAdapterArgs } from './types.js'

type AnyDoc = Record<string, any>

/**
 * Transaction status the Tpay API returns for a settled payment.
 * Source: the official SDK example (`examples/TransactionsApi/CardGate.php`).
 */
export const TPAY_STATUS_PAID = 'correct'

/**
 * Statuses after which the payment will no longer go through. Any other one
 * (including `pending`) we treat as "still in progress" and leave the
 * transaction alone.
 */
export const TPAY_FAILED_STATUSES = new Set(['declined', 'error', 'expired', 'rejected'])

/**
 * The buyer's return (`POST /api/payments/tpay/confirm-order`).
 *
 * From plugin-ecommerce 3.90.0 the plugin settles the order itself, through the
 * `finalizeOrder` callback it passes here: this adapter verifies the payment
 * with the Tpay API and hands the plugin the order data. The shared core
 * (`confirmWithPlugin`) holds that sequence; this file holds what is Tpay's:
 * finding the transaction, asking Tpay, and reading Tpay's statuses.
 */
export const confirmOrder =
  (props: TpayAdapterArgs & { client: TpayClient }) =>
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
    const tpayTransactionID = data.tpayTransactionID

    if (!transactionID && !tpayTransactionID) {
      throw new Error('Either transactionID or tpayTransactionID is required to confirm an order.')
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
          : { 'tpay.transactionId': { equals: tpayTransactionID } },
      })

      const transaction = results.docs[0] as AnyDoc | undefined

      if (!transaction) {
        // The same answer `assertTransactionAccess` gives below, word for word.
        // Transaction identifiers are consecutive integers, so two different
        // messages would turn this endpoint into an oracle telling a stranger
        // which identifiers exist.
        throw new BlikError('You are not allowed to access this payment.', 403)
      }

      // The local `find` bypasses Payload's access control, and transaction
      // identifiers are consecutive numbers. Without this gate anyone who got
      // past the plugin's checks with their own cart could confirm other
      // people's transactions and collect their `orderID` and `accessToken`.
      await assertTransactionAccess({ cartsSlug, req, secret: data.secret, transaction })

      return await confirmWithPlugin({
        data,
        finalizeOrder,
        group: 'tpay',
        req,
        transaction,
        transactionsSlug,
        verifyPaid: async () => {
          // We take the Tpay identifier EXCLUSIVELY from the transaction
          // document. The one in the request body only serves to find the
          // document; were it proof, a buyer could substitute the identifier of
          // their own cheap transaction for an expensive one.
          const remoteID = transaction.tpay?.transactionId

          if (!remoteID) {
            throw new Error('The transaction has no Tpay transaction ID to verify against.')
          }

          // The payment state comes from the Tpay API, never from what the
          // browser brought with it: the return URL can be opened by hand.
          const remote = await client.getTransaction(String(remoteID))

          if (remote?.status !== TPAY_STATUS_PAID) {
            // A payment in progress stays `pending`: the buyer may still finish
            // the transfer. We go down to `failed` only on a settled refusal.
            if (TPAY_FAILED_STATUSES.has(String(remote?.status))) {
              await markTransactionStatus({ req, status: 'failed', transaction, transactionsSlug })
            }

            throw new Error(
              `Payment is not completed yet (Tpay status: ${String(remote?.status ?? 'unknown')}).`,
            )
          }

          // `correct` means "some transaction was paid". It has to be the same
          // amount and currency as our document.
          assertRemoteMatchesTransaction({ remote, transaction })
        },
      })
    } catch (error) {
      payload.logger.error({ err: error, msg: 'Error confirming order with Tpay' })

      // A refusal already decided here keeps its status code; anything else is
      // flattened to a plain error so that Tpay API paths and status codes stay
      // in the log rather than travelling to the browser. The plugin answers
      // every error from here with the same 500 either way.
      if (error instanceof AdapterError) {
        throw error
      }

      throw new Error(
        error instanceof Error ? error.message : 'Unknown error confirming an order with Tpay',
      )
    }
  }
