/**
 * Mollie's webhook against the shop, and the webhook against the buyer's
 * return in every order of arrival. The webhook body carries only `id=tr_...`
 * and no signature, so everything here rests on what the Mollie API answers
 * for that id with the shop's own key.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { webhookEndpoint } from '../dist/endpoints/webhook.js'
import { MollieFake } from './helpers/mollie-fake.js'
import { makeReq } from './helpers/payload-stub.js'
import {
  assertNotSettled,
  assertSettledOnce,
  buyerReturns,
  PAYMENT_ID,
  seedShop,
  transaction,
  webhook,
} from './helpers/shop.js'

describe('what the webhook ignores, with 200', () => {
  it('an id Mollie does not know: 200, nothing written', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    assert.equal(await webhook(payload, fake, { body: 'id=tr_unknown9' }), 200)
    assert.equal(transaction(payload).status, 'pending')
    assertNotSettled(payload)
  })

  for (const body of ['', 'id=', 'id=not-a-payment', 'id=tr_', 'foo=bar', `id=${PAYMENT_ID}%27%20OR%201%3D1`]) {
    it(`a malformed body (${JSON.stringify(body)}): 200, Mollie not asked`, async () => {
      const { fake, payload } = seedShop({ payment: { status: 'paid' } })

      assert.equal(await webhook(payload, fake, { body }), 200)
      assert.equal(fake.requests.length, 0)
      assertNotSettled(payload)
    })
  }

  it('a payment Mollie knows but no transaction here matches: 200, nothing written', async () => {
    const { fake, payload } = seedShop()
    fake.add({ id: 'tr_other1', metadata: { transactionID: 'transactions-77' }, status: 'paid' })

    assert.equal(await webhook(payload, fake, { body: 'id=tr_other1' }), 200)
    assertNotSettled(payload)
  })

  it('a live mode payment in a shop running a test key: 200, nothing written', async () => {
    const { fake, payload } = seedShop({ payment: { mode: 'live', status: 'paid' } })

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'pending')
    assertNotSettled(payload)
    assert.ok(payload.logs.error.some((e) => /live mode payment/.test(String(e))))
  })

  it('a paid payment for a different amount: 200 (a retry reads the same), no order, reason logged', async () => {
    const { fake, payload } = seedShop({ payment: { amount: { currency: 'PLN', value: '0.01' }, status: 'paid' } })

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'pending')
    assertNotSettled(payload)
    assert.ok(payload.logs.error.some((e) => /does not match transaction/.test(e.msg ?? '')))
  })

  it('another provider\'s transaction is never touched, even when the metadata points at it', async () => {
    const { fake, payload } = seedShop({ transaction: { mollie: undefined, paymentMethod: 'tpay' } })
    fake.setStatus(PAYMENT_ID, 'paid')

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'pending')
    assertNotSettled(payload)
  })

  it('a payment still open, pending or authorized: 200, the transaction stays pending', async () => {
    for (const status of ['open', 'pending', 'authorized']) {
      const { fake, payload } = seedShop({ payment: { status } })

      assert.equal(await webhook(payload, fake), 200)
      assert.equal(transaction(payload).status, 'pending', status)
      assertNotSettled(payload)
    }
  })
})

describe('what the webhook records', () => {
  it('paid: one order, stock taken once, 200', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    assert.equal(await webhook(payload, fake), 200)
    assertSettledOnce(payload)
    assert.deepEqual(payload.docs('orders')[0].shippingAddress, { city: 'Gdańsk' })
  })

  it('a replayed webhook: 200 every time, still one order', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    for (let i = 0; i < 4; i += 1) {
      assert.equal(await webhook(payload, fake), 200)
    }
    assertSettledOnce(payload)
  })

  it('replayed webhooks at the same moment: still one order', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const statuses = await Promise.all([webhook(payload, fake), webhook(payload, fake), webhook(payload, fake)])

    assert.deepEqual(statuses, [200, 200, 200])
    assertSettledOnce(payload)
  })

  for (const [mollie, plugin] of [
    ['canceled', 'cancelled'],
    ['expired', 'expired'],
    ['failed', 'failed'],
  ]) {
    it(`${mollie}: the transaction becomes ${plugin}, 200`, async () => {
      const { fake, payload } = seedShop({ payment: { status: mollie } })

      assert.equal(await webhook(payload, fake), 200)
      assert.equal(transaction(payload).status, plugin)
      assertNotSettled(payload)
    })
  }

  it('expired, then paid after all: the transaction is reopened and settled once', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'expired' } })

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'expired')

    fake.setStatus(PAYMENT_ID, 'paid')
    assert.equal(await webhook(payload, fake), 200)
    assertSettledOnce(payload)
  })

  it('a settled transaction is never moved back to failed, cancelled or expired', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    assert.equal(await webhook(payload, fake), 200)

    for (const status of ['failed', 'canceled', 'expired']) {
      fake.setStatus(PAYMENT_ID, status)
      assert.equal(await webhook(payload, fake), 200)
      assert.equal(transaction(payload).status, 'succeeded', status)
    }
    assertSettledOnce(payload)
  })

  it('a full refund after settlement: refunded, the order stays', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    assert.equal(await webhook(payload, fake), 200)

    fake.setStatus(PAYMENT_ID, 'paid', { amountRefunded: { currency: 'PLN', value: '19.99' } })
    assert.equal(await webhook(payload, fake), 200)

    assert.equal(transaction(payload).status, 'refunded')
    assert.equal(payload.docs('orders').length, 1)
  })

  it('a full chargeback after settlement: refunded', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    assert.equal(await webhook(payload, fake), 200)

    fake.setStatus(PAYMENT_ID, 'paid', { amountChargedBack: { currency: 'PLN', value: '19.99' } })
    assert.equal(await webhook(payload, fake), 200)

    assert.equal(transaction(payload).status, 'refunded')
  })

  it('a partial refund leaves the transaction succeeded', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    assert.equal(await webhook(payload, fake), 200)

    fake.setStatus(PAYMENT_ID, 'paid', { amountRefunded: { currency: 'PLN', value: '5.00' } })
    assert.equal(await webhook(payload, fake), 200)

    assert.equal(transaction(payload).status, 'succeeded')
  })

  it('a refunded transaction is not settled by a later paid webhook', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' }, transaction: { status: 'refunded' } })

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(transaction(payload).status, 'refunded')
    assertNotSettled(payload)
  })

  it('the payment id was never written back: the metadata finds the transaction', async () => {
    const { fake, payload } = seedShop({ transaction: { mollie: {} } })
    fake.setStatus(PAYMENT_ID, 'paid')

    assert.equal(await webhook(payload, fake), 200)
    assertSettledOnce(payload)
  })

  it('the metadata cannot redirect a payment to a transaction that has a payment of its own', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' }, transaction: { mollie: { paymentId: 'tr_other2' } } })

    assert.equal(await webhook(payload, fake), 200)
    assertNotSettled(payload)
  })
})

describe('when the webhook asks Mollie to call again', () => {
  it('Mollie unreachable: 503, nothing written', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    fake.failGet = 'network'

    assert.equal(await webhook(payload, fake), 503)
    assertNotSettled(payload)
  })

  it('Mollie rate limiting or failing: 503', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    fake.failGet = { body: { detail: 'Too many requests', status: 429 }, status: 429 }

    assert.equal(await webhook(payload, fake), 503)
    assertNotSettled(payload)
  })

  it('a paid payment whose settlement fails half way: 500, and the claim is rolled back', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    payload.collection('variants').clear()

    const log = []
    payload.db.beginTransaction = async () => {
      log.push('begin')

      return 'tx-1'
    }
    payload.db.commitTransaction = async () => log.push('commit')
    payload.db.rollbackTransaction = async () => log.push('rollback')

    assert.equal(await webhook(payload, fake), 500)
    assert.deepEqual(log, ['begin', 'rollback'])
  })

  it('known-good: with database transactions a paid webhook commits once', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const log = []
    payload.db.beginTransaction = async () => {
      log.push('begin')

      return 'tx-1'
    }
    payload.db.commitTransaction = async () => log.push('commit')
    payload.db.rollbackTransaction = async () => log.push('rollback')

    assert.equal(await webhook(payload, fake), 200)
    assert.deepEqual(log, ['begin', 'commit'])
    assertSettledOnce(payload)
  })

  it('the transactions cannot be read: 500', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })
    payload.find = async () => {
      throw new Error('database down')
    }

    assert.equal(await webhook(payload, fake), 500)
  })

  it('the webhook reads Mollie with its own, shorter timeout', async () => {
    const { payload } = seedShop()
    let signal
    const client = new MollieFake().client()
    client.getPayment = async (id, options) => {
      signal = options?.timeoutMs

      throw new Error('stop here')
    }

    const response = await webhookEndpoint({ client, webhookTimeoutMs: 1234 }).handler(
      makeReq(payload, { body: `id=${PAYMENT_ID}` }),
    )

    assert.equal(response.status, 503)
    assert.equal(signal, 1234)
  })
})

describe('webhook and buyer return, in every order of arrival', () => {
  it('webhook first, then the buyer: the same order, Mollie not asked by the return', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    assert.equal(await webhook(payload, fake), 200)
    const gets = fake.gets().length

    const returned = await buyerReturns(payload, fake)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assert.equal(returned.body.message, 'Order already confirmed')
    assert.equal(fake.gets().length, gets)
    assertSettledOnce(payload)
  })

  it('buyer first, then the webhook (and a redelivery): nothing settled twice', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const returned = await buyerReturns(payload, fake)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assert.equal(returned.body.message, 'Order confirmed successfully')

    assert.equal(await webhook(payload, fake), 200)
    assert.equal(await webhook(payload, fake), 200)
    assertSettledOnce(payload)
  })

  it('both at once: one order, both answers successful', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const [hook, returned] = await Promise.all([webhook(payload, fake), buyerReturns(payload, fake)])

    assert.equal(hook, 200)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assertSettledOnce(payload)
  })

  it('both at once, the other way round: one order', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    const [returned, hook] = await Promise.all([buyerReturns(payload, fake), webhook(payload, fake)])

    assert.equal(hook, 200)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assertSettledOnce(payload)
  })

  it('while the buyer\'s return is still settling, the webhook asks to be called again; later it answers 200', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const create = payload.create.bind(payload)
    payload.create = async (args) => {
      if (args.collection === 'orders') {
        await gate
      }

      return await create(args)
    }

    const returning = buyerReturns(payload, fake)

    while (transaction(payload).status !== 'processing') {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    assert.equal(await webhook(payload, fake, { settlementWaitTimeoutMs: 150 }), 500, 'Mollie must call again')
    assert.equal(payload.docs('orders').length, 0)

    release()
    assert.equal((await returning).status, 200)

    assert.equal(await webhook(payload, fake), 200)
    assertSettledOnce(payload)
  })

  it('a webhook that waits and sees the return finish answers 200', async () => {
    const { fake, payload } = seedShop({ payment: { status: 'paid' } })

    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const create = payload.create.bind(payload)
    payload.create = async (args) => {
      if (args.collection === 'orders') {
        await gate
      }

      return await create(args)
    }

    const returning = buyerReturns(payload, fake)

    while (transaction(payload).status !== 'processing') {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const hooking = webhook(payload, fake, { settlementWaitTimeoutMs: 5000 })
    setTimeout(release, 100)

    assert.equal(await hooking, 200)
    assert.equal((await returning).status, 200)
    assertSettledOnce(payload)
  })
})
