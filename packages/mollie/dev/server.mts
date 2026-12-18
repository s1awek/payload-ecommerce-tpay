/**
 * Development host for the Mollie adapter: a real Payload instance behind the
 * smallest HTTP server that exposes its endpoints, plus the few routes an e2e
 * run needs (seed a cart, read what was written, a return page).
 *
 * The host is public whenever it runs behind a tunnel, because Mollie delivers
 * the payment result as a server to server request a local address never
 * gets. That same tunnel would let anyone who learns the address create test
 * payments on the owner's Mollie key, so everything except the webhook and
 * `/health` sits behind a password (DEV_SHOP_PASSWORD), kept in a session
 * cookie whose secret is new on every start.
 *
 * Everything beyond forwarding to `/api/*` is SHOP logic standing in for a
 * real checkout, not part of the adapter: remembering the cart secret for a
 * transaction, calling `confirm-order` once on the return page.
 *
 * Ordering knobs for the e2e run (per transaction, POST /dev/scenario):
 *   - `webhook-first`: the return page waits for the webhook to be answered
 *     before it calls `confirm-order`;
 *   - `return-first`: the webhook is held (at most 12 s, inside Mollie's 15 s
 *     limit) until the return page has had its `confirm-order` answer;
 *   - `together`: each waits (at most 10 s) until the other has arrived, then
 *     both run at the same moment.
 * Without a knob both run as they arrive.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import { createPayloadRequest, getPayload } from 'payload'

import config from './payload.config.js'

const PORT = Number(process.env.PORT || 8098)
const PASSWORD = process.env.DEV_SHOP_PASSWORD || ''
const SESSION_COOKIE = 'dev_shop_session'
const SESSION_SECRET = randomBytes(32).toString('hex')

const payload = await getPayload({ config })
const sanitized = payload.config
const apiPrefix = sanitized.routes?.api || '/api'
const WEBHOOK_PATH = `${apiPrefix}/payments/mollie/webhook`

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// --- per transaction bookkeeping, in memory -----------------------------------------
type Track = {
  cartID?: number | string
  confirms: { at: number; body: unknown; ms: number; status: number }[]
  order?: 'return-first' | 'together' | 'webhook-first'
  returnArrived?: boolean
  secret?: string
  webhookArrived?: boolean
  webhooks: { at: number; heldMs: number; ms: number; status: number }[]
}
const tracks = new Map<string, Track>()
const cartSecrets = new Map<string, { cartID: number | string; secret: string }>()
const track = (id: unknown): Track => {
  const key = String(id)
  if (!tracks.has(key)) tracks.set(key, { confirms: [], webhooks: [] })
  return tracks.get(key)!
}

// --- access gate -----------------------------------------------------------------------
const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
const hasSession = (req: http.IncomingMessage) => {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === SESSION_COOKIE) return sameSecret(rest.join('='), SESSION_SECRET)
  }
  return false
}
const isOpenRoute = (method: string, pathname: string) =>
  (method === 'POST' && pathname === WEBHOOK_PATH) || (method === 'GET' && pathname === '/health')

const readBody = (req: http.IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

const send = (res: http.ServerResponse, status: number, body: unknown, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` })
  res.end(type === 'application/json' ? JSON.stringify(body) : String(body))
}

/** Runs a Payload endpoint (plugin or adapter) with a fetch-style Request. */
const dispatch = async (method: string, route: string, request: Request): Promise<Response | undefined> => {
  const endpoint = (sanitized.endpoints ?? []).find(
    (e: any) => e.method.toLowerCase() === method.toLowerCase() && e.path === route,
  )
  if (!endpoint) return undefined
  const payloadReq = await createPayloadRequest({ config: sanitized, request })
  return await (endpoint as any).handler(payloadReq)
}

const transactionByPaymentId = async (paymentId: string) => {
  const found = await payload.find({
    collection: 'transactions',
    depth: 0,
    limit: 1,
    overrideAccess: true,
    where: { 'mollie.paymentId': { equals: paymentId } },
  })
  return found.docs[0] as any
}

