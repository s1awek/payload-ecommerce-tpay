import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MollieFake } from './helpers/mollie-fake.js'
import {
  assertNotSettled,
  assertSettledOnce,
  buyerReturns,
  confirmDirect,
  EMAIL,
  PAYMENT_ID,
  SECRET,
  seedShop,
  transaction,
  webhook,
} from './helpers/shop.js'

describe('the buyer returns from Mollie (through the plugin)', () => {
  it('a paid payment: Mollie is asked, one order, stock taken once, cart purchased', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.finalizeCalls, 1, 'the plugin requires exactly one finalizeOrder call')
    assert.equal(result.body.message, 'Order confirmed successfully')
    assert.equal(result.body.orderID, payload.docs('orders')[0].id)
    assert.deepEqual(
      fake.gets().map((r) => r.pathname),
      [`/v2/payments/${PAYMENT_ID}`],
      'the status comes from the API, not from the return address',
    )
    assertSettledOnce(payload)
  })

  it('the order carries the transaction\'s data, not the request\'s', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    await buyerReturns(payload, fake, { shippingAddress: { city: 'Elsewhere' } })

    const order = payload.docs('orders')[0]
    assert.equal(order.amount, 1999)
    assert.equal(order.currency, 'PLN')
    assert.equal(order.customerEmail, EMAIL)
    assert.deepEqual(order.shippingAddress, { city: 'Gdańsk' })
    assert.equal(order.status, 'processing')
  })

  for (const status of ['open', 'pending', 'authorized']) {
    it(`a payment still ${status}: no order, the transaction stays pending`, async () => {
      const { fake, payload } = seedShop({ payment: { status } })

      const result = await buyerReturns(payload, fake)

      assert.equal(result.status, 500, 'the plugin answers every adapter error with the same 500')
      assert.match(result.adapterError.message, new RegExp(`not completed yet \\(Mollie status: ${status}\\)`))
      assert.equal(result.finalizeCalls, 0)
      assert.equal(transaction(payload).status, 'pending')
      assertNotSettled(payload)
    })
  }

  for (const [mollie, plugin] of [
    ['canceled', 'cancelled'],
    ['expired', 'expired'],
    ['failed', 'failed'],
  ]) {
    it(`a ${mollie} payment: no order, the transaction becomes ${plugin}`, async () => {
      const { fake, payload } = seedShop({ payment: { status: mollie } })

      const result = await buyerReturns(payload, fake)

      assert.equal(result.status, 500)
      assert.equal(result.finalizeCalls, 0)
      assert.equal(transaction(payload).status, plugin)
      assertNotSettled(payload)
    })
  }

  it('a paid payment for a different amount does not settle', async () => {
    const { fake, payload } = seedShop({ payment: { amount: { currency: 'PLN', value: '0.01' }, status: 'paid' } })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 500)
    assert.match(result.adapterError.message, /amount/i)
    assert.equal(result.finalizeCalls, 0)
    assert.equal(transaction(payload).status, 'pending')
    assertNotSettled(payload)
  })

  it('a paid payment in a different currency does not settle', async () => {
    const { fake, payload } = seedShop({ payment: { amount: { currency: 'EUR', value: '19.99' }, status: 'paid' } })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 500)
    assert.match(result.adapterError.message, /currency/i)
    assertNotSettled(payload)
  })

  it('a live mode payment does not settle a shop running a test key', async () => {
    const { fake, payload } = seedShop({ payment: { mode: 'live', status: 'paid' } })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 500)
    assert.match(result.adapterError.message, /live mode payment, and this shop runs a test key/)
    assertNotSettled(payload)
  })

  it('the proof is the payment recorded on the transaction, not one named in the request', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'open' } })
    fake.add({ id: 'tr_cheap1', status: 'paid' })

    const result = await buyerReturns(payload, fake, { molliePaymentID: 'tr_cheap1' })

    assert.equal(result.status, 500)
    assert.deepEqual(
      fake.gets().map((r) => r.pathname),
      [`/v2/payments/${PAYMENT_ID}`],
    )
    assertNotSettled(payload)
  })

  it('a repeated return answers with the same order and asks Mollie nothing new', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const first = await buyerReturns(payload, fake)
    const again = await buyerReturns(payload, fake)

    assert.equal(again.status, 200, JSON.stringify(again.body))
    assert.equal(again.body.message, 'Order already confirmed')
    assert.equal(again.body.orderID, first.body.orderID)
    assert.equal(fake.gets().length, 1)
    assertSettledOnce(payload)
  })

  it('a fully refunded payment is refused with 409 and the transaction becomes refunded', async () => {
    const { fake, payload } = seedShop({
      payment: { amountRefunded: { currency: 'PLN', value: '19.99' }, status: 'paid' },
    })

    await assert.rejects(
      confirmDirect(payload, fake, { cartID: 'carts-1', secret: SECRET, transactionID: 'transactions-1' }),
      (error) => error.status === 409 && /refunded/.test(error.message),
    )
    assert.equal(transaction(payload).status, 'refunded')
    assertNotSettled(payload)
  })

  it('a partly refunded payment still settles', async () => {
    const { fake, payload } = seedShop({
      payment: { amountRefunded: { currency: 'PLN', value: '5.00' }, status: 'paid' },
    })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assertSettledOnce(payload)
  })

  it('when Mollie cannot be reached, nothing is settled and no API detail leaks into the error', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    fake.failGet = 'network'

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 500)
    assert.doesNotMatch(result.adapterError.message, /api\.mollie|test_/)
    assertNotSettled(payload)
  })
})

