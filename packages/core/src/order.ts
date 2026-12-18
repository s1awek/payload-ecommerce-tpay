import { rawIdOf } from './access.js'

type AnyDoc = Record<string, any>

/**
 * The order a settled transaction turns into, taken from the transaction
 * document alone.
 *
 * Same fields the official Stripe adapter hands the plugin's `finalizeOrder`
 * (plugin-ecommerce 3.96.0): amount, currency, the purchaser, the items, the
 * shipping address and `status: 'processing'`. The plugin adds the
 * `transactions` relationship itself.
 *
 * Everything comes from the transaction written at `initiate`, never from a
 * later request (the buyer's return, a notification): somebody who knows another
 * person's transaction identifier must not be able to send that person's order
 * to their own address. Both settlement paths call this, so the order is the
 * same whichever of them gets there first.
 */
export const buildOrderData = (args: {
  /** Name of the provider's group field on the transaction (`tpay`, `mollie`). */
  group: string
  transaction: AnyDoc
}): AnyDoc => {
  const { group, transaction } = args

  const customerID = rawIdOf(transaction.customer)
  const shippingAddress = transaction[group]?.shippingAddress

  return {
    amount: transaction.amount,
    currency: transaction.currency,
    ...(customerID
      ? { customer: customerID }
      : transaction.customerEmail
        ? { customerEmail: transaction.customerEmail }
        : {}),
    items: transaction.items,
    ...(shippingAddress ? { shippingAddress } : {}),
    status: 'processing',
  }
}
