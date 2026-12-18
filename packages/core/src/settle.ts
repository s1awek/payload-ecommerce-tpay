import type { PayloadRequest } from 'payload'

import { commitTransaction, initTransaction, killTransaction } from 'payload'

import { idOf, rawIdOf } from './access.js'

type AnyDoc = Record<string, any>
type DocumentID = number | string

/**
 * Collection slugs a settlement touches. Adapter endpoints (notifications, BLIK
 * status) do not receive the plugin's slug map, so every provider package takes
 * these as options and falls back to the plugin's defaults.
 */
export type SettlementSlugs = {
  cartsSlug?: string
  ordersSlug?: string
  productsSlug?: string
  transactionsSlug?: string
  variantsSlug?: string
}

export const DEFAULT_SLUGS = {
  cartsSlug: 'carts',
  ordersSlug: 'orders',
  productsSlug: 'products',
  transactionsSlug: 'transactions',
  variantsSlug: 'variants',
} as const

/**
 * How long a caller that lost the compare-and-set waits for the winner's order.
 * The plugin's own `confirm-order` waits 500 ms. A provider notification can
 * afford to wait longer, and should: answering it with an error makes the
 * provider retry, but answering it with success before the order exists would
 * close the only automatic path to an order if the winner then fails.
 */
export const NOTIFICATION_WAIT_TIMEOUT_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 100

/** Thrown when the winner of a settlement did not produce an order in time. */
export class SettlementPendingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SettlementPendingError'
  }
}

const isRecord = (value: unknown): value is AnyDoc =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isValidDocumentID = (id: unknown): id is DocumentID =>
  (typeof id === 'number' && Number.isFinite(id)) || (typeof id === 'string' && id.trim().length > 0)

/**
 * A losing claim inside a MongoDB transaction surfaces as a transient write
 * conflict rather than as a `null` compare-and-set result. Same test as the
 * plugin's `isTransientTransactionConflict` (plugin-ecommerce 3.96.0).
 */
export const isTransientTransactionConflict = (error: unknown): boolean => {
  if (!isRecord(error)) {
    return false
  }

  return (
    error.code === 112 ||
    error.codeName === 'WriteConflict' ||
    (Array.isArray(error.errorLabels) && error.errorLabels.includes('TransientTransactionError'))
  )
}

/**
 * Finds the one order linked to a settled transaction, the same way the plugin
 * does (`findExactlyLinkedOrder`): exactly one order must reference the
 * transaction, and it must be the one the transaction points at.
 */
const findExactlyLinkedOrder = async (args: {
  orderID: unknown
  ordersSlug: string
  req: PayloadRequest
  transactionID: DocumentID
}): Promise<AnyDoc> => {
  const { orderID, ordersSlug, req, transactionID } = args
  const canonicalOrderID = idOf(orderID)

  if (!canonicalOrderID) {
    throw new Error('order ID is missing or invalid.')
  }

  const result = await req.payload.find({
    collection: ordersSlug,
    depth: 0,
    limit: 2,
    pagination: false,
    req,
    where: { transactions: { equals: transactionID } },
  })

  if (result.totalDocs !== 1 || result.docs.length !== 1 || idOf(result.docs[0]?.id) !== canonicalOrderID) {
    throw new Error('Transaction does not have exactly one canonical linked order.')
  }

  return result.docs[0] as AnyDoc
}

/**
 * Waits until the transaction reaches `succeeded` and returns its canonical
 * order. A status outside `pending`/`processing`/`succeeded` ends the wait with
 * an error, as in the plugin.
 */
export const waitForCanonicalOrder = async (args: {
  ordersSlug: string
  pollIntervalMs?: number
  req: PayloadRequest
  timeoutMs: number
  transactionID: DocumentID
  transactionsSlug: string
}): Promise<AnyDoc> => {
  const {
    ordersSlug,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    req,
    timeoutMs,
    transactionID,
    transactionsSlug,
  } = args

  const deadline = Date.now() + timeoutMs

  do {
    const transaction = (await req.payload.findByID({
      id: transactionID,
      collection: transactionsSlug,
      depth: 0,
      req,
    })) as AnyDoc | null

    if (!transaction) {
      throw new Error('Canonical transaction was not found.')
    }

    if (transaction.status === 'succeeded') {
      return findExactlyLinkedOrder({ orderID: transaction.order, ordersSlug, req, transactionID })
    }

    if (transaction.status !== 'pending' && transaction.status !== 'processing') {
      throw new Error(
        `Transaction ${String(transactionID)} is not available for settlement (status ${String(transaction.status)}).`,
      )
    }

    if (Date.now() >= deadline) {
      break
    }

    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()))))
  } while (Date.now() <= deadline)

  throw new SettlementPendingError(
    `Transaction ${String(transactionID)} settlement did not complete within ${timeoutMs} ms.`,
  )
}

