/**
 * Shared core of the Wellmade payment adapters for @payloadcms/plugin-ecommerce
 * 3.90.0 and later.
 *
 * Everything here is independent of the payment provider: settling a
 * provider-verified payment with the same compare-and-set the plugin uses, so
 * the provider's notification and the buyer's return can race without a second
 * order or a second stock decrement; confirming the buyer's return through the
 * plugin's own `finalizeOrder`; a read-only status endpoint for the checkout;
 * deciding who may touch a payment; refusing a cart that was already paid for;
 * and moving amounts between minor units and decimal strings without floating
 * point. The provider packages (`payload-ecommerce-tpay`, `payload-ecommerce-mollie`)
 * add the API client, the notification endpoint and the provider's statuses.
 */
export { assertTransactionAccess, idOf, rawIdOf } from './access.js'
export {
  apiAmountToMinor,
  decimalStringToMinor,
  minorToDecimalString,
  normalizeAmountString,
} from './amount.js'
export { assertCartNotPurchased, flattenCartItems } from './cart.js'
export { confirmWithPlugin, type ConfirmResult, type PluginFinalizeOrder } from './confirm.js'
export { isTwoDecimalCurrency, minorUnitDecimals, PLN, TWO_DECIMALS } from './currencies.js'
export {
  jsonResponse,
  loadAccessibleTransaction,
  readBody,
  transactionStatusEndpoint,
} from './endpoints.js'
export { AdapterError, NOT_YOURS_MESSAGE, notYours, RemoteMismatchError } from './errors.js'
export { buildOrderData } from './order.js'
export { assertAmountMatches } from './remote.js'
export {
  DEFAULT_SLUGS,
  isTransientTransactionConflict,
  NOTIFICATION_WAIT_TIMEOUT_MS,
  reopenForSettlement,
  REOPENABLE_STATUSES,
  settleTransaction,
  SettlementPendingError,
  type SettlementSlugs,
  waitForCanonicalOrder,
} from './settle.js'
export { markTransactionStatus } from './status.js'
export { publicEndpointUrl } from './url.js'
