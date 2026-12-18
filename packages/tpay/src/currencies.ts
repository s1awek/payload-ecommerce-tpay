import { isTwoDecimalCurrency, TWO_DECIMALS } from '@wellmade-online/payload-ecommerce-core'

/**
 * Currency handling lives in the shared core; the exception table there is what
 * keeps a currency whose minor unit is not a hundredth out of this package (both
 * ends of the trip would otherwise scale by the same wrong power of ten and the
 * amount gate would report a match). These are the names this package has
 * always exported.
 */
export { minorUnitDecimals, PLN } from '@wellmade-online/payload-ecommerce-core'

/**
 * The only minor unit exponent this package works with. Tpay settles in two
 * decimal currencies (PLN, EUR, USD, GBP), and every conversion here assumes it.
 */
export const TPAY_CURRENCY_DECIMALS = TWO_DECIMALS

/** Whether this package can represent amounts in the given currency at all. */
export const isSupportedCurrency = (code: unknown): boolean => isTwoDecimalCurrency(code)
