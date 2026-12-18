/**
 * Storefront example: two calls with Mollie's page in between.
 */

type InitiateResponse = {
  message: string
  molliePaymentID: string
  paymentUrl: string
  transactionID: number | string
}

/**
 * Step 1. Called when the customer clicks "Pay". The adapter appends
 * `transactionID` to the return address, so the return page gets it back from
 * the URL. The cart `secret` is not in the URL (it must never travel in one),
 * so keep it in sessionStorage across the redirect.
 *
 * `secret` is what a guest cart is proved with. A logged in customer is
 * identified by their session and can leave it out; a guest who does gets
 * refused, because a transaction identifier alone proves nothing. The plugin
 * issues the secret once, when the cart is created, so keep it from there.
 */
export async function startPayment(args: {
  cartID: number | string
  customerEmail: string
  /** Cart secret from the plugin. Required for a guest cart. */
  secret?: string
  serverUrl: string
  shippingAddress?: Record<string, unknown>
}): Promise<InitiateResponse> {
  const response = await fetch(`${args.serverUrl}/api/payments/mollie/initiate`, {
    body: JSON.stringify({
      cartID: args.cartID,
      customerEmail: args.customerEmail,
      ...(args.secret ? { secret: args.secret } : {}),
      shippingAddress: args.shippingAddress,
    }),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })

  if (!response.ok) {
    throw new Error(`Payment could not be initiated: HTTP ${response.status}`)
  }

  const data = (await response.json()) as InitiateResponse

  sessionStorage.setItem('mollie:cartID', String(args.cartID))

  if (args.secret) {
    sessionStorage.setItem('mollie:cartSecret', args.secret)
  }

  window.location.href = data.paymentUrl

  return data
}

/**
 * Step 2. Called on the return page (`redirectUrl`). Mollie sends the buyer
 * there whatever happened, paid or not, so this is where the shop finds out.
 *
 * Mollie's webhook may have closed the order already, and that is normal: the
 * response then says "Order already confirmed" and carries the same order
 * identifier, not a second order.
 *
 * Every refusal comes back as the same HTTP 500 "Error confirming order." (the
 * plugin answers that way, whatever the adapter said), so a failure here does
 * not tell "not paid yet" from "never will be". Ask `paymentStatus` below: a
 * `pending` transaction is worth another look in a few seconds, `cancelled`,
 * `failed` and `expired` are final, a `succeeded` one already has its order.
 *
 * Calling this twice is safe, and the safety is on the server: the order is
 * settled once per transaction whichever path gets there first.
 */
export async function confirmPayment(args: {
  customerEmail: string
  serverUrl: string
}): Promise<{ accessToken?: string; message: string; orderID: number | string }> {
  const transactionID = new URLSearchParams(window.location.search).get('transactionID')
  const cartID = sessionStorage.getItem('mollie:cartID')
  const secret = sessionStorage.getItem('mollie:cartSecret') ?? undefined

  if (!transactionID || !cartID) {
    throw new Error('No transaction to confirm')
  }

  const response = await fetch(`${args.serverUrl}/api/payments/mollie/confirm-order`, {
    body: JSON.stringify({
      cartID,
      customerEmail: args.customerEmail,
      ...(secret ? { secret } : {}),
      transactionID,
    }),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })

  const data = await response.json()

  if (!response.ok) {
    throw new Error(data?.message || `Order could not be confirmed: HTTP ${response.status}`)
  }

  sessionStorage.removeItem('mollie:cartID')
  sessionStorage.removeItem('mollie:cartSecret')

  return data
}

/**
 * Where a payment stands, read from the shop's database: `pending`,
 * `processing`, `succeeded` (then with `orderID`), `failed`, `expired`,
 * `cancelled` or `refunded`. It never asks Mollie and never settles anything,
 * so it is safe to poll.
 */
export async function paymentStatus(args: {
  secret?: string
  serverUrl: string
  transactionID: number | string
}): Promise<{ orderID?: number | string; status: string; transactionID: number | string }> {
  const response = await fetch(`${args.serverUrl}/api/payments/mollie/status`, {
    body: JSON.stringify({
      ...(args.secret ? { secret: args.secret } : {}),
      transactionID: args.transactionID,
    }),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })

  const data = await response.json()

  if (!response.ok) {
    throw new Error(data?.message || `Payment status could not be read: HTTP ${response.status}`)
  }

  return data
}
