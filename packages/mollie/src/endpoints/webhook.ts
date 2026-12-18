import type { Endpoint, PayloadRequest } from 'payload'

import {
  buildOrderData,
  markTransactionStatus,
  REOPENABLE_STATUSES,
  reopenForSettlement,
  settleTransaction,
} from '@wellmade-online/payload-ecommerce-core'

import { MollieApiError, type MollieClient, type MolliePayment } from '../client.js'
import {
  assertPaymentMatchesTransaction,
  isFullyReturned,
  MOLLIE_FINAL_UNPAID,
  MOLLIE_IN_PROGRESS,
  MOLLIE_PAID,
  transactionIDFromMetadata,
} from '../remote.js'
import type { MollieAdapterArgs } from '../types.js'

type AnyDoc = Record<string, any>

const PAYMENT_ID = /^tr_[A-Za-z0-9]{1,64}$/

/**
 * Mollie counts a webhook call as delivered on HTTP 200 and calls again on
 * anything else (ten attempts over about 26 hours). So: 200 whenever a retry
 * could not change the outcome, an error only when it could.
 */
const ok = (): Response => new Response(null, { status: 200 })
const retry = (status = 503): Response => new Response(null, { status })

/** The `id` field of a form-encoded body, whichever way the layer above left it. */
const readPaymentId = async (req: PayloadRequest): Promise<string | undefined> => {
  if (typeof req.text === 'function') {
    try {
      const raw = await req.text()
      const id = new URLSearchParams(raw).get('id')

      return id ?? undefined
    } catch {
      // fall through to an already unpacked body
    }
  }

  const data = req.data as AnyDoc | undefined

  return typeof data?.id === 'string' ? data.id : undefined
}

/**
 * `POST /api/payments/mollie/webhook`.
 *
 * Mollie's classic webhook carries one field, `id=tr_...`, and no signature.
 * The body is therefore only a hint about WHICH payment changed; what happened
 * to it is read from the Mollie API with the shop's own key, which is the
 * authentication. A stranger can make this endpoint ask Mollie about a payment
 * id, and that is all: an unknown id is answered 200 with no effect.
 */
