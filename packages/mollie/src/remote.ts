import { apiAmountToMinor, assertAmountMatches, minorUnitDecimals } from '@wellmade-online/payload-ecommerce-core'

import type { MollieMode, MolliePayment } from './client.js'

type AnyDoc = Record<string, any>

/** Mollie statuses after which the payment can no longer be paid. */
export const MOLLIE_FINAL_UNPAID: Readonly<Record<string, 'cancelled' | 'expired' | 'failed'>> = {
  canceled: 'cancelled',
  expired: 'expired',
  failed: 'failed',
}

/**
 * Statuses in which the payment may still go through: `open` (the buyer has
 * not finished), `pending` (the method is processing it) and `authorized`
 * (money reserved, not captured; Mollie says it is not final).
 */
export const MOLLIE_IN_PROGRESS = new Set(['authorized', 'open', 'pending'])

/** The `paid` status, Mollie's only definitive "money taken". */
export const MOLLIE_PAID = 'paid'

/** The Payload transaction id the adapter put into the payment's metadata. */
export const transactionIDFromMetadata = (metadata: unknown): string | undefined => {
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    const value = (metadata as AnyDoc).transactionID

    if ((typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isFinite(value))) {
      return String(value)
    }
  }

  return undefined
}

/**
 * A test payment must not complete an order in a shop running a live key, nor
 * the reverse. With an ordinary key Mollie never returns the other mode's
 * payments, so this is a second lock, against a fake or proxied API answer.
 */
export const assertModeMatches = (payment: MolliePayment, mode: MollieMode): void => {
  if (payment.mode !== mode) {
    throw new Error(
      `Mollie payment ${String(payment.id)} is a ${String(payment.mode ?? 'unknown')} mode payment, and this shop runs a ${mode} key.`,
    )
  }
}

/**
 * The payment Mollie reports has to be the one recorded on this transaction,
 * for the amount and currency on this transaction. Proof of payment for a
 * cheap transaction must not close an expensive one.
 */
export const assertPaymentMatchesTransaction = (args: {
  payment: MolliePayment
  transaction: AnyDoc
}): void => {
  const { payment, transaction } = args
  const recorded = transaction.mollie?.paymentId

  if (recorded && payment.id !== recorded) {
    throw new Error(
      `Mollie payment ${String(payment.id)} is not the payment recorded on transaction ${String(transaction.id)}.`,
    )
  }

  assertAmountMatches({
    provider: 'Mollie',
    remoteAmount: payment.amount?.value,
    remoteCurrency: payment.amount?.currency,
    toMinor: (value, decimals) => (typeof value === 'string' ? apiAmountToMinor(value, decimals) : undefined),
    transaction,
  })
}

/**
 * Whether everything taken has gone back: refunds plus chargebacks reach the
 * payment amount. Partial refunds leave the transaction as it is.
 */
export const isFullyReturned = (payment: MolliePayment): boolean => {
  const currency = payment.amount?.currency
  const decimals = minorUnitDecimals(currency)
  const total = apiAmountToMinor(payment.amount?.value, decimals)

  if (total === undefined || total <= 0) {
    return false
  }

  const part = (amount: MolliePayment['amountRefunded']): number =>
    amount && amount.currency === currency ? (apiAmountToMinor(amount.value, decimals) ?? 0) : 0

  return part(payment.amountRefunded) + part(payment.amountChargedBack) >= total
}
