/**
 * Shared core of the Wellmade payment adapters for @payloadcms/plugin-ecommerce.
 *
 * Everything here is independent of the payment provider: closing an order
 * exactly once when the provider's notification and the buyer's return race
 * each other, handing out the plugin's stock decrement trigger at most once,
 * deciding who may touch a payment, refusing a cart that was already paid for,
 * and moving amounts between minor units and decimal strings without floating
 * point. The provider packages (`payload-ecommerce-tpay`, `payload-ecommerce-mollie`)
 * add the API client, the notification endpoint and the provider's statuses.
 */
export { assertTransactionAccess, idOf } from './access.js'
export {
  apiAmountToMinor,
  decimalStringToMinor,
  minorToDecimalString,
  normalizeAmountString,
} from './amount.js'
export { assertCartNotPurchased, flattenCartItems } from './cart.js'
export { isTwoDecimalCurrency, minorUnitDecimals, PLN, TWO_DECIMALS } from './currencies.js'
export { AdapterError, NOT_YOURS_MESSAGE, notYours, RemoteMismatchError } from './errors.js'
export { finalizeOrder, markTransactionStatus, type FinalizeResult } from './finalize.js'
export { assertAmountMatches } from './remote.js'
export { claimStockTrigger } from './stock.js'