export const webhookEndpoint = (props: MollieAdapterArgs & { client: MollieClient }): Endpoint => {
  const handler = async (req: PayloadRequest): Promise<Response> => {
    const payload = req.payload
    const {
      cartsSlug,
      client,
      ordersSlug,
      productsSlug,
      settlementWaitTimeoutMs = 5_000,
      transactionsSlug = 'transactions',
      variantsSlug,
      webhookTimeoutMs = 8_000,
    } = props

    const paymentId = await readPaymentId(req)

    if (!paymentId || !PAYMENT_ID.test(paymentId)) {
      payload.logger.warn('Mollie: webhook call without a readable payment id ignored')

      return ok()
    }

    let payment: MolliePayment

    try {
      payment = await client.getPayment(paymentId, { timeoutMs: webhookTimeoutMs })
    } catch (error) {
      if (error instanceof MollieApiError && (error.status === 404 || error.status === 410)) {
        // Not a payment of this key (another mode, another account, made up).
        payload.logger.warn(`Mollie: webhook for ${paymentId}, which this key cannot read; ignored`)

        return ok()
      }

      // Mollie unreachable, slow or rate limiting: the outcome is unknown, and
      // asking again later is exactly what a retry does.
      payload.logger.error({ err: error, msg: `Mollie: webhook for ${paymentId} could not read the payment; asking Mollie to retry` })

      return retry()
    }

    if (payment.id !== paymentId) {
      payload.logger.error(`Mollie: asked for ${paymentId}, got ${String(payment.id)}; ignored`)

      return ok()
    }

    if (payment.mode !== client.mode) {
      payload.logger.error(
        `Mollie: payment ${paymentId} is a ${String(payment.mode)} mode payment and this shop runs a ${client.mode} key; ignored`,
      )

      return ok()
    }

    let transaction: AnyDoc | undefined

    try {
      const byPaymentId = await payload.find({
        collection: transactionsSlug,
        depth: 0,
        limit: 2,
        overrideAccess: true,
        req,
        where: { 'mollie.paymentId': { equals: paymentId } },
      })

      transaction = byPaymentId.docs[0] as AnyDoc | undefined

      if (!transaction) {
        // The payment id is written back after Mollie created the payment; if
        // that write failed, the transaction id in the payment's metadata (set
        // by this adapter, read here from the authenticated API answer) is the
        // second handle. Only a Mollie transaction without a payment id of its
        // own qualifies.
        const fromMetadata = transactionIDFromMetadata(payment.metadata)

        if (fromMetadata) {
          const candidates = await payload.find({
            collection: transactionsSlug,
            depth: 0,
            limit: 1,
            overrideAccess: true,
            req,
            where: { id: { equals: fromMetadata } },
          })
          const candidate = candidates.docs[0] as AnyDoc | undefined

          if (candidate && candidate.paymentMethod === 'mollie' && !candidate.mollie?.paymentId) {
            transaction = candidate
          }
        }
      }
    } catch (error) {
      payload.logger.error({ err: error, msg: `Mollie: webhook for ${paymentId} could not read the transactions; asking Mollie to retry` })

      return retry(500)
    }

    if (!transaction) {
      payload.logger.warn(`Mollie: webhook for ${paymentId}, which matches no transaction in this shop; ignored`)

      return ok()
    }

    const status = String(payment.status ?? '')

    try {
      if (status === MOLLIE_PAID && isFullyReturned(payment)) {
        // Refunded or charged back in full. A succeeded transaction may go to
        // `refunded`, never back to failed, cancelled or expired.
        await markTransactionStatus({ req, status: 'refunded', transaction, transactionsSlug })

        return ok()
      }

      if (status === MOLLIE_PAID) {
        if (transaction.status === 'succeeded' && transaction.order) {
          // Settled already: by the buyer's return or an earlier delivery.
          return ok()
        }

        if (transaction.status === 'refunded') {
          payload.logger.error(
            `Mollie: payment ${paymentId} is paid but transaction ${String(transaction.id)} is marked refunded. Order not created; reconcile by hand.`,
          )

          return ok()
        }

        try {
          assertPaymentMatchesTransaction({ payment, transaction })
        } catch (error) {
          // Authentic, but not this transaction's amount or currency. A retry
          // reads the same answer, so the webhook is acknowledged and the
          // reason stays in the log.
          payload.logger.error({
            err: error,
            msg: `Mollie: paid payment ${paymentId} does not match transaction ${String(transaction.id)}. Order not created.`,
          })

          return ok()
        }

        if (REOPENABLE_STATUSES.includes(String(transaction.status)) && !transaction.order) {
          // Paid after the transaction was closed as failed, cancelled or
          // expired: money taken must not stay without an order.
          await reopenForSettlement({ req, transactionID: transaction.id, transactionsSlug })
        }

        const settled = await settleTransaction({
          orderData: buildOrderData({ group: 'mollie', transaction }),
          req,
          slugs: { cartsSlug, ordersSlug, productsSlug, transactionsSlug, variantsSlug },
          transactionID: transaction.id,
          waitTimeoutMs: settlementWaitTimeoutMs,
        })

        payload.logger.info(
          `Mollie: transaction ${String(transaction.id)} ${settled.settled ? 'settled by the webhook' : 'already settled'}, order ${String(settled.order.id)}`,
        )

        return ok()
      }

      const finalStatus = MOLLIE_FINAL_UNPAID[status]

      if (finalStatus) {
        await markTransactionStatus({ req, status: finalStatus, transaction, transactionsSlug })

        return ok()
      }

      if (!MOLLIE_IN_PROGRESS.has(status)) {
        payload.logger.warn(`Mollie: payment ${paymentId} has status ${status || '(empty)'}, which this adapter does not act on`)
      }

      return ok()
    } catch (error) {
      // The outcome could not be recorded (a write failed, or the other path
      // has not finished settling in time). Anything but 200 makes Mollie call
      // again; acknowledging now could leave money without an order.
      payload.logger.error({
        err: error,
        msg: `Mollie: webhook for ${paymentId} (transaction ${String(transaction.id)}) could not be recorded; asking Mollie to retry`,
      })

      return retry(500)
    }
  }

  return { handler, method: 'post', path: '/webhook' }
}
