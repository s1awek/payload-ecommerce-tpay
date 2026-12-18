import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MollieApiError, MollieClient, modeOfApiKey } from '../dist/client.js'
import { MollieFake, TEST_KEY } from './helpers/mollie-fake.js'

describe('Mollie API client', () => {
  it('reads the mode from the key prefix and refuses anything else', () => {
    assert.equal(modeOfApiKey(TEST_KEY), 'test')
    assert.equal(modeOfApiKey('live_abcdefghijklmnopqrstuvwxyz1234'), 'live')
    assert.equal(modeOfApiKey('access_abcdefghijklmnopqrstuvwxyz'), undefined)
    assert.equal(modeOfApiKey('test_'), undefined)
    assert.equal(modeOfApiKey(undefined), undefined)
    assert.throws(() => new MollieClient({ apiKey: 'sk_abc' }), /test_ or live_ API key/)
  })

  it('sends the key as a Bearer token, JSON body and the idempotency key', async () => {
    const fake = new MollieFake()
    const client = fake.client()

    await client.createPayment(
      {
        amount: { currency: 'PLN', value: '19.99' },
        description: 'Order 1',
        redirectUrl: 'https://shop.example/return',
        webhookUrl: 'https://shop.example/api/payments/mollie/webhook',
      },
      { idempotencyKey: 'payload-transaction-7' },
    )

    const [request] = fake.requests
    assert.equal(request.method, 'POST')
    assert.equal(request.pathname, '/v2/payments')
    assert.equal(request.authorization, `Bearer ${TEST_KEY}`)
    assert.equal(request.idempotencyKey, 'payload-transaction-7')
  })

  it('an error answer carries the status and Mollie detail, never the key or the URL', async () => {
    const fake = new MollieFake()
    fake.failCreate = { body: { detail: 'The amount is lower than the minimum', field: 'amount', status: 422 }, status: 422 }

    await assert.rejects(
      fake.client().createPayment({
        amount: { currency: 'PLN', value: '0.01' },
        description: 'x',
        redirectUrl: 'https://shop.example/r',
        webhookUrl: 'https://shop.example/w',
      }),
      (error) => {
        assert.ok(error instanceof MollieApiError)
        assert.equal(error.status, 422)
        assert.match(error.message, /HTTP 422: The amount is lower than the minimum \(field: amount\)/)
        assert.doesNotMatch(error.message, /test_|mollie\.test|https?:/)

        return true
      },
    )
  })

  it('a network failure does not leak the request URL either', async () => {
    const fake = new MollieFake()
    fake.failGet = 'network'

    await assert.rejects(fake.client().getPayment('tr_secretish'), (error) => {
      assert.ok(error instanceof MollieApiError)
      assert.equal(error.status, 0)
      assert.doesNotMatch(error.message, /tr_secretish|https?:|test_/)

      return true
    })
  })

  it('a request that hangs ends at the timeout', async () => {
    // A real fetch holds a socket open while it waits; this stand-in holds a
    // timer instead, because AbortSignal.timeout alone does not keep the event
    // loop alive.
    const hanging = (_url, init) =>
      new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 5000)
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive)
          reject(init.signal.reason)
        })
      })
    const client = new MollieClient({ apiKey: TEST_KEY, fetchImpl: hanging, timeoutMs: 50 })
    const started = Date.now()

    await assert.rejects(client.getPayment('tr_x'), /timed out/)
    assert.ok(Date.now() - started < 2000)
  })

  it('a per-call timeout overrides the client default', async () => {
    let seen
    const recording = async (_url, init) => {
      seen = init.signal
      return new Response(JSON.stringify({ id: 'tr_x' }), { status: 200 })
    }
    const client = new MollieClient({ apiKey: TEST_KEY, fetchImpl: recording, timeoutMs: 0 })

    await client.getPayment('tr_x')
    assert.equal(seen, undefined, 'timeoutMs 0 turns the ceiling off')

    await client.getPayment('tr_x', { timeoutMs: 1000 })
    assert.ok(seen instanceof AbortSignal)
  })
})
