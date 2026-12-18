import type { PayloadRequest } from 'payload'

import {
  AdapterError,
  assertTransactionAccess as coreAssertTransactionAccess,
} from '@wellmade-online/payload-ecommerce-core'

type AnyDoc = Record<string, any>

/**
 * Tpay's BLIK channel identifier. Measured 07.09.2026 by reading
 * `GET /transactions/channels` on the sandbox: channel `id: "64"`, group `id: "150"`,
 * `instantRedirection: false`.
 */
export const BLIK_CHANNEL_ID = 64

/** Tpay accepts a BLIK code only as a pay-by-link method with channel 64. */
export const BLIK_METHOD = 'pay_by_link'

/** A BLIK code has exactly this many digits. */
export const BLIK_TOKEN_LENGTH = 6

/**
 * A refusal decided by this package, with its HTTP status. It extends the core
 * `AdapterError`, so code that catches refusals checks `instanceof AdapterError`
 * and also sees the ones the shared core raises (the access gate).
 */
export class BlikError extends AdapterError {
  constructor(message: string, status = 400) {
    super(message, status)
    this.name = 'BlikError'
  }
}

/**
 * The buyer types the code out of their banking app, so it sometimes contains a
 * space or a hyphen. We strip everything but digits before checking anything.
 */
export const normalizeBlikToken = (raw: unknown): string =>
  typeof raw === 'string' || typeof raw === 'number' ? String(raw).replace(/\D/g, '') : ''

/**
 * We check the length here rather than waiting for Tpay's response, because a
 * BLIK code is single-use and valid for about two minutes: every needless
 * request eats into the time the buyer has to confirm it in the app.
 */
export const assertBlikToken = (raw: unknown): string => {
  const token = normalizeBlikToken(raw)

  if (!token) {
    throw new BlikError('A BLIK code is required.')
  }

  if (token.length !== BLIK_TOKEN_LENGTH) {
    throw new BlikError(`A BLIK code must be exactly ${BLIK_TOKEN_LENGTH} digits long.`)
  }

  return token
}

/**
 * Decides whether a request is allowed to touch this payment: the logged-in
 * owner of the transaction or the cart secret. The gate lives in the shared core
 * (`access.ts`); a refusal is a 403 `AdapterError`, the base class of
 * `BlikError`.
 */
export const assertTransactionAccess = (args: {
  cartsSlug: string
  req: PayloadRequest
  secret?: unknown
  transaction: AnyDoc
}): Promise<void> => coreAssertTransactionAccess({ ...args, logPrefix: 'Tpay' })