const decrementInventory = async (args: {
  items: unknown
  productsSlug: string
  req: PayloadRequest
  variantsSlug: string
}): Promise<void> => {
  const { items, productsSlug, req, variantsSlug } = args

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Inventory transaction items are missing or invalid.')
  }

  for (const item of items) {
    if (!isRecord(item) || typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error('Inventory item quantity is missing or invalid.')
    }

    const hasVariant = item.variant !== null && item.variant !== undefined
    const id = rawIdOf(hasVariant ? item.variant : item.product)

    if (!id) {
      throw new Error('Inventory item target is missing or invalid.')
    }

    const updated = await req.payload.db.updateOne({
      id,
      collection: hasVariant ? variantsSlug : productsSlug,
      data: { inventory: { $inc: item.quantity * -1 } },
      req,
    })

    if (!updated) {
      throw new Error('Inventory item could not be updated.')
    }
  }
}

/**
 * The plugin's settlement, step for step (`finalizeTransactionOrder` in
 * `@payloadcms/plugin-ecommerce/dist/endpoints/confirmOrder.js`, 3.90.0 to
 * 3.96.0): an atomic compare-and-set from `pending` with no order to
 * `processing`, a guard against an order already referencing the transaction,
 * the order with `transactions: [id]`, `purchasedAt` on the cart, one `$inc`
 * per item on the variant or the product, and finally `succeeded` with the
 * order attached. A caller that loses the compare-and-set gets the canonical
 * order instead.
 *
 * It has to be the same sequence, not a similar one: both paths settle the same
 * transaction, and whichever comes second (the plugin's `confirm-order` after
 * our notification, or the other way round) recognises the first one's result
 * only if it is the state the plugin itself would have left.
 */
const settleClaimed = async (args: {
  cartID: DocumentID
  orderData: AnyDoc
  req: PayloadRequest
  slugs: Required<SettlementSlugs>
  transactionID: DocumentID
}): Promise<{ order: AnyDoc; settled: boolean } | null> => {
  const { cartID, orderData, req, slugs, transactionID } = args

  const claimed = (await req.payload.db.updateOne({
    collection: slugs.transactionsSlug,
    data: { status: 'processing' },
    options: { atomic: true },
    req,
    where: {
      and: [
        { id: { equals: transactionID } },
        { status: { equals: 'pending' } },
        { order: { exists: false } },
      ],
    },
  })) as AnyDoc | null

  if (!claimed) {
    return null
  }

  if (idOf(claimed.id) !== idOf(transactionID)) {
    throw new Error('Claimed transaction does not match the requested transaction.')
  }

  const transaction = (await req.payload.findByID({
    id: transactionID,
    collection: slugs.transactionsSlug,
    depth: 0,
    req,
  })) as AnyDoc | null

  if (!transaction || idOf(transaction.id) !== idOf(transactionID) || transaction.status !== 'processing') {
    throw new Error('Claimed transaction could not be loaded for settlement.')
  }

  const referencing = await req.payload.find({
    collection: slugs.ordersSlug,
    depth: 0,
    limit: 1,
    pagination: false,
    req,
    where: { transactions: { equals: transactionID } },
  })

  if (referencing.totalDocs !== 0 || referencing.docs.length !== 0) {
    throw new Error('An order already references the claimed transaction.')
  }

  const order = (await req.payload.create({
    collection: slugs.ordersSlug,
    data: { ...orderData, transactions: [transactionID] },
    req,
  })) as AnyDoc

  if (!isValidDocumentID(order?.id)) {
    throw new Error('order ID is missing or invalid.')
  }

  await req.payload.update({
    id: cartID,
    collection: slugs.cartsSlug,
    data: { purchasedAt: new Date().toISOString() },
    req,
  })

  await decrementInventory({
    items: transaction.items,
    productsSlug: slugs.productsSlug,
    req,
    variantsSlug: slugs.variantsSlug,
  })

  await req.payload.update({
    id: transactionID,
    collection: slugs.transactionsSlug,
    data: { order: order.id, status: 'succeeded' },
    req,
  })

  return { order, settled: true }
}

