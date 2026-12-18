/**
 * An in-memory stand-in for the part of the Mollie Payments API the adapter
 * uses: `POST /v2/payments` (with Idempotency-Key semantics as documented:
 * same key and same body return the first payment, same key with a different
 * body is a 400) and `GET /v2/payments/{id}`. Tests drive payment states with
 * `setStatus` and friends, the way Mollie's test checkout page would.
 */
import { MollieClient } from '../../dist/client.js'

export const TEST_KEY = 'test_abcdefghijklmnopqrstuvwxyz1234'
export const LIVE_KEY = 'live_abcdefghijklmnopqrstuvwxyz1234'

export class MollieFake {
  constructor({ mode = 'test' } = {}) {
    this.mode = mode
    this.payments = new Map()
    this.idempotency = new Map()
    this.requests = []
    this.next = 1
    this.failCreate = undefined
    this.failGet = undefined
  }

  fetch = async (url, init = {}) => {
    const { pathname } = new URL(url)
    const method = init.method || 'GET'
    const headers = init.headers || {}
    this.requests.push({
      authorization: headers.Authorization,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      idempotencyKey: headers['Idempotency-Key'],
      method,
      pathname,
    })

    if (method === 'POST' && pathname === '/v2/payments') {
      if (this.failCreate) {
        return json(this.failCreate.status, this.failCreate.body)
      }

      const body = JSON.parse(init.body)
      const key = headers['Idempotency-Key']

      if (key && this.idempotency.has(key)) {
        const first = this.idempotency.get(key)

        if (first.body !== init.body) {
          return json(400, { detail: 'The idempotency key was used with different parameters', status: 400 })
        }

        return json(201, this.payments.get(first.id))
      }

      const id = `tr_fake${this.next++}`
      const payment = {
        _links: { checkout: { href: `https://www.mollie.com/checkout/test-mode?id=${id}` } },
        amount: body.amount,
        description: body.description,
        id,
        metadata: body.metadata,
        method: body.method ?? null,
        mode: this.mode,
        redirectUrl: body.redirectUrl,
        status: 'open',
        webhookUrl: body.webhookUrl,
      }
      this.payments.set(id, payment)

      if (key) {
        this.idempotency.set(key, { body: init.body, id })
      }

      return json(201, payment)
    }

    const get = /^\/v2\/payments\/([^/]+)$/.exec(pathname)

    if (method === 'GET' && get) {
      if (this.failGet) {
        if (this.failGet === 'network') {
          throw new TypeError(`fetch failed: ${url}`)
        }

        return json(this.failGet.status, this.failGet.body)
      }

      const payment = this.payments.get(decodeURIComponent(get[1]))

      return payment ? json(200, payment) : json(404, { detail: 'No payment exists with token', status: 404 })
    }

    return json(404, { detail: 'not in the fake', status: 404 })
  }

  client(apiKey = this.mode === 'live' ? LIVE_KEY : TEST_KEY) {
    return new MollieClient({ apiKey, baseUrl: 'https://api.mollie.test/v2', fetchImpl: this.fetch })
  }

  /** A payment that exists at Mollie, as if `initiate` had created it. */
  add(fields) {
    const id = fields.id ?? `tr_fake${this.next++}`
    const payment = {
      _links: { checkout: { href: `https://www.mollie.com/checkout/test-mode?id=${id}` } },
      amount: { currency: 'PLN', value: '19.99' },
      id,
      mode: this.mode,
      status: 'open',
      ...fields,
    }
    this.payments.set(id, payment)

    return payment
  }

  setStatus(id, status, extra = {}) {
    this.payments.set(id, { ...this.payments.get(id), status, ...extra })
  }

  gets() {
    return this.requests.filter((r) => r.method === 'GET')
  }
}

const json = (status, body) =>
  new Response(body === undefined ? '' : JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
    status,
  })
