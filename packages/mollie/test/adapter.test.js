import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { mollieAdapter, mollieAdapterClient } from '../dist/index.js'
import { TEST_KEY } from './helpers/mollie-fake.js'

const ENV = ['MOLLIE_API_KEY', 'NEXT_PUBLIC_SERVER_URL', 'PAYLOAD_PUBLIC_SERVER_URL']
let saved

describe('mollieAdapter', () => {
  beforeEach(() => {
    saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))
    for (const name of ENV) {
      delete process.env[name]
    }
  })

  afterEach(() => {
    for (const name of ENV) {
      if (saved[name] === undefined) {
        delete process.env[name]
      } else {
        process.env[name] = saved[name]
      }
    }
  })

  it('without a key it stops at startup and says what to set', () => {
    assert.throws(() => mollieAdapter({ redirectUrl: 'https://shop.example/r' }), /requires apiKey \(or MOLLIE_API_KEY/)
  })

  it('a key that is neither test_ nor live_ is refused at startup', () => {
    assert.throws(
      () => mollieAdapter({ apiKey: 'access_abcdefghijklmnopqrstuvwxyz', redirectUrl: 'https://shop.example/r' }),
      /test_ or live_/,
    )
  })

  it('takes the key from MOLLIE_API_KEY', () => {
    process.env.MOLLIE_API_KEY = TEST_KEY
    const adapter = mollieAdapter({ redirectUrl: 'https://shop.example/r' })

    assert.equal(adapter.name, 'mollie')
  })

  it('registers the webhook and status endpoints and the mollie group', () => {
    const adapter = mollieAdapter({ apiKey: TEST_KEY, redirectUrl: 'https://shop.example/r' })

    assert.deepEqual(
      adapter.endpoints.map((e) => `${e.method} ${e.path}`).sort(),
      ['post /status', 'post /webhook'],
    )
    assert.equal(adapter.group.name, 'mollie')
    const fields = adapter.group.fields.map((f) => f.name)
    for (const name of ['paymentId', 'mode', 'checkoutUrl', 'shippingAddress']) {
      assert.ok(fields.includes(name), name)
    }
    assert.equal(typeof adapter.initiatePayment, 'function')
    assert.equal(typeof adapter.confirmOrder, 'function')
  })

  it('the key never appears in the adapter config', () => {
    const adapter = mollieAdapter({ apiKey: TEST_KEY, redirectUrl: 'https://shop.example/r' })
    const seen = JSON.stringify(adapter, (key, value) => (typeof value === 'function' ? undefined : value))

    assert.doesNotMatch(seen, new RegExp(TEST_KEY))
  })

  it('the client side label names Mollie', () => {
    const client = mollieAdapterClient({})

    assert.equal(client.name, 'mollie')
    assert.match(client.label, /Mollie/)
  })
})
