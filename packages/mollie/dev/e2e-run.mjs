/**
 * End to end run against Mollie's TEST mode, driving Mollie's hosted checkout
 * in a headless browser. Needs `server.mts` running behind a public tunnel
 * (Mollie delivers the webhook to it) and Playwright with Chromium installed.
 *
 *   DEV_SHOP_PASSWORD=...           the host's password
 *   NEXT_PUBLIC_SERVER_URL=https://...  the tunnel address, as given to the host
 *   PLAYWRIGHT_MODULE=/abs/path/to/node_modules/playwright/index.mjs
 *   OUT=/abs/path/results.json      where the measurements go
 *   SHOTS=/abs/dir                  optional: a screenshot per step
 *   ONLY=card-paid-webhook-first    optional: comma separated scenario names
 *   (scenarios with `hostMethod` need the host started with MOLLIE_METHOD)
 *   node e2e-run.mjs
 *
 * Each scenario seeds a fresh product (stock 5) and cart, starts the payment
 * through the plugin's real `initiate` endpoint, opens the checkout address
 * Mollie returned, picks the method and the final status on Mollie's test
 * page, follows Mollie's redirect back to the host, and then reads what the
 * database holds. The ordering knob makes the host hold either the return or
 * the webhook until the other one has been answered.
 */
import { writeFileSync } from 'node:fs'

const LOCAL = process.env.LOCAL_URL || 'http://127.0.0.1:8098'
const PUBLIC = (process.env.NEXT_PUBLIC_SERVER_URL || '').replace(/\/+$/, '')
if (!PUBLIC) throw new Error('set NEXT_PUBLIC_SERVER_URL to the tunnel address the host runs behind')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')

// `hostMethod`: the host must run with MOLLIE_METHOD set to it. Without a
// fixed method, a failed, canceled or expired choice on Mollie's test page
// sends the buyer back to the method list and the payment stays `open` (it
// can still be paid another way); only a payment created for one method ends
// there and returns the buyer to the shop. So the unpaid outcomes run on a
// host started with MOLLIE_METHOD=blik.
const SCENARIOS = [
  { method: 'Card', name: 'card-paid-webhook-first', order: 'webhook-first', status: 'paid' },
  { method: 'Card', name: 'card-paid-return-first', order: 'return-first', status: 'paid' },
  { method: 'Blik', name: 'blik-paid', status: 'paid' },
  { method: 'Przelewy24', name: 'p24-paid-together', order: 'together', status: 'paid' },
  // Euro methods: they have to be switched on in the Mollie account first.
  { bank: 'ING', currency: 'EUR', method: 'iDEAL | Wero', name: 'ideal-paid-webhook-first', order: 'webhook-first', status: 'paid' },
  { currency: 'EUR', method: 'Bancontact', name: 'bancontact-paid-return-first', order: 'return-first', status: 'paid' },
  { currency: 'EUR', method: 'Bank transfer', name: 'banktransfer-paid', status: 'paid' },
  { currency: 'EUR', method: 'eps', name: 'eps-paid', status: 'paid' },
  { bank: 'KBC', currency: 'EUR', method: 'KBC/CBC', name: 'kbc-paid', status: 'paid' },
  { currency: 'EUR', method: 'Belfius Pay Button', name: 'belfius-paid', status: 'paid' },
  { currency: 'EUR', method: 'Pay By Bank', name: 'paybybank-paid', status: 'paid' },
  { currency: 'EUR', method: 'MB Way', name: 'mbway-paid', status: 'paid' },
  { currency: 'EUR', method: 'Multibanco', name: 'multibanco-paid', status: 'paid' },
  { currency: 'CHF', method: 'TWINT', name: 'twint-paid', status: 'paid' },
  { currency: 'SEK', method: 'Swish', name: 'swish-paid', status: 'paid' },
  { currency: 'EUR', hostMethod: 'paypal', method: 'PayPal', name: 'paypal-paid', status: 'paid' },
  { hostMethod: 'blik', method: 'Blik', name: 'blik-canceled-return-first', order: 'return-first', status: 'canceled' },
  { hostMethod: 'blik', method: 'Blik', name: 'blik-failed-webhook-first', order: 'webhook-first', status: 'failed' },
  { hostMethod: 'blik', method: 'Blik', name: 'blik-expired', status: 'expired' },
]

const only = (process.env.ONLY || '').split(',').filter(Boolean)
const selected = only.length ? SCENARIOS.filter((s) => only.includes(s.name)) : SCENARIOS

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const login = await fetch(`${LOCAL}/login`, {
  body: new URLSearchParams({ password: process.env.DEV_SHOP_PASSWORD || '' }),
  method: 'POST',
})
if (login.status !== 204) throw new Error(`login to the host failed: HTTP ${login.status}`)
const cookieValue = (login.headers.get('set-cookie') || '').split(';')[0].split('=').slice(1).join('=')
const headers = { Cookie: `dev_shop_session=${cookieValue}`, 'Content-Type': 'application/json' }

const api = async (method, path, body) => {
  const response = await fetch(`${LOCAL}${path}`, { body: body && JSON.stringify(body), headers, method })
  return { body: await response.json().catch(() => null), status: response.status }
}

const state = async (transactionID) => (await api('GET', `/dev/state?transactionID=${transactionID}`)).body

const shot = async (page, name, step) => {
  if (process.env.SHOTS) await page.screenshot({ fullPage: true, path: `${process.env.SHOTS}/${name}-${step}.png` })
}

