import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AdapterError,
  apiAmountToMinor,
  assertAmountMatches,
  assertCartNotPurchased,
  assertTransactionAccess,
  buildOrderData,
  confirmWithPlugin,
  decimalStringToMinor,
  isTransientTransactionConflict,
  isTwoDecimalCurrency,
  markTransactionStatus,
  NOT_YOURS_MESSAGE,
  RemoteMismatchError,
  reopenForSettlement,
  settleTransaction,
  SettlementPendingError,
  transactionStatusEndpoint,
} from '../dist/index.js'
import { makeReq, PayloadStub } from './payload-stub.js'

// The Tpay package's own suite covers the core through the real plugin handler
// with the group `tpay`. These tests pin what the provider packages rely on when
// they pass a DIFFERENT group: nothing in the core may still assume `tpay`.
const GROUP = 'mollie'

const seed = (payload, overrides = {}) => {
  payload.seed('carts', { id: 'carts-1', secret: 's3cret' })
  payload.seed('products', { id: 'products-1', inventory: 5 })

  return payload.seed('transactions', {
    id: 'transactions-1',
    amount: 1999,
    cart: 'carts-1',
    currency: 'EUR',
    customerEmail: 'customer@example.com',
    items: [{ product: 'products-1', quantity: 2 }],
    paymentMethod: GROUP,
    status: 'pending',
    [GROUP]: { paymentId: 'tr_test', shippingAddress: { city: 'Utrecht' } },
    ...overrides,
  })
}

const settle = (payload, transaction, extra = {}) =>
  settleTransaction({
    orderData: buildOrderData({ group: GROUP, transaction }),
    req: makeReq(payload),
    transactionID: transaction.id,
    ...extra,
  })