describe('who may confirm', () => {
  it('somebody else\'s transaction and a nonexistent one get the same 403', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const wrongSecret = await confirmDirect(payload, fake, {
      cartID: 'carts-1',
      secret: 'guess',
      transactionID: 'transactions-1',
    }).catch((error) => error)
    const missing = await confirmDirect(payload, fake, {
      cartID: 'carts-1',
      secret: SECRET,
      transactionID: 'transactions-999',
    }).catch((error) => error)

    assert.equal(wrongSecret.status, 403)
    assert.equal(missing.status, 403)
    assert.equal(wrongSecret.message, missing.message)
    assert.equal(fake.gets().length, 0, 'Mollie is not asked on behalf of a stranger')
    assertNotSettled(payload)
  })

  it('another provider\'s transaction is not confirmed here', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' }, transaction: { paymentMethod: 'tpay' } })

    const error = await confirmDirect(payload, fake, {
      cartID: 'carts-1',
      secret: SECRET,
      transactionID: 'transactions-1',
    }).catch((e) => e)

    assert.equal(error.status, 403)
    assertNotSettled(payload)
  })

  it('the logged-in owner confirms without the cart secret', async () => {
    const { fake, payload } = seedShop({
      payment: { status: 'paid' },
      transaction: { customer: 'users-7', customerEmail: undefined },
    })

    const result = await buyerReturns(payload, fake, { secret: undefined }, { user: { id: 'users-7' } })

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assertSettledOnce(payload)
  })

  it('a request without any identifier is refused before anything is read', async () => {
    const { fake, payload } = seedShop()

    await assert.rejects(confirmDirect(payload, fake, { cartID: 'carts-1', secret: SECRET }), /transactionID or molliePaymentID/)
    assert.equal(fake.requests.length, 0)
  })

  it('the transaction can be found by its Mollie payment id', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const result = await buyerReturns(payload, fake, { molliePaymentID: PAYMENT_ID, transactionID: undefined })

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assertSettledOnce(payload)
  })
})

describe('a return after the webhook', () => {
  it('already settled by the webhook: the same order, Mollie is not asked again', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    assert.equal(await webhook(payload, fake), 200)
    const getsAfterWebhook = fake.gets().length

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.message, 'Order already confirmed')
    assert.equal(fake.gets().length, getsAfterWebhook)
    assertSettledOnce(payload)
  })

  it('the webhook recorded expiry; the return then reports it and settles nothing', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'expired' } })

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'expired')

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 500)
    assert.equal(transaction(payload).status, 'expired')
    assertNotSettled(payload)
  })
})

describe('known-good control for the mode check', () => {
  it('a live payment settles a shop running a live key', async () => {
    const fake = new MollieFake({ mode: 'live' })
    const { payload } = seedShop({ fake, payment: { status: 'paid' } })

    const result = await buyerReturns(payload, fake)

    assert.equal(result.status, 200, JSON.stringify(result.body))
    assertSettledOnce(payload)
  })
})
