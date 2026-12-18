import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { confirmOrder } from '../dist/confirmOrder.js'
import { confirmThroughPlugin } from './helpers/plugin.js'
import { makeReq, PayloadStub } from './helpers/payload-stub.js'

const SECRET = 'cart-secret-abc'
const EMAIL = 'customer@example.pl'

const seed = (payload, overrides = {}) => {
  payload.seed('carts', { id: 'carts-1', currency: 'PLN', secret: SECRET })
  payload.seed('products', { id: 'products-1', inventory: 5 })

  return payload.seed('transactions', {
    id: 'transactions-1',
    amount: 1999,
    cart: 'carts-1',
    currency: 'PLN',
    customerEmail: EMAIL,
    items: [{ product: 'products-1', quantity: 1 }],
    paymentMethod: 'tpay',
    status: 'pending',
    tpay: { transactionId: 'TR-1' },
    ...overrides,
  })
}

/** Tpay API stub: amount and currency matching the seeded transaction (19.99 PLN). */
const clientReturning = (status, extra = {}) => {
  const calls = []

  return {
    calls,
    client: {
      getTransaction: async (id) => {
        calls.push(id)

        return { amount: 19.99, currency: 'PLN', status, transactionId: id, ...extra }
      },
    },
  }
}

/** The buyer's return through the plugin's real `confirm-order` handler. */
const through = (payload, client, data = {}, user = undefined) =>
  confirmThroughPlugin({
    adapterConfirmOrder: confirmOrder({ client }),
    data: { cartID: 'carts-1', customerEmail: EMAIL, secret: SECRET, transactionID: 'transactions-1', ...data },
    payload,
    user,
  })

/**
 * The adapter called on its own, for refusals decided before anything is
 * settled. The plugin turns every adapter error into the same 500, so the
 * adapter's own answer (message, status) is measured here. A `finalizeOrder`
 * that is called at all fails the test.
 */
const direct = (payload, client, data, extra = {}) =>
  confirmOrder({ client })({
    data,
    finalizeOrder: async () => assert.fail('finalizeOrder must not be called on a refused confirmation'),
    req: makeReq(payload, extra),
  })

const stock = (payload) => payload.docs('products')[0].inventory

