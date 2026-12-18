/**
 * A seeded shop for the settlement tests: one cart, a product and a variant
 * with stock, and a pending Mollie transaction whose payment exists in the
 * Mollie fake. Plus the two ways a payment reaches the shop: Mollie's webhook
 * and the buyer's return through the plugin's real `confirm-order` handler.
 */
import assert from 'node:assert/strict'

import { confirmOrder } from '../../dist/confirmOrder.js'
import { webhookEndpoint } from '../../dist/endpoints/webhook.js'
import { MollieFake } from './mollie-fake.js'
import { confirmThroughPlugin } from './plugin.js'
import { makeReq, PayloadStub } from './payload-stub.js'

export const SECRET = 'cart-secret-abc'
export const EMAIL = 'customer@example.pl'
export const PAYMENT_ID = 'tr_abc123'

export const seedShop = ({ fake = new MollieFake(), payload = new PayloadStub(), payment = {}, transaction = {} } = {}) => {
  payload.seed('carts', { id: 'carts-1', currency: 'PLN', secret: SECRET })
  payload.seed('products', { id: 'products-1', inventory: 5 })
  payload.seed('variants', { id: 'variants-1', inventory: 3 })
  payload.seed('transactions', {
    id: 'transactions-1',
    amount: 1999,
    cart: 'carts-1',
    currency: 'PLN',
    customerEmail: EMAIL,
    items: [
      { product: 'products-1', quantity: 1 },
      { product: 'products-1', quantity: 2, variant: 'variants-1' },
    ],
    mollie: { mode: 'test', paymentId: PAYMENT_ID, shippingAddress: { city: 'Gdańsk' } },
    paymentMethod: 'mollie',
    status: 'pending',
    ...transaction,
  })
  fake.add({ id: PAYMENT_ID, metadata: { transactionID: 'transactions-1' }, ...payment })

  return { fake, payload }
}

/** Mollie calls the webhook: `id=<payment id>`, form-encoded, nothing else. */
export const webhook = async (payload, fake, { body = `id=${PAYMENT_ID}`, client, ...props } = {}) => {
  const endpoint = webhookEndpoint({ client: client ?? fake.client(), ...props })
  const response = await endpoint.handler(makeReq(payload, { body }))

  return response.status
}

/** The buyer comes back from Mollie's page, through the plugin. */
export const buyerReturns = (payload, fake, data = {}, { client, user } = {}) =>
  confirmThroughPlugin({
    adapterConfirmOrder: confirmOrder({ client: client ?? fake.client() }),
    data: { cartID: 'carts-1', customerEmail: EMAIL, secret: SECRET, transactionID: 'transactions-1', ...data },
    payload,
    user,
  })

/**
 * The adapter's own `confirmOrder`, for refusals decided before anything is
 * settled: the plugin turns every adapter error into the same 500, so the
 * adapter's message and status are measured here.
 */
export const confirmDirect = (payload, fake, data, extra = {}) =>
  confirmOrder({ client: fake.client() })({
    data,
    finalizeOrder: async () => assert.fail('finalizeOrder must not be called on a refused confirmation'),
    req: makeReq(payload, extra),
  })

export const transaction = (payload) => payload.docs('transactions')[0]

export const assertNotSettled = (payload) => {
  assert.equal(payload.docs('orders').length, 0, 'no order')
  assert.equal(payload.docs('products')[0].inventory, 5, 'product stock untouched')
  assert.equal(payload.docs('variants')[0].inventory, 3, 'variant stock untouched')
  assert.equal(payload.docs('carts')[0].purchasedAt, undefined, 'cart not purchased')
}

export const assertSettledOnce = (payload) => {
  assert.equal(payload.docs('orders').length, 1, 'exactly one order')
  assert.deepEqual(payload.docs('orders')[0].transactions, ['transactions-1'])
  assert.equal(payload.docs('products')[0].inventory, 4, 'product stock taken once')
  assert.equal(payload.docs('variants')[0].inventory, 1, 'variant stock taken once')
  assert.ok(payload.docs('carts')[0].purchasedAt, 'cart marked as purchased')
  assert.equal(transaction(payload).status, 'succeeded')
  assert.equal(transaction(payload).order, payload.docs('orders')[0].id)
}
