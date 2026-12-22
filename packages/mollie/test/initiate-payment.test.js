import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { idempotencyKeyFor, initiatePayment } from '../dist/initiatePayment.js'
import { MollieFake } from './helpers/mollie-fake.js'
import { makeReq, PayloadStub } from './helpers/payload-stub.js'

const WEBHOOK = 'https://shop.example/api/payments/mollie/webhook'
const RETURN = 'https://shop.example/checkout/return?step=done'

const cart = (overrides = {}) => ({
  id: 'carts-1',
  items: [{ product: { id: 'products-1' }, quantity: 2 }],
  subtotal: 1999,
  ...overrides,
})

const run = async ({ data = {}, fake = new MollieFake(), payload = new PayloadStub(), props = {}, user } = {}) => {
  if (!payload.collection('carts').has('carts-1')) {
    payload.seed('carts', { id: 'carts-1', secret: 's' })
  }
  const handler = initiatePayment({ client: fake.client(), redirectUrl: RETURN, webhookUrl: WEBHOOK, ...props })

  const result = await handler({
    data: { cart: cart(), currency: 'PLN', customerEmail: 'buyer@example.pl', ...data },
    req: makeReq(payload, { user }),
    transactionsSlug: 'transactions',
  })

  return { fake, payload, result }
}

const refuses = async (args, pattern) => {
  const fake = new MollieFake()
  const payload = new PayloadStub()
  await assert.rejects(run({ fake, payload, ...args }), pattern)
  assert.equal(fake.requests.length, 0, 'nothing is created at Mollie')

  return payload
}