describe('order confirmation after the payer returns (through the plugin)', () => {
  it('asks Tpay for status and settles through the plugin when the payment is settled', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { calls, client } = clientReturning('correct')

    const result = await through(payload, client)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.deepEqual(calls, ['TR-1'], 'we take the status from the API, not from what the browser brought back')
    assert.equal(result.finalizeCalls, 1, 'the plugin requires exactly one finalizeOrder call')
    assert.equal(result.body.message, 'Order confirmed successfully')
    assert.equal(result.body.orderID, payload.docs('orders')[0].id)
    assert.equal(result.body.transactionID, 'transactions-1')
    assert.equal(payload.docs('orders').length, 1)
    assert.deepEqual(payload.docs('orders')[0].transactions, ['transactions-1'])
    assert.equal(payload.docs('transactions')[0].status, 'succeeded')
    assert.ok(payload.docs('carts')[0].purchasedAt)
    assert.equal(stock(payload), 4)
  })

  it('the order carries the data from the transaction, not from the request', async () => {
    const payload = new PayloadStub()
    seed(payload, { tpay: { shippingAddress: { city: 'Kraków' }, transactionId: 'TR-1' } })
    const { client } = clientReturning('correct')

    await through(payload, client, { shippingAddress: { city: 'Elsewhere' } })

    const order = payload.docs('orders')[0]
    assert.equal(order.amount, 1999)
    assert.equal(order.currency, 'PLN')
    assert.equal(order.customerEmail, EMAIL)
    assert.deepEqual(order.shippingAddress, { city: 'Kraków' })
    assert.equal(order.status, 'processing')
  })

  it('the browser return alone, without a settled payment, does not create an order', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('pending')

    const result = await through(payload, client)

    assert.equal(result.status, 500, 'the plugin answers every adapter error with the same 500')
    assert.match(result.adapterError.message, /not completed yet/)
    assert.equal(result.finalizeCalls, 0)
    assert.equal(payload.docs('orders').length, 0)
    assert.equal(payload.docs('transactions')[0].status, 'pending', 'a payment in progress stays in progress')
    assert.equal(stock(payload), 5)
  })

  it('a settled decline moves the transaction to failed', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('declined')

    const result = await through(payload, client)

    assert.match(result.adapterError.message, /not completed yet/)
    assert.equal(payload.docs('transactions')[0].status, 'failed')
  })

  it('a transaction marked failed whose payment did go through still gets its order', async () => {
    // A declined first attempt followed by a transfer that arrived: money in with
    // no order is the worst outcome, and the plugin settles only from pending.
    const payload = new PayloadStub()
    seed(payload, { status: 'failed' })
    const { client } = clientReturning('correct')

    const result = await through(payload, client)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(payload.docs('orders').length, 1)
    assert.equal(payload.docs('transactions')[0].status, 'succeeded')
  })

  it('when the notification settled it first, it returns the ready order without asking the API', async () => {
    const payload = new PayloadStub()
    seed(payload, { order: 'orders-1', status: 'succeeded' })
    payload.seed('orders', { id: 'orders-1', accessToken: 'owner-token', transactions: ['transactions-1'] })
    const { calls, client } = clientReturning('correct')

    const result = await through(payload, client)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.message, 'Order already confirmed')
    assert.equal(result.body.orderID, 'orders-1')
    assert.equal(result.body.accessToken, 'owner-token')
    assert.equal(result.finalizeCalls, 1, 'finalizeOrder is still called once; the plugin returns the canonical order')
    assert.deepEqual(calls, [], 'there is no point asking Tpay about a transaction already settled')
    assert.equal(payload.docs('orders').length, 1)
    assert.equal(stock(payload), 5, 'the settlement that created the order took the stock, not this call')
  })

  it('a repeated confirmation returns the same order and takes stock once', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct')

    const first = await through(payload, client)
    const second = await through(payload, client)
    const third = await through(payload, client)

    assert.equal(first.body.message, 'Order confirmed successfully')

    for (const repeat of [second, third]) {
      assert.equal(repeat.status, 200)
      assert.equal(repeat.body.message, 'Order already confirmed')
      assert.equal(repeat.body.orderID, first.body.orderID)
    }

    assert.equal(payload.docs('orders').length, 1)
    assert.equal(stock(payload), 4)
  })

  it('finds the transaction also by the Tpay identifier', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct')

    const result = await through(payload, client, { tpayTransactionID: 'TR-1', transactionID: undefined })

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.transactionID, 'transactions-1')
  })

  it('lets through the logged-in owner of the transaction without a secret', async () => {
    // known-good: a gate that never lets anyone through is equally broken
    const payload = new PayloadStub()
    seed(payload, { customer: 'users-7', customerEmail: undefined })
    const { client } = clientReturning('correct')

    const result = await through(payload, client, { customerEmail: undefined, secret: undefined }, { id: 'users-7' })

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(payload.docs('orders')[0].customer, 'users-7')
  })

  it('a payment with a different amount does not settle anything', async () => {
    const payload = new PayloadStub()
    seed(payload) // 1999 minor units
    const { client } = clientReturning('correct', { amount: 1.0 })

    const result = await through(payload, client)

    assert.equal(result.status, 500)
    assert.match(result.adapterError.message, /amount does not match/)
    assert.equal(result.finalizeCalls, 0)
    assert.equal(payload.docs('orders').length, 0)
    assert.equal(payload.docs('transactions')[0].status, 'pending')
    assert.equal(stock(payload), 5)
  })

  it('a payment in a different currency does not settle anything', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct', { currency: 'EUR' })

    const result = await through(payload, client)

    assert.match(result.adapterError.message, /currency does not match/)
    assert.equal(payload.docs('orders').length, 0)
  })

  it('an API response without an amount is a refusal, not a bypass of the check', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct', { amount: undefined })

    const result = await through(payload, client)

    assert.match(result.adapterError.message, /amount does not match/)
    assert.equal(payload.docs('orders').length, 0)
  })

  it('a transaction in a currency with another minor unit cannot pass the amount gate', async () => {
    // 1999 minor units of a zero decimal currency is 1999 yen, but the outgoing
    // side would have sent 19.99 and this gate used to scale the answer back by
    // the same wrong power of ten and call it a match.
    const payload = new PayloadStub()
    seed(payload, { currency: 'JPY' })
    const { client } = clientReturning('correct', { amount: 19.99, currency: 'JPY' })

    const result = await through(payload, client)

    assert.match(result.adapterError.message, /two decimal currencies only/)
    assert.equal(payload.docs('orders').length, 0)
    assert.equal(payload.docs('transactions')[0].status, 'pending')
  })
})