describe('settleTransaction mirrors the plugin settlement', () => {
  it('claims, creates one order, marks the cart, takes stock and closes the transaction', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)

    const result = await settle(payload, transaction)

    assert.equal(result.settled, true)
    const [order] = payload.docs('orders')
    assert.equal(payload.docs('orders').length, 1)
    assert.deepEqual(order.transactions, ['transactions-1'])
    assert.deepEqual(order.shippingAddress, { city: 'Utrecht' }, 'shipping snapshot from the named group')
    assert.equal(order.customerEmail, 'customer@example.com')
    assert.equal(order.status, 'processing')
    assert.ok(payload.docs('carts')[0].purchasedAt)
    assert.equal(payload.docs('products')[0].inventory, 3)
    assert.equal(payload.docs('transactions')[0].status, 'succeeded')
    assert.equal(payload.docs('transactions')[0].order, order.id)
  })

  it('a second call returns the canonical order and takes nothing twice', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)

    const first = await settle(payload, transaction)
    const second = await settle(payload, transaction)

    assert.equal(second.settled, false)
    assert.equal(second.order.id, first.order.id)
    assert.equal(payload.docs('orders').length, 1)
    assert.equal(payload.docs('products')[0].inventory, 3)
  })

  it('a loser waits for the winner and returns its order', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'processing' })

    setTimeout(() => {
      const order = payload.seed('orders', { id: 'orders-9', transactions: ['transactions-1'] })
      payload.collection('transactions').set('transactions-1', {
        ...payload.docs('transactions')[0],
        order: order.id,
        status: 'succeeded',
      })
    }, 30)

    const result = await settle(payload, transaction, { pollIntervalMs: 5, waitTimeoutMs: 2000 })

    assert.equal(result.settled, false)
    assert.equal(result.order.id, 'orders-9')
    assert.equal(payload.docs('products')[0].inventory, 5, 'the loser takes no stock')
  })

  it('a loser that waits in vain throws instead of reporting success', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'processing' })

    await assert.rejects(
      settle(payload, transaction, { pollIntervalMs: 5, waitTimeoutMs: 40 }),
      SettlementPendingError,
    )
    assert.equal(payload.docs('orders').length, 0)
  })

  it('a transaction that is not pending is not settled; reopened, it is', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'failed' })

    await assert.rejects(settle(payload, transaction, { waitTimeoutMs: 20 }), /not available for settlement/)
    assert.equal(payload.docs('orders').length, 0)

    assert.equal(await reopenForSettlement({ req: makeReq(payload), transactionID: transaction.id }), true)
    const result = await settle(payload, transaction)
    assert.equal(result.settled, true)
  })

  it('reopening never touches a succeeded transaction or one that has an order', async () => {
    const payload = new PayloadStub()
    seed(payload, { order: 'orders-1', status: 'failed' })

    assert.equal(await reopenForSettlement({ req: makeReq(payload), transactionID: 'transactions-1' }), false)
    assert.equal(payload.docs('transactions')[0].status, 'failed')

    payload.collection('transactions').set('transactions-1', { ...payload.docs('transactions')[0], order: undefined, status: 'succeeded' })
    assert.equal(await reopenForSettlement({ req: makeReq(payload), transactionID: 'transactions-1' }), false)
  })

  it('refuses when an order already references the transaction', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    payload.seed('orders', { id: 'orders-stray', transactions: ['transactions-1'] })

    await assert.rejects(settle(payload, transaction), /already references the claimed transaction/)
    assert.equal(payload.docs('orders').length, 1)
  })

  it('a missing stock target is an error, not a silent skip', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { items: [{ product: 'products-404', quantity: 1 }] })

    await assert.rejects(settle(payload, transaction), /Inventory item could not be updated/)
  })

  it('takes the stock of a variant, not of its product', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { items: [{ product: 'products-1', quantity: 1, variant: 'variants-1' }] })
    payload.seed('variants', { id: 'variants-1', inventory: 2 })

    await settle(payload, transaction)

    assert.equal(payload.docs('variants')[0].inventory, 1)
    assert.equal(payload.docs('products')[0].inventory, 5)
  })

  it('custom slugs are used for every collection it touches', async () => {
    const payload = new PayloadStub()
    payload.seed('baskets', { id: 'carts-1' })
    payload.seed('goods', { id: 'products-1', inventory: 5 })
    const transaction = payload.seed('payments', {
      id: 'transactions-1',
      amount: 1999,
      cart: 'carts-1',
      currency: 'EUR',
      items: [{ product: 'products-1', quantity: 1 }],
      status: 'pending',
    })

    await settleTransaction({
      orderData: buildOrderData({ group: GROUP, transaction }),
      req: makeReq(payload),
      slugs: { cartsSlug: 'baskets', ordersSlug: 'purchases', productsSlug: 'goods', transactionsSlug: 'payments' },
      transactionID: transaction.id,
    })

    assert.equal(payload.docs('purchases').length, 1)
    assert.ok(payload.docs('baskets')[0].purchasedAt)
    assert.equal(payload.docs('goods')[0].inventory, 4)
    assert.equal(payload.docs('payments')[0].status, 'succeeded')
  })

  it('a MongoDB write conflict is recognised as a lost claim', () => {
    assert.equal(isTransientTransactionConflict({ code: 112 }), true)
    assert.equal(isTransientTransactionConflict({ errorLabels: ['TransientTransactionError'] }), true)
    assert.equal(isTransientTransactionConflict(new Error('anything else')), false)
  })
})

describe('buildOrderData', () => {
  it('takes the purchaser from the transaction: the customer when there is one, else the email', () => {
    const base = { amount: 100, currency: 'EUR', items: [], [GROUP]: {} }

    assert.equal(buildOrderData({ group: GROUP, transaction: { ...base, customer: 7, customerEmail: 'x@y.z' } }).customer, 7)
    assert.equal(buildOrderData({ group: GROUP, transaction: { ...base, customer: 7 } }).customerEmail, undefined)
    assert.equal(buildOrderData({ group: GROUP, transaction: { ...base, customerEmail: 'x@y.z' } }).customerEmail, 'x@y.z')
    assert.equal(buildOrderData({ group: 'tpay', transaction: { ...base, [GROUP]: { shippingAddress: { a: 1 } } } }).shippingAddress, undefined)
  })
})

