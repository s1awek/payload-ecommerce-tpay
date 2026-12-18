import { apiAmountToMinor, assertAmountMatches } from '@wellmade-online/payload-ecommerce-core'

import type { TpayTransaction } from './client.js'

type AnyDoc = Record<string, any>

export { RemoteMismatchError } from '@wellmade-online/payload-ecommerce-core'

/**
 * A `correct` status on Tpay's side says that SOME transaction has been paid.
 * Before we close the order it has to be THIS transaction: the same amount and
 * the same currency as the document in our database (the gate itself lives in
 * the shared core). The server-to-server notification has its counterpart of
 * this gate in the comparison of `tr_paid` against the transaction amount.
 *
 * The Tpay REST API returns `amount` as a JSON number, hence `apiAmountToMinor`.
 */
export const assertRemoteMatchesTransaction = (args: {
  remote: TpayTransaction | undefined
  transaction: AnyDoc
}): void =>
  assertAmountMatches({
    provider: 'Tpay',
    remoteAmount: args.remote?.amount,
    remoteCurrency: args.remote?.currency,
    toMinor: apiAmountToMinor,
    transaction: args.transaction,
  })
