import type { Endpoint, PayloadRequest, Where } from 'payload'

import { assertTransactionAccess, idOf } from './access.js'
import { AdapterError, notYours } from './errors.js'

type AnyDoc = Record<string, any>

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })

/**
 * Reads the request body once, whether the layer above has already unpacked it
 * into `req.data` (the plugin's own endpoints do) or not (adapter endpoints
 * stand next to them).
 */
export const readBody = async (req: PayloadRequest): Promise<AnyDoc> => {
  if (req.data && typeof req.data === 'object') {
    return req.data as AnyDoc
  }

  if (typeof req.json === 'function') {
    try {
      return ((await req.json()) as AnyDoc) || {}
    } catch {
      return {}
    }
  }

  return {}
}

/**
 * Finds the payment a request names and checks the request may touch it: the
 * logged-in owner or the cart secret. A missing transaction and somebody else's
 * transaction get the same 403, so the answer does not reveal which identifiers
 * exist.
 *
 * `providerIdField` is the path of the provider's own identifier on the
 * transaction (`tpay.transactionId`); a body may name the payment by either.
 */
export const loadAccessibleTransaction = async (args: {
  body: AnyDoc
  cartsSlug: string
  logPrefix?: string
  /** Body key carrying the provider's identifier, e.g. `tpayTransactionID`. */
  providerIdKey?: string
  /** Path of the provider's identifier on the transaction, e.g. `tpay.transactionId`. */
  providerIdField?: string
  req: PayloadRequest
  transactionsSlug: string
}): Promise<AnyDoc> => {
  const { body, cartsSlug, logPrefix, providerIdField, providerIdKey, req, transactionsSlug } = args

  const transactionID = body.transactionID
  const providerID = providerIdKey ? body[providerIdKey] : undefined

  let where: Where | undefined

  if (transactionID !== undefined && transactionID !== null && transactionID !== '') {
    where = { id: { equals: transactionID } }
  } else if (providerIdField && providerID) {
    where = { [providerIdField]: { equals: providerID } }
  }

  if (!where) {
    throw new AdapterError(
      providerIdKey
        ? `Either transactionID or ${providerIdKey} is required.`
        : 'transactionID is required.',
    )
  }

  const results = await req.payload.find({
    collection: transactionsSlug,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    where,
  })

  const transaction = results.docs[0] as AnyDoc | undefined

  if (!transaction) {
    throw notYours()
  }

  await assertTransactionAccess({
    cartsSlug,
    ...(logPrefix ? { logPrefix } : {}),
    req,
    secret: body.secret,
    transaction,
  })

  return transaction
}

/**
 * A read-only status endpoint for the checkout page.
 *
 * The plugin turns every error inside `confirm-order` into the same
 * `500 Error confirming order.`, so a checkout cannot tell "not paid yet" from
 * a real failure by calling it. This endpoint answers from the database only,
 * never asks the provider and never settles anything:
 * `{ status, transactionID, orderID? }`, behind the same access gate as the
 * rest of the adapter (cart secret or the logged-in owner).
 */
export const transactionStatusEndpoint = (args: {
  cartsSlug?: string
  logPrefix: string
  path?: string
  providerIdField?: string
  providerIdKey?: string
  transactionsSlug?: string
}): Endpoint => {
  const {
    cartsSlug = 'carts',
    logPrefix,
    path = '/status',
    providerIdField,
    providerIdKey,
    transactionsSlug = 'transactions',
  } = args

  const handler = async (req: PayloadRequest): Promise<Response> => {
    try {
      const body = await readBody(req)
      const transaction = await loadAccessibleTransaction({
        body,
        cartsSlug,
        logPrefix,
        ...(providerIdField ? { providerIdField } : {}),
        ...(providerIdKey ? { providerIdKey } : {}),
        req,
        transactionsSlug,
      })

      const orderID = transaction.order
        ? typeof transaction.order === 'object'
          ? transaction.order.id
          : transaction.order
        : undefined

      return jsonResponse({
        ...(idOf(orderID) ? { orderID } : {}),
        status: String(transaction.status ?? 'pending'),
        transactionID: transaction.id,
      })
    } catch (error) {
      if (error instanceof AdapterError) {
        return jsonResponse({ message: error.message }, error.status)
      }

      req.payload.logger.error({ err: error, msg: `${logPrefix}: error reading a payment status` })

      return jsonResponse({ message: 'Payment status could not be read.' }, 500)
    }
  }

  return { handler, method: 'post', path }
}