const stateOf = async (transactionID: string) => {
  const transaction = (await payload
    .findByID({ collection: 'transactions', depth: 0, id: transactionID, overrideAccess: true })
    .catch(() => undefined)) as any
  const orders = await payload.find({
    collection: 'orders',
    depth: 0,
    limit: 10,
    overrideAccess: true,
    where: { transactions: { contains: Number.isNaN(Number(transactionID)) ? transactionID : Number(transactionID) } },
  })
  const productIDs = (transaction?.items ?? []).map((i: any) => i.product)
  const products = productIDs.length
    ? await payload.find({ collection: 'products', depth: 0, overrideAccess: true, where: { id: { in: productIDs } } })
    : { docs: [] }
  const cart = transaction?.cart
    ? ((await payload.findByID({ collection: 'carts', depth: 0, id: transaction.cart, overrideAccess: true }).catch(() => undefined)) as any)
    : undefined
  const t = track(transactionID)
  return {
    cartPurchased: Boolean(cart?.purchasedAt),
    confirms: t.confirms,
    orders: orders.totalDocs,
    stock: (products.docs as any[]).map((p) => ({ id: p.id, inventory: p.inventory })),
    transaction: transaction && {
      id: transaction.id,
      mode: transaction.mollie?.mode,
      order: transaction.order ?? null,
      paymentIdPresent: Boolean(transaction.mollie?.paymentId),
      status: transaction.status,
    },
    webhooks: t.webhooks,
  }
}

