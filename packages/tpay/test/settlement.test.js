/**
 * The two settlement paths against each other: the Tpay notification (and the
 * BLIK status poll), which settle through the shared core, and the buyer's
 * return, which the REAL plugin `confirm-order` handler settles through its own
 * `finalizeOrder`. Whatever the order of arrival, the end state must be one
 * order, one stock decrement, a cart marked as purchased, and no paid
 * notification acknowledged without an order behind it.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { confirmOrder } from '../dist/confirmOrder.js'
import { blikStatusEndpoint } from '../dist/endpoints/blik.js'
import { notificationsEndpoint } from '../dist/endpoints/notifications.js'
import { initiatePayment } from '../dist/initiatePayment.js'
import { notificationChecksum } from '../dist/verify.js'
import { confirmThroughPlugin } from './helpers/plugin.js'
import { makeReq, PayloadStub } from './helpers/payload-stub.js'

const MERCHANT_ID = '123456'
const SECURITY_CODE = 'test-code'
const SECRET = 'cart-secret-abc'
const EMAIL = 'customer@example.pl'

const seed = (payload, overrides = {}) => {
  payload.seed('carts', { id: 'carts-1', currency: 'PLN', secret: SECRET })
  payload.seed('products', { id: 'products-1', inventory: 5 })
  payload.seed('variants', { id: 'variants-1', inventory: 3 })

  return payload.seed('transactions', {
    id: 'transactions-1',
    amount: 1999,
    cart: 'carts-1',
    currency: 'PLN',
    customerEmail: EMAIL,
    items: [
      { product: 'products-1', quantity: 1 },
      { product: 'products-1', quantity: 2, variant: 'variants-1' },
    ],
    paymentMethod: 'tpay',
    status: 'pending',
    tpay: { transactionId: 'TR-1' },
    ...overrides,
  })
}

const paidClient = () => {
  const calls = []

  return {
    calls,
    client: {
      getTransaction: async (id) => {
        calls.push(id)

        return { amount: 19.99, currency: 'PLN', status: 'correct', transactionId: id }
      },
    },
  }
}

const notificationBody = () => {
  const base = {
    id: MERCHANT_ID,
    test_mode: '0',
    tr_amount: '19.99',
    tr_crc: 'transactions-1',
    tr_date: '2026-12-18 18:00:00',
    tr_desc: 'Order carts-1',
    tr_email: EMAIL,
    tr_error: 'none',
    tr_id: 'TR-1',
    tr_paid: '19.99',
    tr_status: 'TRUE',
  }

  return new URLSearchParams({
    ...base,
    md5sum: notificationChecksum(base, { merchantId: MERCHANT_ID, securityCode: SECURITY_CODE }),
  }).toString()
}

const notify = async (payload, props = {}) => {
  const endpoint = notificationsEndpoint({
    merchantId: MERCHANT_ID,
    securityCode: SECURITY_CODE,
    verifyJws: false,
    ...props,
  })
  const response = await endpoint.handler(makeReq(payload, { body: notificationBody() }))

  return { status: response.status, text: await response.text() }
}

const buyerReturns = (payload, client) =>
  confirmThroughPlugin({
    adapterConfirmOrder: confirmOrder({ client }),
    data: { cartID: 'carts-1', customerEmail: EMAIL, secret: SECRET, transactionID: 'transactions-1' },
    payload,
  })

const assertSettledOnce = (payload) => {
  assert.equal(payload.docs('orders').length, 1, 'exactly one order')
  assert.deepEqual(payload.docs('orders')[0].transactions, ['transactions-1'])
  assert.equal(payload.docs('products')[0].inventory, 4, 'product stock taken once')
  assert.equal(payload.docs('variants')[0].inventory, 1, 'variant stock taken once')
  assert.ok(payload.docs('carts')[0].purchasedAt, 'cart marked as purchased')
  assert.equal(payload.docs('transactions')[0].status, 'succeeded')
  assert.equal(payload.docs('transactions')[0].order, payload.docs('orders')[0].id)
}

describe('notification and buyer return, in every order of arrival', () => {
  it('notification first, then the buyer: TRUE, then 200 with the same order, stock taken once', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { calls, client } = paidClient()

    const notification = await notify(payload)
    assert.deepEqual(notification, { status: 200, text: 'TRUE' })
    assertSettledOnce(payload)

    const returned = await buyerReturns(payload, client)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assert.equal(returned.body.message, 'Order already confirmed')
    assert.equal(returned.body.orderID, payload.docs('orders')[0].id)
    assert.deepEqual(calls, [], 'Tpay is not asked about a transaction already settled')
    assertSettledOnce(payload)
  })

  it('buyer first, then the notification: 200, then TRUE, nothing settled twice', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = paidClient()

    const returned = await buyerReturns(payload, client)
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assert.equal(returned.body.message, 'Order confirmed successfully')
    assertSettledOnce(payload)

    assert.deepEqual(await notify(payload), { status: 200, text: 'TRUE' })
    assert.deepEqual(await notify(payload), { status: 200, text: 'TRUE' }, 'and a redelivery too')
    assertSettledOnce(payload)
  })

  it('both at once: one order, both answers successful', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = paidClient()

    const [notification, returned] = await Promise.all([notify(payload), buyerReturns(payload, client)])

    assert.deepEqual(notification, { status: 200, text: 'TRUE' })
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assertSettledOnce(payload)
  })

  it('a BLIK status poll racing the buyer return settles once', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = paidClient()
    const poll = blikStatusEndpoint({ client })

    const [polled, returned] = await Promise.all([
      poll.handler(makeReq(payload, { data: { secret: SECRET, transactionID: 'transactions-1' } })).then((r) => r.json()),
      buyerReturns(payload, client),
    ])

    assert.equal(polled.status, 'paid')
    assert.equal(returned.status, 200, JSON.stringify(returned.body))
    assertSettledOnce(payload)
  })
})

describe('a paid notification is never acknowledged without an order', () => {
  it('while the plugin is still settling, the notification answers FALSE; after it finishes, TRUE', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = paidClient()

    // Hold the plugin's settlement half way: claimed (`processing`), order not
    // written yet.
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

    const returning = buyerReturns(payload, client)

    while (payload.docs('transactions')[0].status !== 'processing') {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const early = await notify(payload, { settlementWaitTimeoutMs: 150 })
    assert.equal(early.status, 500, 'Tpay must deliver it again')
    assert.equal(early.text, 'FALSE')
    assert.equal(payload.docs('orders').length, 0)

    release()
    const returned = await returning
    assert.equal(returned.status, 200, JSON.stringify(returned.body))

    assert.deepEqual(await notify(payload), { status: 200, text: 'TRUE' })
    assertSettledOnce(payload)
  })

  it('a settlement that waits for the other path and sees it finish answers TRUE', async () => {
    const payload = new PayloadStub()
    seed(payload)
    const { client } = paidClient()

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

    const returning = buyerReturns(payload, client)

    while (payload.docs('transactions')[0].status !== 'processing') {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const notifying = notify(payload, { settlementWaitTimeoutMs: 5000 })
    setTimeout(release, 100)

    assert.deepEqual(await notifying, { status: 200, text: 'TRUE' })
    assert.equal((await returning).status, 200)
    assertSettledOnce(payload)
  })

  it('a settlement that fails half way answers FALSE and rolls back when the database has transactions', async () => {
    const payload = new PayloadStub()
    seed(payload)
    // The variant is gone: taking its stock fails after the order was written.
    payload.collection('variants').clear()

    const transactions = []
    payload.db.beginTransaction = async () => {
      transactions.push('begin')

      return 'tx-1'
    }
    payload.db.commitTransaction = async () => transactions.push('commit')
    payload.db.rollbackTransaction = async () => transactions.push('rollback')

    const result = await notify(payload)

    assert.equal(result.status, 500)
    assert.equal(result.text, 'FALSE')
    assert.deepEqual(transactions, ['begin', 'rollback'], 'the claim is rolled back, so a retry can settle it')
  })

  it('known-good: with database transactions a settlement commits once', async () => {
    const payload = new PayloadStub()
    seed(payload)

    const transactions = []
    payload.db.beginTransaction = async () => {
      transactions.push('begin')

      return 'tx-1'
    }
    payload.db.commitTransaction = async () => transactions.push('commit')
    payload.db.rollbackTransaction = async () => transactions.push('rollback')

    assert.deepEqual(await notify(payload), { status: 200, text: 'TRUE' })
    assert.deepEqual(transactions, ['begin', 'commit'])
    assertSettledOnce(payload)
  })
})

describe('after settlement', () => {
  it('the cart cannot start a second payment', async () => {
    const payload = new PayloadStub()
    seed(payload)
    await notify(payload)

    const calls = []
    const handler = initiatePayment({
      client: {
        createTransaction: async (request) => {
          calls.push(request)

          return { transactionId: 'TR-2', transactionPaymentUrl: 'https://pay.example/TR-2' }
        },
      },
      notificationUrl: 'https://shop.example/api/payments/tpay/notifications',
    })

    await assert.rejects(
      handler({
        data: {
          billingAddress: { city: 'Krakow', country: 'pl', firstName: 'Anna', lastName: 'Nowak', postalCode: '31-000' },
          cart: { id: 'carts-1', items: [{ product: 'products-1', quantity: 1 }], subtotal: 1999 },
          currency: 'PLN',
          customerEmail: EMAIL,
        },
        req: makeReq(payload),
        transactionsSlug: 'transactions',
      }),
      /already paid for/,
    )

    assert.equal(calls.length, 0)
  })

  it('a chargeback after settlement moves the transaction to refunded and keeps the order', async () => {
    const payload = new PayloadStub()
    seed(payload)
    await notify(payload)

    const base = {
      id: MERCHANT_ID,
      test_mode: '0',
      tr_amount: '19.99',
      tr_crc: 'transactions-1',
      tr_date: '2026-12-19 10:00:00',
      tr_desc: 'Order carts-1',
      tr_email: EMAIL,
      tr_error: 'none',
      tr_id: 'TR-1',
      tr_paid: '19.99',
      tr_status: 'CHARGEBACK',
    }
    const raw = new URLSearchParams({
      ...base,
      md5sum: notificationChecksum(base, { merchantId: MERCHANT_ID, securityCode: SECURITY_CODE }),
    }).toString()
    const endpoint = notificationsEndpoint({ merchantId: MERCHANT_ID, securityCode: SECURITY_CODE, verifyJws: false })
    const response = await endpoint.handler(makeReq(payload, { body: raw }))

    assert.equal(await response.text(), 'TRUE')
    assert.equal(payload.docs('transactions')[0].status, 'refunded')
    assert.equal(payload.docs('orders').length, 1)
  })
})
