import type { PayloadRequest } from 'payload'

import { notYours } from './errors.js'

type AnyDoc = Record<string, any>

export const idOf = (value: unknown): string | undefined => {
  if (!value) {
    return undefined
  }

  if (typeof value === 'object') {
    return (value as AnyDoc).id ? String((value as AnyDoc).id) : undefined
  }

  return String(value)
}

/**
 * The identifier of a relationship value as it was stored (number or string),
 * for writing it back. `idOf` stringifies for comparisons; a numeric
 * identifier written back as a string is not the same value to every database
 * adapter.
 */
export const rawIdOf = (value: unknown): number | string | undefined => {
  const id = value && typeof value === 'object' ? (value as AnyDoc).id : value

  if (typeof id === 'number' && Number.isFinite(id)) {
    return id
  }

  return typeof id === 'string' && id.trim().length > 0 ? id : undefined
}

/**
 * Decides whether a request is allowed to touch this payment.
 *
 * The transaction identifier alone is NOT enough. It is predictable enough that
 * without this check a stranger could poll the state of other people's payments
 * or confirm them and collect their order. We accept two proofs, the same ones
 * the rest of the ecommerce plugin stands on: the logged-in owner of the
 * transaction, and the cart secret, known only to the browser that created that
 * cart.
 *
 * Refuses with `notYours()` (403), the same answer the callers give for a
 * transaction that does not exist.
 */
export const assertTransactionAccess = async (args: {
  cartsSlug: string
  /** Prefix of log lines, e.g. the provider name. */
  logPrefix?: string
  req: PayloadRequest
  secret?: unknown
  transaction: AnyDoc
}): Promise<void> => {
  const { cartsSlug, logPrefix = 'Payment', req, secret, transaction } = args

  const customerID = idOf(transaction.customer)

  if (req.user && customerID && String(req.user.id) === customerID) {
    return
  }

  const cartID = idOf(transaction.cart)

  if (cartID && typeof secret === 'string' && secret.length > 0) {
    let cart: AnyDoc | undefined

    try {
      cart = (await req.payload.findByID({
        id: cartID,
        collection: cartsSlug,
        depth: 0,
        overrideAccess: true,
        req,
        select: { secret: true },
      })) as AnyDoc | undefined
    } catch (error) {
      // Payload throws NotFound when the cart has been deleted, and a cart that
      // is gone is the ordinary case here: the shop cleans old carts up, or the
      // identifier on the transaction points at nothing any more. A caller who
      // cannot prove the payment is theirs gets the same 403 as everyone else
      // rather than a 500 with a stack trace behind it.
      req.payload.logger.warn({
        err: error,
        msg: `${logPrefix}: cart ${cartID} could not be read while checking access to a payment, refusing the request`,
      })

      cart = undefined
    }

    // A constant-time comparison is not needed here: the secret is random and
    // long, and every attempt requires a separate network request.
    if (cart?.secret && String(cart.secret) === secret) {
      return
    }
  }

  throw notYours()
}
