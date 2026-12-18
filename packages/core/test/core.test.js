import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AdapterError,
  apiAmountToMinor,
  assertAmountMatches,
  assertTransactionAccess,
  claimStockTrigger,
  decimalStringToMinor,
  finalizeOrder,
  isTwoDecimalCurrency,
  markTransactionStatus,
  NOT_YOURS_MESSAGE,
  RemoteMismatchError,
} from '../dist/index.js'
import { makeReq, PayloadStub } from './payload-stub.js'

// The Tpay package's own suite covers the core through its wrappers with the
// group `tpay`. These tests pin what the provider packages rely on when they
// pass a DIFFERENT group: nothing in the core may still assume `tpay`.
const GROUP = 'mollie'

const seed = (payload, overrides = {}) =>
  payload.seed('transactions', {
    id: 'transactions-1',
    amount: 1999,
    cart: 'carts-1',
    currency: 'EUR',
    customerEmail: 'customer@example.com',
    items: [{ product: 'products-1', quantity: 1 }],
    paymentMethod: GROUP,
    status: 'pending',
    [GROUP]: { paymentId: 'tr_test', shippingAddress: { city: 'Utrecht' } },
    ...overrides,
  })

describe('finalizeOrder with a provider group other than tpay', () => {
  it('creates one order carrying the shipping snapshot from the named group', async () => {
    const payload = new PayloadStub()
    payload.seed('carts', { id: 'carts-1' })
    const transaction = seed(payload)

    const result = await finalizeOrder({
      group: GROUP,
      logPrefix: 'Mollie',
      req: makeReq(payload),
      transaction,
      transactionsSlug: 'transactions',
    })

    assert.equal(result.created, true)
    assert.deepEqual(result.order.shippingAddress, { city: 'Utrecht' })
    assert.equal(payload.docs('orders').length, 1)
    assert.equal(payload.docs('transactions')[0].status, 'succeeded')
    assert.ok(payload.docs('carts')[0].purchasedAt)
  })

  it('a second call returns the existing order instead of creating another', async () => {
    const payload = new PayloadStub()
    payload.seed('carts', { id: 'carts-1' })
    const transaction = seed(payload)
    const req = makeReq(payload)

    const first = await finalizeOrder({ group: GROUP, req, transaction, transactionsSlug: 'transactions' })
    const fresh = payload.docs('transactions')[0]
    const second = await finalizeOrder({ group: GROUP, req, transaction: fresh, transactionsSlug: 'transactions' })

    assert.equal(second.created, false)
    assert.equal(second.order.id, first.order.id)
    assert.equal(payload.docs('orders').length, 1)
  })

  it('log lines carry the given prefix', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload, { cart: 'carts-missing' })

    await finalizeOrder({ group: GROUP, logPrefix: 'Mollie', req: makeReq(payload), transaction, transactionsSlug: 'transactions' })

    // The stub's update by id throws for a missing cart, which finalizeOrder logs.
    assert.ok(payload.logs.error.some((entry) => String(entry.msg).startsWith('Mollie: ')))
  })
})

describe('claimStockTrigger with a provider group other than tpay', () => {
  it('hands the trigger out once and keeps the rest of the group', async () => {
    const payload = new PayloadStub()
    const transaction = seed(payload)
    const req = makeReq(payload)

    assert.equal(await claimStockTrigger({ group: GROUP, req, transaction, transactionsSlug: 'transactions' }), true)
    assert.equal(await claimStockTrigger({ group: GROUP, req, transaction, transactionsSlug: 'transactions' }), false)

    const stored = payload.docs('transactions')[0]
    assert.equal(stored[GROUP].paymentId, 'tr_test')
    assert.ok(stored[GROUP].stockClaimedAt)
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
    payload.seed('carts', { id: 'carts-1', secret: 's3cret' })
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
