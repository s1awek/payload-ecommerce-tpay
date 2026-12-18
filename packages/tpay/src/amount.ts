/**
 * Amount conversions between Payload and Tpay.
 *
 * Payload keeps amounts in minor units (grosze) as an integer. Tpay accepts and
 * returns decimal amounts ("10.99"), and the md5 checksum of a notification is
 * computed over a string formatted to two decimal places, so a discrepancy of
 * one grosz breaks the checksum and the payment is rejected with no readable
 * reason. The conversions live in the shared core
 * (`@wellmade-online/payload-ecommerce-core`, `amount.ts`), which documents
 * where the arithmetic is exact and where it rounds; this module keeps the
 * names this package has always exported.
 *
 * The amount sent to Tpay is a JSON number (`Number(minorToDecimalString(...))`
 * in `initiatePayment`) - the string is built exactly, and the float only exists
 * because that is the shape the API takes.
 */
export {
  apiAmountToMinor,
  decimalStringToMinor,
  minorToDecimalString,
  normalizeAmountString,
} from '@wellmade-online/payload-ecommerce-core'
