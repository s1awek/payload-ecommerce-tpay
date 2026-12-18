import type { PayloadRequest } from 'payload'

import { idOf } from './access.js'
import { AdapterError, notYours } from './errors.js'
import { buildOrderData } from './order.js'
import { REOPENABLE_STATUSES, reopenForSettlement } from './settle.js'

type AnyDoc = Record<string, any>
type DocumentID = number | string

/** The callback `@payloadcms/plugin-ecommerce` 3.90.0+ hands to `confirmOrder`. */
export type PluginFinalizeOrder = (args: {
  orderData: Record<string, unknown>
  transactionID: DocumentID
}) => Promise<Record<string, unknown>>

export type ConfirmResult = {
  [key: string]: unknown
  accessToken?: string
  message: string
  orderID: DocumentID
  transactionID: DocumentID
}

/**
 * The buyer's return, settled the way plugin-ecommerce 3.90.0 and later
 * requires: the adapter verifies the payment with the provider and then calls
 * the plugin's `finalizeOrder` exactly once. The plugin does the compare-and-set,
 * creates the order, marks the cart, takes stock and closes the transaction.
 * An adapter that returns without calling it gets a 500 from the plugin
 * (`Payment adapter did not finalize the order.`), which is what 0.1.0 of the
 * Tpay adapter got on every buyer return.
 *
 * A transaction the provider notification has already settled still goes
 * through `finalizeOrder`: the compare-and-set loses and the plugin returns the
 * canonical order, so the provider is not asked again and stock is not taken
 * twice.
 *
 * `transaction` must already be loaded and access-checked by the caller.
 * `verifyPaid` must throw unless the provider reports THIS payment as paid:
 * the same amount and currency as the transaction.
 */
export async function confirmWithPlugin(args: {
  data: AnyDoc
  finalizeOrder: PluginFinalizeOrder | undefined
  /** Name of the provider's group field on the transaction (`tpay`, `mollie`). */
  group: string
  req: PayloadRequest
  transaction: AnyDoc
  transactionsSlug: string
  verifyPaid: () => Promise<void>
}): Promise<ConfirmResult> {
  const { data, finalizeOrder, group, req, transaction, transactionsSlug, verifyPaid } = args

  if (typeof finalizeOrder !== 'function') {
    throw new AdapterError(
      'This payment adapter requires @payloadcms/plugin-ecommerce 3.90.0 or later (the plugin did not pass finalizeOrder).',
      500,
    )
  }

  // The plugin marks as purchased the cart named in the request, so it has to be
  // the cart this transaction was paid for.
  if (data.cartID !== undefined && data.cartID !== null && idOf(data.cartID) !== idOf(transaction.cart)) {
    throw notYours()
  }

  const alreadySettled = transaction.status === 'succeeded' && Boolean(idOf(transaction.order))

  if (!alreadySettled) {
    if (transaction.status === 'refunded') {
      throw new AdapterError('This payment was refunded.', 409)
    }

    await verifyPaid()

    if (REOPENABLE_STATUSES.includes(String(transaction.status)) && !idOf(transaction.order)) {
      await reopenForSettlement({ req, transactionID: transaction.id, transactionsSlug })
    }
  }

  const order = await finalizeOrder({
    orderData: buildOrderData({ group, transaction }),
    transactionID: transaction.id,
  })

  const orderID = order?.id as DocumentID | undefined

  if (orderID === undefined || orderID === null || orderID === '') {
    throw new Error('The plugin returned no order.')
  }

  return {
    message: alreadySettled ? 'Order already confirmed' : 'Order confirmed successfully',
    orderID,
    transactionID: transaction.id,
    ...(typeof order.accessToken === 'string' ? { accessToken: order.accessToken } : {}),
  }
}