describe('confirmWithPlugin', () => {
  const finalizeSpy = () => {
    const calls = []

    return {
      calls,
      finalizeOrder: async (args) => {
        calls.push(args)

        return { accessToken: 'tok', id: 'orders-1' }
      },
    }
  }

  const run = (payload, transaction, finalizeOrder, verifyPaid, data = { cartID: 'carts-1' }) =>
    confirmWithPlugin({
      data,
      finalizeOrder,
      group: GROUP,
      req: makeReq(payload),
      transaction,
      transactionsSlug: 'transactions',
      verifyPaid,
    })

  it('verifies with the provider, then calls finalizeOrder exactly once with the order data', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    const spy = finalizeSpy()
    let verified = 0

    const result = await run(payload, transaction, spy.finalizeOrder, async () => {
      verified += 1
    })

    assert.equal(verified, 1)
    assert.equal(spy.calls.length, 1)
    assert.equal(spy.calls[0].transactionID, 'transactions-1')
    assert.deepEqual(spy.calls[0].orderData.shippingAddress, { city: 'Utrecht' })
    assert.deepEqual(result, { accessToken: 'tok', message: 'Order confirmed successfully', orderID: 'orders-1', transactionID: 'transactions-1' })
  })

  it('a refused verification never reaches finalizeOrder', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    const spy = finalizeSpy()

    await assert.rejects(run(payload, transaction, spy.finalizeOrder, async () => {
      throw new Error('not paid')
    }), /not paid/)
    assert.equal(spy.calls.length, 0)
  })

  it('an already settled transaction skips the provider and still calls finalizeOrder once', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { order: 'orders-1', status: 'succeeded' })
    const spy = finalizeSpy()

    const result = await run(payload, transaction, spy.finalizeOrder, async () => assert.fail('the provider must not be asked'))

    assert.equal(result.message, 'Order already confirmed')
    assert.equal(spy.calls.length, 1)
  })

  it('without finalizeOrder (plugin older than 3.90) it refuses with a message naming the requirement', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)

    await assert.rejects(
      run(payload, transaction, undefined, async () => {}),
      (error) => error instanceof AdapterError && error.status === 500 && /3\.90\.0 or later/.test(error.message),
    )
  })

  it('a cart other than the transaction cart is refused before the provider is asked', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    const spy = finalizeSpy()

    await assert.rejects(
      run(payload, transaction, spy.finalizeOrder, async () => assert.fail('not asked'), { cartID: 'carts-2' }),
      (error) => error instanceof AdapterError && error.status === 403,
    )
    assert.equal(spy.calls.length, 0)
  })

  it('a refunded transaction is refused', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'refunded' })
    const spy = finalizeSpy()

    await assert.rejects(run(payload, transaction, spy.finalizeOrder, async () => {}), (error) => error.status === 409)
    assert.equal(spy.calls.length, 0)
  })

  it('a failed transaction whose payment the provider confirms is reopened before finalizeOrder', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'failed' })
    const spy = finalizeSpy()

    await run(payload, transaction, spy.finalizeOrder, async () => {})

    assert.equal(payload.docs('transactions')[0].status, 'pending', 'the plugin settles only from pending')
    assert.equal(spy.calls.length, 1)
  })
})