/**
 * Settles a provider-verified payment outside the plugin's `confirm-order`: the
 * provider's notification, or a status poll that saw the payment go through.
 *
 * The caller must have verified the payment with the provider (authentic
 * notification or API read, amount and currency matching) BEFORE calling this.
 *
 * Returns the canonical order and whether this call was the one that settled it.
 * Throws when no canonical order exists at the end, including when the winner
 * of the compare-and-set has not finished within `waitTimeoutMs`
 * (`SettlementPendingError`). A notification handler must answer such an error
 * with a failure status, so that the provider retries: a paid notification must
 * never be acknowledged without an order behind it.
 *
 * When the database adapter supports transactions and the request does not
 * already carry one, the settlement runs in its own database transaction, so a
 * failure half way rolls the claim back to `pending` and a retry can settle it.
 * db-sqlite does not open transactions unless `transactionOptions` is set; there
 * a failure half way leaves the transaction in `processing`, exactly as it does
 * for the plugin's own `confirm-order`.
 */
export async function settleTransaction(args: {
  /** Cart to mark as purchased. Defaults to the transaction's own cart. */
  cartID?: DocumentID
  orderData: AnyDoc
  pollIntervalMs?: number
  req: PayloadRequest
  slugs?: SettlementSlugs
  transactionID: DocumentID
  waitTimeoutMs?: number
}): Promise<{ order: AnyDoc; settled: boolean }> {
  const {
    orderData,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    req,
    transactionID,
    waitTimeoutMs = NOTIFICATION_WAIT_TIMEOUT_MS,
  } = args

  const slugs = { ...DEFAULT_SLUGS, ...stripUndefined(args.slugs) } as Required<SettlementSlugs>

  if (!isValidDocumentID(transactionID)) {
    throw new Error('Transaction ID is missing or invalid.')
  }

  if (!isRecord(orderData)) {
    throw new Error('Order data is missing or invalid.')
  }

  let cartID = args.cartID

  if (!isValidDocumentID(cartID)) {
    const current = (await req.payload.findByID({
      id: transactionID,
      collection: slugs.transactionsSlug,
      depth: 0,
      req,
    })) as AnyDoc | null

    cartID = rawIdOf(current?.cart)

    if (!isValidDocumentID(cartID)) {
      throw new Error(`Transaction ${String(transactionID)} has no cart to mark as purchased.`)
    }
  }

  const wait = () =>
    waitForCanonicalOrder({
      ordersSlug: slugs.ordersSlug,
      pollIntervalMs,
      req,
      timeoutMs: waitTimeoutMs,
      transactionID,
      transactionsSlug: slugs.transactionsSlug,
    })

  let shouldCommit = await initTransaction(req)

  try {
    const result = await settleClaimed({ cartID, orderData, req, slugs, transactionID })

    if (!result) {
      // Lost the compare-and-set. Nothing was written, so our own transaction
      // ends here and the wait reads committed state rather than our snapshot.
      if (shouldCommit) {
        await commitTransaction(req)
        shouldCommit = false
      }

      return { order: await wait(), settled: false }
    }

    if (shouldCommit) {
      await commitTransaction(req)
      shouldCommit = false
    }

    return result
  } catch (error) {
    if (shouldCommit) {
      await killTransaction(req)
      shouldCommit = false

      if (isTransientTransactionConflict(error)) {
        return { order: await wait(), settled: false }
      }
    }

    throw error
  }
}

/**
 * Puts a transaction that ended without an order (`failed`, `expired`,
 * `cancelled`) back to `pending`, so that a payment the provider has since
 * confirmed can still be settled. A late bank transfer after a declined first
 * attempt is the ordinary case: money in with no order is the worst outcome
 * here, and the plugin only settles from `pending`.
 *
 * Only for a payment already verified with the provider. Conditional and atomic:
 * it never touches a transaction that has an order or any other status.
 */
export async function reopenForSettlement(args: {
  req: PayloadRequest
  transactionID: DocumentID
  transactionsSlug?: string
}): Promise<boolean> {
  const { req, transactionID, transactionsSlug = DEFAULT_SLUGS.transactionsSlug } = args

  const reopened = await req.payload.db.updateOne({
    collection: transactionsSlug,
    data: { status: 'pending' },
    options: { atomic: true },
    req,
    where: {
      and: [
        { id: { equals: transactionID } },
        { status: { in: REOPENABLE_STATUSES } },
        { order: { exists: false } },
      ],
    },
  })

  return Boolean(reopened)
}

export const REOPENABLE_STATUSES = ['cancelled', 'expired', 'failed']

const stripUndefined = <T extends AnyDoc>(value: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(value ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>
