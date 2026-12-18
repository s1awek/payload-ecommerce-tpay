import { minorUnitDecimals, TWO_DECIMALS } from './currencies.js'
import { RemoteMismatchError } from './errors.js'

type AnyDoc = Record<string, any>

/**
 * A "paid" status on the provider's side says that SOME payment has been made.
 * Before we close the order it has to be THIS one: the same amount and the same
 * currency as the transaction document in our database. Without that
 * comparison, proof of payment for a cheap transaction could be substituted for
 * an expensive one.
 *
 * `toMinor` converts the provider's amount with the decimal places of the
 * transaction currency; it returns `undefined` for anything unreadable. A
 * missing amount or currency is a refusal, not something to skip over: where
 * money is involved, a change in the shape of the response has to stop the sale
 * loudly rather than let everything through quietly.
 */
export const assertAmountMatches = (args: {
  /** Provider name used in messages, e.g. `Mollie`. */
  provider: string
  remoteAmount: unknown
  remoteCurrency: unknown
  toMinor: (value: unknown, decimals: number) => number | undefined
  transaction: AnyDoc
}): void => {
  const { provider, remoteAmount, remoteCurrency, toMinor, transaction } = args

  const expectedCurrency = String(transaction.currency ?? '').toUpperCase()

  // The number of decimal places has to come from the same table the outgoing
  // side refuses on, otherwise both ends of the trip scale by the same wrong
  // power of ten and this gate reports a match on a payment worth a hundredth of
  // the price.
  const decimals = minorUnitDecimals(expectedCurrency)

  if (decimals !== TWO_DECIMALS) {
    throw new RemoteMismatchError(
      `Transaction currency ${expectedCurrency || '(none)'} has ${decimals} minor unit decimal places; this package settles in two decimal currencies only, so the amount cannot be compared.`,
    )
  }

  const expectedMinor = Number(transaction.amount)
  const remoteMinor = toMinor(remoteAmount, decimals)

  if (!Number.isFinite(expectedMinor) || remoteMinor === undefined || remoteMinor !== expectedMinor) {
    throw new RemoteMismatchError(
      `${provider} transaction amount does not match the transaction being confirmed (expected ${String(transaction.amount)} minor units, ${provider} reports ${String(remoteAmount)}).`,
    )
  }

  const remote = String(remoteCurrency ?? '').toUpperCase()

  if (!expectedCurrency || !remote || expectedCurrency !== remote) {
    throw new RemoteMismatchError(
      `${provider} transaction currency does not match the transaction being confirmed (expected ${expectedCurrency || '(none)'}, ${provider} reports ${remote || '(none)'}).`,
    )
  }
}
