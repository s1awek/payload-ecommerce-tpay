import type { PayloadRequest } from 'payload'

type AnyDoc = Record<string, any>

/**
 * Sets the final status of a transaction that does not end in an order
 * (refusal, expiry, chargeback). Never reverts a transaction that already
 * succeeded, apart from a chargeback, which is precisely a change after a
 * successful payment, and never touches one the plugin or the other path is
 * settling right now (`processing`).
 */
export async function markTransactionStatus(args: {
  req: PayloadRequest
  status: 'cancelled' | 'expired' | 'failed' | 'refunded'
  transaction: AnyDoc
  transactionsSlug: string
}): Promise<void> {
  const { req, status, transaction, transactionsSlug } = args

  if (transaction.status === status) {
    return
  }

  if (transaction.status === 'succeeded' && status !== 'refunded') {
    return
  }

  if (transaction.status === 'processing') {
    return
  }

  // Conditional on the status we decided from: if the other path settled the
  // transaction in the meantime, a refusal read a moment earlier must not
  // overwrite `succeeded`.
  await req.payload.db.updateOne({
    collection: transactionsSlug,
    data: { status },
    options: { atomic: true },
    req,
    where: {
      and: [
        { id: { equals: transaction.id } },
        transaction.status ? { status: { equals: transaction.status } } : { status: { exists: false } },
      ],
    },
  })
}