describe('transactionStatusEndpoint', () => {
  const endpoint = transactionStatusEndpoint({ logPrefix: 'Mollie', providerIdField: `${GROUP}.paymentId`, providerIdKey: 'molliePaymentID' })
  const call = async (payload, data, extra = {}) => {
    const response = await endpoint.handler(makeReq(payload, { data, ...extra }))

    return { body: await response.json(), status: response.status }
  }

  it('is POST /status', () => {
    assert.equal(endpoint.method, 'post')
    assert.equal(endpoint.path, '/status')
  })

  it('answers the status from the database, with the order once there is one', async () => {
    const payload = new PayloadStub()
    seed(payload)

    assert.deepEqual(await call(payload, { secret: 's3cret', transactionID: 'transactions-1' }), {
      body: { status: 'pending', transactionID: 'transactions-1' },
      status: 200,
    })

    payload.collection('transactions').set('transactions-1', { ...payload.docs('transactions')[0], order: 'orders-1', status: 'succeeded' })

    assert.deepEqual(await call(payload, { molliePaymentID: 'tr_test', secret: 's3cret' }), {
      body: { orderID: 'orders-1', status: 'succeeded', transactionID: 'transactions-1' },
      status: 200,
    })
  })

  it('an unknown transaction and a wrong secret get the same 403', async () => {
    const payload = new PayloadStub()
    seed(payload)

    const unknown = await call(payload, { secret: 's3cret', transactionID: 'transactions-404' })
    const wrong = await call(payload, { secret: 'nope', transactionID: 'transactions-1' })

    assert.equal(unknown.status, 403)
    assert.deepEqual(unknown, wrong)
  })

  it('without an identifier it is a 400', async () => {
    const payload = new PayloadStub()

    assert.equal((await call(payload, {})).status, 400)
  })
})

describe('markTransactionStatus', () => {
  it('never moves a succeeded transaction back, except to refunded', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'succeeded' })
    const req = makeReq(payload)

    await markTransactionStatus({ req, status: 'failed', transaction, transactionsSlug: 'transactions' })
    assert.equal(payload.docs('transactions')[0].status, 'succeeded')

    await markTransactionStatus({ req, status: 'refunded', transaction, transactionsSlug: 'transactions' })
    assert.equal(payload.docs('transactions')[0].status, 'refunded')
  })

  it('does not overwrite a transaction the other path settled after it was read', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    payload.collection('transactions').set('transactions-1', { ...transaction, order: 'orders-1', status: 'succeeded' })

    await markTransactionStatus({ req: makeReq(payload), status: 'failed', transaction, transactionsSlug: 'transactions' })

    assert.equal(payload.docs('transactions')[0].status, 'succeeded')
  })

  it('leaves a transaction that is being settled alone', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { status: 'processing' })

    await markTransactionStatus({ req: makeReq(payload), status: 'failed', transaction, transactionsSlug: 'transactions' })

    assert.equal(payload.docs('transactions')[0].status, 'processing')
  })
})

describe('assertAmountMatches', () => {
  const transaction = { amount: 1999, currency: 'EUR' }
  const check = (remoteAmount, remoteCurrency, tx = transaction) =>
    assertAmountMatches({ provider: 'Mollie', remoteAmount, remoteCurrency, toMinor: apiAmountToMinor, transaction: tx })

  it('accepts the same amount and currency, given as a string', () => {
    check('19.99', 'eur')
  })

  it('refuses a different amount, an unreadable amount and a different currency', () => {
    assert.throws(() => check('19.98', 'EUR'), RemoteMismatchError)
    assert.throws(() => check(undefined, 'EUR'), RemoteMismatchError)
    assert.throws(() => check('19.99', 'PLN'), RemoteMismatchError)
    assert.throws(() => check('19.99', undefined), RemoteMismatchError)
  })

  it('refuses a currency whose minor unit is not a hundredth, even when both ends agree', () => {
    assert.throws(() => check('1999', 'JPY', { amount: 1999, currency: 'JPY' }), RemoteMismatchError)
  })
})