describe('refusals decided by the adapter before anything is settled', () => {
  it('without an identifier and for an unknown transaction it ends in an error', async () => {
    const payload = new PayloadStub()
    const { client } = clientReturning('correct')

    await assert.rejects(direct(payload, client, {}), /transactionID or tpayTransactionID is required/)
    await assert.rejects(direct(payload, client, { transactionID: 'missing' }), /not allowed/)
  })

  it("an unknown transaction and somebody else's transaction give the same answer", async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct')

    const messages = []

    for (const data of [{ transactionID: 'transactions-404' }, { transactionID: 'transactions-1' }]) {
      await direct(payload, client, data).then(
        () => assert.fail('the confirmation should have been refused'),
        (error) => messages.push({ message: error.message, status: error.status }),
      )
    }

    // Identifiers are consecutive integers. Two different messages would let a
    // stranger walk the range and learn which transactions exist.
    assert.equal(messages[0].message, messages[1].message)
    assert.equal(messages[0].status, 403)
    assert.equal(messages[1].status, 403)
  })

  it('a deleted cart is a refusal, not a crash', async () => {
    const payload = new PayloadStub()
    seed(payload)
    // The transaction points at a cart that no longer exists, which is what a
    // shop cleaning up old carts leaves behind.
    payload.collection('carts').clear()
    const { calls, client } = clientReturning('correct')

    await direct(payload, client, { secret: SECRET, transactionID: 'transactions-1' }).then(
      () => assert.fail('the confirmation should have been refused'),
      (error) => {
        assert.match(error.message, /not allowed/)
        assert.equal(error.status, 403, 'a missing cart must not become a crash')
      },
    )

    assert.deepEqual(calls, [], 'and Tpay is not asked anything')
    assert.equal(payload.docs('orders').length, 0)
  })

  it('does not close a transaction lacking a Tpay identifier using proof supplied in the request', async () => {
    const payload = new PayloadStub()
    // The window between `create` and saving the Tpay identifier: the document exists, the identifier does not.
    seed(payload, { amount: 149000, tpay: {} })
    const { calls, client } = clientReturning('correct', { amount: 1490 })

    await assert.rejects(
      // proof of payment for OUR OWN cheap transaction substituted for the expensive one
      direct(payload, client, { cartID: 'carts-1', secret: SECRET, tpayTransactionID: 'TR-CHEAP', transactionID: 'transactions-1' }),
      /no Tpay transaction ID/,
    )

    assert.deepEqual(calls, [], 'an identifier from the request body must not reach the API as proof')
    assert.equal(payload.docs('orders').length, 0)
    assert.equal(payload.docs('transactions')[0].status, 'pending')
  })

  it('rejects confirmation without a cart secret and without a logged-in owner', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { calls, client } = clientReturning('correct')

    await assert.rejects(direct(payload, client, { transactionID: 'transactions-1' }), /not allowed/)
    await assert.rejects(
      direct(payload, client, { secret: 'attacker-secret', transactionID: 'transactions-1' }),
      /not allowed/,
    )

    assert.deepEqual(calls, [], 'without a right to the transaction we do not even ask Tpay')
    assert.equal(payload.docs('orders').length, 0)
  })

  it('a transaction already settled is also behind the gate - orderID and accessToken do not leak', async () => {
    const payload = new PayloadStub()
    payload.seed('orders', { id: 'orders-1', accessToken: 'owner-token', transactions: ['transactions-1'] })
    seed(payload, { order: 'orders-1', status: 'succeeded' })
    const { client } = clientReturning('correct')

    await assert.rejects(
      direct(payload, client, { secret: 'attacker-secret', transactionID: 'transactions-1' }),
      /not allowed/,
    )
  })

  it('a confirmation naming another cart than the one the transaction was paid for is refused', async () => {
    // The plugin marks the cart named in the request as purchased, so that cart
    // has to be this transaction's.
    const payload = new PayloadStub()
    seed(payload)
    payload.seed('carts', { id: 'carts-2', currency: 'PLN', secret: 'other' })
    const { calls, client } = clientReturning('correct')

    await assert.rejects(
      direct(payload, client, { cartID: 'carts-2', secret: SECRET, transactionID: 'transactions-1' }),
      (error) => error.status === 403,
    )

    assert.deepEqual(calls, [])
    assert.equal(payload.docs('orders').length, 0)
  })

  it('on a plugin older than 3.90 (no finalizeOrder) it says so instead of settling on its own', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = clientReturning('correct')

    await assert.rejects(
      confirmOrder({ client })({
        data: { cartID: 'carts-1', secret: SECRET, transactionID: 'transactions-1' },
        req: makeReq(payload),
      }),
      /requires @payloadcms\/plugin-ecommerce 3\.90\.0 or later/,
    )

    assert.equal(payload.docs('orders').length, 0)
  })
})

describe('instrument check: the plugin handler in these tests enforces the 3.90 contract', () => {
  it('known-bad: an adapter that answers without calling finalizeOrder gets the 500 that Tpay 0.1.0 got', async () => {
    const payload = new PayloadStub()
    seed(payload)

    const result = await confirmThroughPlugin({
      adapterConfirmOrder: async () => ({ message: 'Order confirmed successfully', orderID: 'orders-x', transactionID: 'transactions-1' }),
      data: { cartID: 'carts-1', customerEmail: EMAIL, secret: SECRET, transactionID: 'transactions-1' },
      payload,
    })

    assert.equal(result.status, 500)
    assert.deepEqual(result.body, { message: 'Error confirming order.' })
    assert.ok(payload.logs.error.some((entry) => /did not finalize the order/.test(String(entry.err?.message))))
  })
})
