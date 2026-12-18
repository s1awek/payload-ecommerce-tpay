import type { PayloadRequest } from 'payload'

type AnyDoc = Record<string, any>

/**
 * Hands out the stock decrement trigger at most once per transaction.
 *
 * The plugin's `confirm-order` handler decrements inventory whenever the
 * adapter's answer carries `transactionID`
 * (`@payloadcms/plugin-ecommerce/dist/endpoints/confirmOrder.js`: the
 * `if (paymentResponse.transactionID)` branch). Its own attempt to strip that
 * key afterwards tests the literal string `'paymentResponse.transactionID'`,
 * so it never fires, and an adapter that answers with `transactionID` on every
 * call - including the "already confirmed" one - takes stock again each time.
 * Measured on a live instance with the Tpay adapter: two identical calls took
 * stock from 5 to 4 to 3.
 *
 * So the idempotency gate has to live in the adapter. A conditional update
 * claims `<group>.stockClaimedAt` on the transaction, and only the call that
 * wins the claim gets `transactionID` back. Which path created the order does
 * not matter: the buyer's first confirmation, a repeated one, or a notification
 * that closed the order before the browser came back all go through the same
 * claim.
 *
 * A claim that cannot be written hands out nothing. Stock decremented twice
 * cannot be recovered automatically; stock not decremented at all is visible
 * in the panel.
 */
export const claimStockTrigger = async (args: {
  /** Name of the provider's group field on the transaction (`tpay`, `mollie`). */
  group: string
  /** Prefix of log lines, e.g. the provider name. */
  logPrefix?: string
  req: PayloadRequest
  transaction: AnyDoc
  transactionsSlug: string
}): Promise<boolean> => {
  const { group, logPrefix = 'Payment', req, transaction, transactionsSlug } = args

  const current = transaction[group]

  try {
    const claimed = await req.payload.update({
      collection: transactionsSlug,
      // The whole group is rewritten rather than the one field: a partial group
      // write is not the same thing across database adapters, and losing the
      // provider's payment identifier here would cost the transaction its handle
      // on the provider.
      data: {
        [group]: {
          ...(current && typeof current === 'object' ? current : {}),
          stockClaimedAt: new Date().toISOString(),
        },
      },
      req,
      where: {
        and: [
          { id: { equals: transaction.id } },
          { [`${group}.stockClaimedAt`]: { exists: false } },
        ],
      },
    })

    return Array.isArray(claimed?.docs) && claimed.docs.length > 0
  } catch (error) {
    req.payload.logger.error({
      err: error,
      msg: `${logPrefix}: could not claim the stock decrement trigger for transaction ${String(transaction.id)}; the shop has to adjust stock itself`,
    })

    return false
  }
}