const fillCard = async (page) => {
  // Mollie Components: the card form is one iframe from js.mollie.com, with
  // the submit button inside it.
  await page.waitForSelector('iframe[src*="js.mollie.com"]', { timeout: 30_000 })
  const frame = page.frameLocator('iframe[src*="/components/card/"]')
  await frame.locator('#cardNumber').fill('2223 0000 1047 9399') // Mastercard test number from Mollie's docs
  await frame.locator('#cardExpiryDate').fill('12 / 30')
  await frame.locator('#cardCvv').fill('123')
  await frame.locator('#cardHolder').fill('Test Buyer')
  await frame.getByRole('button', { name: /Pay with card/i }).click()
}

const run = async (browser, scenario) => {
  const result = { method: scenario.method, name: scenario.name, order: scenario.order ?? 'as they come', status: scenario.status }
  const seeded = (await api('POST', '/dev/seed', { currency: scenario.currency ?? 'PLN', inventory: 5, price: 4900 })).body
  const before = await api('POST', '/api/payments/mollie/initiate', {
    cartID: seeded.cartID,
    customerEmail: 'buyer@example.invalid',
    secret: seeded.secret,
  })
  result.initiateHttp = before.status
  if (before.status !== 200) {
    result.error = before.body?.message
    return result
  }
  const { paymentUrl, transactionID } = before.body
  result.transactionID = transactionID
  await api('POST', '/dev/scenario', { cartID: seeded.cartID, order: scenario.order, transactionID })
  result.stockBefore = (await state(transactionID)).stock[0]?.inventory

  const context = await browser.newContext({ locale: 'en-US' })
  // The return page lives behind the host's password: the buyer's browser
  // carries the session cookie for the public address Mollie sends it back to.
  await context.addCookies([{ name: 'dev_shop_session', sameSite: 'Lax', url: PUBLIC, value: cookieValue }])
  const page = await context.newPage()

  await page.goto(paymentUrl, { waitUntil: 'networkidle' })
  await shot(page, scenario.name, '1-methods')
  if (!scenario.hostMethod) {
    // Mollie folds a longer list of methods behind "Show more".
    if (!(await page.getByText(scenario.method, { exact: true }).isVisible())) {
      await page.getByText('Show more', { exact: true }).click()
    }
    await page.getByText(scenario.method, { exact: true }).click()
    await page.waitForLoadState('networkidle')
  }

  // iDEAL and KBC/CBC ask for the buyer's bank first.
  if (scenario.bank) {
    await page.getByText(scenario.bank, { exact: true }).click()
    await page.waitForLoadState('networkidle')
  }

  if (scenario.method === 'Card') {
    await fillCard(page)
    await page.waitForLoadState('networkidle')
  }

  // Przelewy24 asks for the buyer's e-mail on Mollie's own page first.
  const email = page.locator('input[name="billing_email"]')
  if (await email.count()) {
    await email.fill('buyer@example.invalid')
    await page.getByRole('button', { name: /Continue/i }).click()
    await page.waitForLoadState('networkidle')
  }

  await page.waitForSelector('input[name="final_state"]', { timeout: 60_000 })
  await shot(page, scenario.name, '2-test-page')
  await page.check(`input[name="final_state"][value="${scenario.status}"]`)
  const started = Date.now()
  await page.getByRole('button', { name: /Continue/i }).click()

  if (scenario.status === 'expired') {
    // Mollie keeps the buyer on its own page for an expired payment ("the
    // customer won't return to your website"); only the webhook reports it.
    await page.waitForURL((url) => url.pathname.endsWith('/test-mode/completed'), { timeout: 60_000 })
    result.returnPage = 'none: Mollie keeps the buyer on its page'
  } else {
    await page.waitForURL((url) => url.pathname === '/return', { timeout: 90_000, waitUntil: 'commit' })
    result.returnUrlHasTransactionID = new URL(page.url()).searchParams.get('transactionID') === String(transactionID)
    await page.waitForSelector('#result', { timeout: 90_000 })
    result.returnPage = (await page.innerText('#result')).trim()
  }
  await shot(page, scenario.name, '3-return')
  await context.close()

  // Give the webhook time to land (Mollie usually calls within seconds).
  for (let i = 0; i < 60; i += 1) {
    if ((await state(transactionID)).webhooks.length > 0) break
    await sleep(500)
  }
  await sleep(1500)

  const after = await state(transactionID)
  result.seconds = Math.round((Date.now() - started) / 100) / 10
  result.webhooks = after.webhooks
  result.confirms = after.confirms.map((c) => ({ at: c.at, message: c.body?.message, ms: c.ms, status: c.status }))
  result.transactionStatus = after.transaction?.status
  result.orders = after.orders
  result.stockAfter = after.stock[0]?.inventory
  result.cartPurchased = after.cartPurchased
  result.statusEndpoint = (
    await api('POST', '/api/payments/mollie/status', { secret: seeded.secret, transactionID })
  ).body
  return result
}

const browser = await chromium.launch({ headless: true })
const results = []
try {
  for (const scenario of selected) {
    try {
      const result = await run(browser, scenario)
      results.push(result)
      console.log(JSON.stringify(result))
    } catch (error) {
      results.push({ error: String(error?.message || error).slice(0, 300), name: scenario.name })
      console.log(JSON.stringify(results.at(-1)))
    }
  }
} finally {
  await browser.close()
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results, null, 2))
}