const callConfirm = async (transactionID: string) => {
  const t = track(transactionID)
  const started = Date.now()
  const request = new Request(`http://127.0.0.1:${PORT}${apiPrefix}/payments/mollie/confirm-order`, {
    body: JSON.stringify({
      cartID: t.cartID,
      customerEmail: 'buyer@example.invalid',
      secret: t.secret,
      transactionID: Number.isNaN(Number(transactionID)) ? transactionID : Number(transactionID),
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  const response = (await dispatch('POST', '/payments/mollie/confirm-order', request))!
  const body = await response.json().catch(() => null)
  t.confirms.push({ at: started, body, ms: Date.now() - started, status: response.status })
  log(`RETURN confirm-order for transaction ${transactionID} -> ${response.status} ${JSON.stringify(body)?.replace(/"accessToken":"[^"]+"/, '"accessToken":"[redacted]"')}`)
  return { body, status: response.status }
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET'
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)

  try {
    if (method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true })

    if (method === 'POST' && url.pathname === '/login') {
      const form = new URLSearchParams((await readBody(req)).toString('utf8'))
      if (PASSWORD && sameSecret(form.get('password') || '', PASSWORD)) {
        // Lax, so the browser still carries it when Mollie sends the buyer back.
        res.writeHead(204, { 'Set-Cookie': `${SESSION_COOKIE}=${SESSION_SECRET}; HttpOnly; Path=/; SameSite=Lax` })
        return res.end()
      }
      return send(res, 401, { message: 'wrong password' })
    }

    if (PASSWORD && !isOpenRoute(method, url.pathname) && !hasSession(req)) {
      return send(res, 401, { message: 'password required' })
    }

    // --- Mollie's webhook: optionally held, then the adapter's endpoint -------------
    if (method === 'POST' && url.pathname === WEBHOOK_PATH) {
      const raw = await readBody(req)
      const started = Date.now()
      const paymentId = new URLSearchParams(raw.toString('utf8')).get('id') || ''
      const tx = /^tr_[A-Za-z0-9]+$/.test(paymentId) ? await transactionByPaymentId(paymentId) : undefined
      const t = tx ? track(tx.id) : undefined

      if (t) t.webhookArrived = true
      if (t?.order === 'return-first') {
        while (t.confirms.length === 0 && Date.now() - started < 12_000) await sleep(100)
      }
      if (t?.order === 'together') {
        while (!t.returnArrived && Date.now() - started < 10_000) await sleep(20)
      }
      const heldMs = Date.now() - started

      const response = (await dispatch(
        'POST',
        '/payments/mollie/webhook',
        new Request(`http://127.0.0.1:${PORT}${url.pathname}`, {
          body: raw,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          method: 'POST',
        }),
      ))!
      t?.webhooks.push({ at: started + heldMs, heldMs, ms: Date.now() - started - heldMs, status: response.status })
      log(`WEBHOOK ${tx ? `transaction ${tx.id}` : 'no transaction'} held ${heldMs} ms -> ${response.status}`)
      res.writeHead(response.status)
      return res.end()
    }

    // --- the buyer's return: a stand in for the shop's return page -----------------
    if (method === 'GET' && url.pathname === '/return') {
      const transactionID = url.searchParams.get('transactionID') || ''
      const t = track(transactionID)
      log(`RETURN transaction ${transactionID} (order: ${t.order ?? 'as it comes'})`)

      t.returnArrived = true
      if (t.order === 'webhook-first') {
        const started = Date.now()
        while (t.webhooks.length === 0 && Date.now() - started < 60_000) await sleep(200)
      }
      if (t.order === 'together') {
        const started = Date.now()
        while (!t.webhookArrived && Date.now() - started < 10_000) await sleep(20)
      }

      const result = await callConfirm(transactionID)
      return send(
        res,
        200,
        `<!doctype html><meta charset="utf-8"><title>Return from Mollie</title><h1 id="result">confirm-order: HTTP ${result.status}</h1><pre id="body">${JSON.stringify(result.body)
          .replace(/"accessToken":"[^"]+"/, '"accessToken":"[redacted]"')
          .replace(/</g, '&lt;')}</pre>`,
        'text/html',
      )
    }

    // --- e2e helpers ---------------------------------------------------------------
    if (method === 'POST' && url.pathname === '/dev/seed') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
      const currency = String(body.currency || 'PLN').toUpperCase()
      const price = Number(body.price || 4900)
      const product = (await payload.create({
        collection: 'products',
        data: {
          _status: 'published',
          enableVariants: false,
          inventory: Number(body.inventory ?? 5),
          [`priceIn${currency}`]: price,
          [`priceIn${currency}Enabled`]: true,
          title: 'E2E product',
        } as any,
        overrideAccess: true,
      })) as any
      const cart = (await payload.create({
        collection: 'carts',
        data: { currency, items: [{ product: product.id, quantity: 1 }], subtotal: price } as any,
        overrideAccess: true,
      })) as any
      cartSecrets.set(String(cart.id), { cartID: cart.id, secret: cart.secret })
      log(`SEED product ${product.id} (stock ${product.inventory}), cart ${cart.id} ${currency} ${price}`)
      return send(res, 200, { cartID: cart.id, productID: product.id, secret: cart.secret })
    }

    if (method === 'POST' && url.pathname === '/dev/scenario') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}')
      const t = track(body.transactionID)
      t.order = body.order
      const cart = cartSecrets.get(String(body.cartID))
      if (cart) Object.assign(t, cart)
      return send(res, 200, { ok: true })
    }

    if (method === 'GET' && url.pathname === '/dev/state') {
      return send(res, 200, await stateOf(url.searchParams.get('transactionID') || ''))
    }

    // --- everything else: the plugin's and the adapter's endpoints -----------------
    if (url.pathname.startsWith(apiPrefix)) {
      const route = url.pathname.slice(apiPrefix.length) || '/'
      const body = ['GET', 'HEAD'].includes(method) ? undefined : await readBody(req)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v)
      }
      const response = await dispatch(
        method,
        route,
        new Request(`http://127.0.0.1:${PORT}${req.url}`, { body: body?.length ? body : undefined, headers, method }),
      )
      if (!response) return send(res, 404, { message: 'no such endpoint' })
      const text = await response.text()
      log(`${method} ${route} -> ${response.status}`)
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' })
      return res.end(text)
    }

    return send(res, 404, { message: 'not found' })
  } catch (error) {
    // Payload's own REST layer answers a public APIError (NotFound, Forbidden)
    // with its status; do the same, so this host answers like a real shop.
    const status = (error as any)?.status
    if ((error as any)?.isPublic && typeof status === 'number') {
      log(`${method} ${url.pathname} -> ${status} (${(error as Error).message})`)
      return send(res, status, { errors: [{ message: (error as Error).message }] })
    }
    console.error(new Date().toISOString(), 'EXCEPTION', error)
    return send(res, 500, { message: 'server error' })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  log(`Mollie development host on http://127.0.0.1:${PORT}`)
  log(PASSWORD ? `access gate ON; open routes: POST ${WEBHOOK_PATH}, GET /health` : 'access gate OFF: keep this host local')
  log('endpoints:', (sanitized.endpoints ?? []).map((e: any) => `${e.method} ${e.path}`).join(', '))
})