describe('starting a Mollie payment', () => {
  it('creates the payment with the exact amount, metadata, return address and idempotency key', async () => {
    const { fake, payload, result } = await run()

    const [transaction] = payload.docs('transactions')
    const payment = fake.payments.get(result.molliePaymentID)

    assert.equal(result.message, 'Payment initiated successfully')
    assert.equal(result.transactionID, transaction.id)
    assert.match(result.paymentUrl, /^https:\/\/www\.mollie\.com\/checkout\//)
    assert.deepEqual(payment.amount, { currency: 'PLN', value: '19.99' })
    assert.deepEqual(payment.metadata, { transactionID: transaction.id })
    assert.equal(payment.webhookUrl, WEBHOOK)
    assert.equal(payment.description, 'Order carts-1')

    const back = new URL(payment.redirectUrl)
    assert.equal(back.searchParams.get('transactionID'), transaction.id)
    assert.equal(back.searchParams.get('step'), 'done', 'the shop\'s own query survives')

    assert.match(
      fake.requests[0].idempotencyKey,
      new RegExp(`^payload-transaction-${transaction.id}-[0-9a-f]{16}$`),
    )
  })

  it('the admin panel shows a pending transaction with the Mollie payment id before the buyer pays', async () => {
    const { payload, result } = await run({ data: { shippingAddress: { city: 'Gdańsk' } } })
    const [transaction] = payload.docs('transactions')

    assert.equal(transaction.status, 'pending')
    assert.equal(transaction.paymentMethod, 'mollie')
    assert.equal(transaction.mollie.paymentId, result.molliePaymentID)
    assert.equal(transaction.mollie.mode, 'test')
    assert.deepEqual(transaction.mollie.shippingAddress, { city: 'Gdańsk' })
    assert.equal(transaction.amount, 1999)
    assert.equal(transaction.currency, 'PLN')
    assert.deepEqual(transaction.items, [{ product: 'products-1', quantity: 2 }])
    assert.equal(transaction.customerEmail, 'buyer@example.pl')
  })

  it('a logged in buyer is recorded as the customer', async () => {
    const { payload } = await run({ user: { id: 'users-9' } })
    assert.equal(payload.docs('transactions')[0].customer, 'users-9')
  })

  it('cuts the description to 255 characters', async () => {
    const { fake, result } = await run({ props: { description: () => 'x'.repeat(400) } })
    assert.equal(fake.payments.get(result.molliePaymentID).description.length, 255)
  })

  it('passes locale, method and cancelUrl when set', async () => {
    const { fake, result } = await run({
      props: { cancelUrl: 'https://shop.example/cart', locale: 'pl_PL', method: ['blik', 'przelewy24'] },
    })
    assert.ok(result.molliePaymentID)
    const sent = fake.requests.find((r) => r.method === 'POST').body
    assert.deepEqual(sent.method, ['blik', 'przelewy24'])
    assert.equal(sent.locale, 'pl_PL')
    assert.equal(sent.cancelUrl, 'https://shop.example/cart')
  })

  it('refuses an empty cart', () => refuses({ data: { cart: cart({ items: [] }) } }, /Cart is empty/))
  it('refuses a missing e-mail', () => refuses({ data: { customerEmail: '' } }, /customer email/))
  it('refuses a zero amount', () => refuses({ data: { cart: cart({ subtotal: 0 }) } }, /valid amount/))
  it('refuses a negative amount', () => refuses({ data: { cart: cart({ subtotal: -5 }) } }, /valid amount/))
  it('refuses a currency whose minor unit is not a hundredth', () =>
    refuses({ data: { currency: 'JPY' } }, /two decimal currencies only/))

  it('refuses a cart that was already paid for', async () => {
    const fake = new MollieFake()
    const payload = new PayloadStub()
    payload.seed('carts', { id: 'carts-1', purchasedAt: '2026-12-18T10:00:00Z' })

    await assert.rejects(run({ fake, payload }), /already paid for/)
    assert.equal(fake.requests.length, 0)
    assert.equal(payload.docs('transactions').length, 0)
  })

  it("takes the buyer's next purchase from the same cart: the plugin empties it and keeps purchasedAt", async () => {
    const fake = new MollieFake()
    const payload = new PayloadStub()
    // The first four bytes of the row id are the time the row was added.
    const addedAt = (iso) => Math.floor(Date.parse(iso) / 1000).toString(16) + '1234567890abcdef'

    payload.seed('carts', {
      id: 'carts-1',
      items: [{ id: addedAt('2026-12-18T10:05:00Z'), product: 'p1', quantity: 1 }],
      purchasedAt: '2026-12-18T10:00:00Z',
    })

    await run({ fake, payload })
    assert.equal(fake.requests.filter((r) => r.method === 'POST').length, 1)
    assert.equal(payload.docs('transactions').length, 1)
  })

  it('refuses to start without a webhook address, and says what to set', async () => {
    await refuses({ props: { webhookUrl: undefined } }, /set `webhookUrl` on the adapter or NEXT_PUBLIC_SERVER_URL/)
  })

  for (const address of [
    'http://localhost:3000/api/payments/mollie/webhook',
    'http://127.0.0.1:3000/x',
    'http://192.168.1.10/x',
    'http://10.0.0.5/x',
    'http://172.20.1.1/x',
    'http://[::1]:3000/x',
    'http://shop.local/x',
  ]) {
    it(`refuses a webhook address Mollie cannot reach: ${address}`, () =>
      refuses({ props: { webhookUrl: address } }, /cannot reach from the internet/))
  }

  it('a refusal for an unreachable address is one sentence naming the webhook URL', () =>
    refuses({ props: { webhookUrl: 'http://localhost:3000/api/payments/mollie/webhook' } }, /^AdapterError: The Mollie webhook URL points at localhost, which Mollie cannot reach from the internet: set `webhookUrl` on the adapter or NEXT_PUBLIC_SERVER_URL in the environment, to the shop's public address or to a tunnel while developing\.$/))

  it('derives the webhook address from the public address and the default API route', async () => {
    const { fake } = await run({ props: { serverUrl: 'https://shop.example/', webhookUrl: undefined } })
    assert.equal(fake.requests[0].body.webhookUrl, 'https://shop.example/api/payments/mollie/webhook')
  })

  it('derives the webhook address on a custom API route (routes.api), not on /api', async () => {
    const payload = new PayloadStub()
    payload.config = { routes: { api: '/backend' } }
    const { fake } = await run({ payload, props: { serverUrl: 'https://shop.example', webhookUrl: undefined } })
    assert.equal(fake.requests[0].body.webhookUrl, 'https://shop.example/backend/payments/mollie/webhook')
  })

  it('an empty webhookUrl means "not given": the derived address is used', async () => {
    const { fake } = await run({ props: { serverUrl: 'https://shop.example', webhookUrl: '' } })
    assert.equal(fake.requests[0].body.webhookUrl, 'https://shop.example/api/payments/mollie/webhook')
  })

  it('an explicit webhookUrl wins over the derived address', async () => {
    const { fake } = await run({ props: { serverUrl: 'https://other.example' } })
    assert.equal(fake.requests[0].body.webhookUrl, WEBHOOK)
  })

  it('refuses to start without a return address', () =>
    refuses({ props: { redirectUrl: undefined } }, /set `redirectUrl`/))

  it('when Mollie refuses, the transaction ends failed and the error carries no key and no API address', async () => {
    const fake = new MollieFake()
    const payload = new PayloadStub()
    fake.failCreate = { body: { detail: 'The amount is higher than the maximum', status: 422 }, status: 422 }

    await assert.rejects(run({ fake, payload }), (error) => {
      assert.match(error.message, /HTTP 422: The amount is higher than the maximum/)
      assert.doesNotMatch(error.message, /test_|api\.mollie|https?:/)

      return true
    })
    assert.equal(payload.docs('transactions')[0].status, 'failed')
  })

  it('a live payment returned for a test key is refused', async () => {
    const fake = new MollieFake({ mode: 'live' })
    const payload = new PayloadStub()
    payload.seed('carts', { id: 'carts-1' })
    const client = fake.client('test_abcdefghijklmnopqrstuvwxyz1234')

    await assert.rejects(
      initiatePayment({ client, redirectUrl: RETURN, webhookUrl: WEBHOOK })({
        data: { cart: cart(), currency: 'PLN', customerEmail: 'b@example.pl' },
        req: makeReq(payload),
        transactionsSlug: 'transactions',
      }),
      /live mode payment, and this shop runs a test key/,
    )
    assert.equal(payload.docs('transactions')[0].status, 'failed')
  })

  it('the idempotency key is one per transaction, so a retried create returns the same payment', async () => {
    const fake = new MollieFake()
    const client = fake.client()
    const body = {
      amount: { currency: 'PLN', value: '19.99' },
      description: 'Order carts-1',
      metadata: { transactionID: 't-1' },
      redirectUrl: 'https://shop.example/r?transactionID=t-1',
      webhookUrl: WEBHOOK,
    }

    const first = await client.createPayment(body, { idempotencyKey: idempotencyKeyFor('t-1', 'aa') })
    const again = await client.createPayment(body, { idempotencyKey: idempotencyKeyFor('t-1', 'aa') })
    const other = await client.createPayment(body, { idempotencyKey: idempotencyKeyFor('t-2', 'aa') })

    assert.equal(again.id, first.id)
    assert.notEqual(other.id, first.id)
    assert.equal(fake.payments.size, 2)
    await assert.rejects(
      client.createPayment({ ...body, description: 'changed' }, { idempotencyKey: idempotencyKeyFor('t-1', 'aa') }),
      /HTTP 400/,
    )
  })

  it('the same transaction id in another database on the same key gets its own payment, not a 400', async () => {
    // Measured against Mollie test mode: a recreated database's transaction 1
    // collided with the previous database's transaction 1 on a key made of
    // the id alone, and Mollie refused the payment.
    const fake = new MollieFake()
    const first = await run({ fake, payload: new PayloadStub() })
    const second = await run({ data: { cart: cart({ subtotal: 2999 }) }, fake, payload: new PayloadStub() })

    assert.equal(first.result.transactionID, second.result.transactionID, 'both databases start at the same id')
    assert.notEqual(first.result.molliePaymentID, second.result.molliePaymentID)
    const keys = fake.requests.filter((r) => r.method === 'POST').map((r) => r.idempotencyKey)
    assert.notEqual(keys[0], keys[1])
  })
})