describe('assertTransactionAccess', () => {
  it('lets the cart secret through and refuses anything else with the one 403 answer', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)

    await assertTransactionAccess({ cartsSlug: 'carts', req: makeReq(payload), secret: 's3cret', transaction })

    await assert.rejects(
      assertTransactionAccess({ cartsSlug: 'carts', req: makeReq(payload), secret: 'wrong', transaction }),
      (error) => error instanceof AdapterError && error.status === 403 && error.message === NOT_YOURS_MESSAGE,
    )
  })

  it('lets the logged-in owner through', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { customer: 'users-7' })

    await assertTransactionAccess({ cartsSlug: 'carts', req: makeReq(payload, { user: { id: 'users-7' } }), transaction })
  })
})

describe('assertCartNotPurchased', () => {
  const PURCHASED_AT = '2026-12-22T14:38:49.462Z'
  const rowAt = (iso, tail = '1234567890abcdef') => ({
    id: Math.floor(Date.parse(iso) / 1000).toString(16).padStart(8, '0') + tail,
    product: 'p1',
    quantity: 1,
  })
  const check = (items, { purchasedAt = PURCHASED_AT } = {}) => {
    const payload = new PayloadStub()
    payload.seed('carts', { id: 'carts-1', items, purchasedAt })

    // The shape the plugin hands over: no `purchasedAt` on the object.
    return assertCartNotPurchased({ cart: { id: 'carts-1', items }, cartsSlug: 'carts', req: makeReq(payload) })
  }
  const paidRow = rowAt('2026-12-22T14:37:05.000Z')
  const newRow = rowAt('2026-12-22T14:40:12.000Z')

  it('refuses the products that were paid for, still in the cart', () =>
    assert.rejects(check([paidRow]), /already paid for/))

  it('lets the next purchase through: the plugin empties the cart and keeps using it', () =>
    check([newRow, rowAt('2026-12-23T09:00:00.000Z', 'fedcba0987654321')]))

  it('refuses a new product added next to a paid one', () =>
    assert.rejects(check([newRow, paidRow]), /already paid for/))

  it('refuses a paid row whose quantity was raised afterwards: the row keeps its id', () =>
    assert.rejects(check([{ ...paidRow, quantity: 3 }]), /already paid for/))

  it('counts a row from the second of the purchase as new, and one from the second before as paid', async () => {
    await check([rowAt('2026-12-22T14:38:49.000Z')])
    await assert.rejects(check([rowAt('2026-12-22T14:38:48.999Z')]), /already paid for/)
  })

  it('treats a row whose id carries no time as paid', async () => {
    await assert.rejects(check([{ ...newRow, id: 'row-1' }]), /already paid for/)
    await assert.rejects(check([{ ...newRow, id: 17 }]), /already paid for/)
    await assert.rejects(check([{ product: 'p1', quantity: 1 }]), /already paid for/)
    await assert.rejects(check([{ ...newRow, id: '9f1c2d3e-0000-4000-8000-1234567890ab' }]), /already paid for/)
  })

  it('refuses when there is nothing to judge by', async () => {
    await assert.rejects(check([]), /already paid for/)
    await assert.rejects(check(undefined), /already paid for/)
    await assert.rejects(check([newRow], { purchasedAt: 'not a date' }), /already paid for/)
  })

  it('never looks at the rows of a cart that was not paid for', () => check([paidRow], { purchasedAt: null }))
})

describe('amounts and currencies', () => {
  it('converts decimal strings exactly and refuses a longer fraction', () => {
    assert.equal(decimalStringToMinor('19.99'), 1999)
    assert.throws(() => decimalStringToMinor('19.999'), RangeError)
  })

  it('knows the two decimal currencies from the exceptions', () => {
    assert.equal(isTwoDecimalCurrency('PLN'), true)
    assert.equal(isTwoDecimalCurrency('EUR'), true)
    assert.equal(isTwoDecimalCurrency('JPY'), false)
    assert.equal(isTwoDecimalCurrency('ISK'), false)
  })
})
