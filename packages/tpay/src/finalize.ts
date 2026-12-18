import type { PayloadRequest } from 'payload'

import {
  finalizeOrder as coreFinalizeOrder,
  type FinalizeResult,
} from '@wellmade-online/payload-ecommerce-core'

type AnyDoc = Record<string, any>

/**
 * Closes an order from a Tpay transaction, exactly once.
 *
 * The race between Tpay's notification and the buyer's return, and the reasons
 * the order is created before the transaction is updated, are documented with
 * the implementation in the shared core (`finalize.ts`). This wrapper only names
 * the Tpay group on the transaction, where the shipping address snapshot lives.
 */
export const finalizeOrder = (args: {
  cartsSlug?: string
  customerEmail?: string
  ordersSlug?: string
  req: PayloadRequest
  transaction: AnyDoc
  transactionsSlug: string
}): Promise<FinalizeResult> => coreFinalizeOrder({ ...args, group: 'tpay', logPrefix: 'Tpay' })

export { markTransactionStatus, type FinalizeResult } from '@wellmade-online/payload-ecommerce-core'
