import type { Field, GroupField } from 'payload'

import type { Currency, PaymentAdapter, PaymentAdapterClient } from '@payloadcms/plugin-ecommerce/types'

import { transactionStatusEndpoint } from '@wellmade-online/payload-ecommerce-core'

import { MollieClient, modeOfApiKey } from './client.js'
import { confirmOrder } from './confirmOrder.js'
import { webhookEndpoint } from './endpoints/webhook.js'
import { initiatePayment } from './initiatePayment.js'
import type { MollieAdapterArgs, MollieAdapterClientArgs } from './types.js'

export const MOLLIE_PAYMENT_METHOD = 'mollie'

export const EUR: Currency = {
  code: 'EUR',
  decimals: 2,
  label: 'Euro',
  symbol: '€',
}

const firstDefined = (...values: (string | undefined)[]): string | undefined =>
  values.find((value) => typeof value === 'string' && value.length > 0)

/**
 * Mollie payment adapter for @payloadcms/plugin-ecommerce 3.90.0 and later.
 *
 * Mollie is a redirect method: the shop creates a payment, the buyer pays on
 * Mollie's page, and the result comes back by two independent routes - Mollie's
 * webhook and the buyer's return. The return goes through the plugin's
 * `confirm-order` and its `finalizeOrder`; the webhook settles with the same
 * compare-and-set, from the shared core. Either one alone finishes the order,
 * and together they still make one order and one stock decrement.
 */
export const mollieAdapter = (props: MollieAdapterArgs = {}): PaymentAdapter => {
  const label = props.label || 'Mollie'
  const groupOverrides = props.groupOverrides

  const apiKey = firstDefined(props.apiKey, process.env.MOLLIE_API_KEY)

  if (!apiKey) {
    throw new Error('Mollie adapter requires apiKey (or MOLLIE_API_KEY in the environment).')
  }

  if (!modeOfApiKey(apiKey)) {
    throw new Error(
      'Mollie adapter: apiKey (or MOLLIE_API_KEY) must be a test_ or live_ API key from the Mollie dashboard (Developers > API keys). Organisation access tokens are not supported.',
    )
  }

  const serverUrl = firstDefined(process.env.NEXT_PUBLIC_SERVER_URL, process.env.PAYLOAD_PUBLIC_SERVER_URL)

  // Only an explicit `webhookUrl` is fixed here. The derived address needs the
  // shop's API route (`routes.api`, `/api` by default), known only from the
  // running Payload config, so `initiate` builds it per request: a shop on
  // `/backend` got a webhook pointing at `/api/...`, which answered 404, and
  // Mollie's reports never arrived (acceptance run 21.12.2026).
  const webhookUrl = props.webhookUrl

  const client = new MollieClient({
    apiKey,
    ...(props.apiBaseUrl ? { baseUrl: props.apiBaseUrl } : {}),
    ...(props.timeoutMs === undefined ? {} : { timeoutMs: props.timeoutMs }),
  })

  const resolved: MollieAdapterArgs & { client: MollieClient; serverUrl?: string } = {
    ...props,
    apiKey,
    client,
    ...(webhookUrl ? { webhookUrl } : {}),
    ...(serverUrl ? { serverUrl } : {}),
  }

  const baseFields: Field[] = [
    {
      name: 'paymentId',
      type: 'text',
      admin: { readOnly: true },
      index: true,
      label: 'Mollie payment ID',
    },
    {
      name: 'mode',
      type: 'text',
      admin: { readOnly: true },
      label: 'Mollie mode (test or live)',
    },
    {
      name: 'checkoutUrl',
      type: 'text',
      admin: { readOnly: true },
      label: 'Mollie checkout URL',
    },
    {
      name: 'shippingAddress',
      type: 'json',
      admin: { readOnly: true },
      label: 'Shipping address snapshot',
    },
  ]

  const groupField: GroupField = {
    name: MOLLIE_PAYMENT_METHOD,
    type: 'group',
    ...groupOverrides,
    admin: {
      condition: (data) => data?.paymentMethod === MOLLIE_PAYMENT_METHOD,
      ...groupOverrides?.admin,
    },
    fields:
      groupOverrides?.fields && typeof groupOverrides.fields === 'function'
        ? groupOverrides.fields({ defaultFields: baseFields })
        : baseFields,
  }

  return {
    name: MOLLIE_PAYMENT_METHOD,
    confirmOrder: confirmOrder(resolved),
    endpoints: [
      webhookEndpoint(resolved),
      transactionStatusEndpoint({
        ...(props.cartsSlug ? { cartsSlug: props.cartsSlug } : {}),
        logPrefix: 'Mollie',
        providerIdField: 'mollie.paymentId',
        providerIdKey: 'molliePaymentID',
        ...(props.transactionsSlug ? { transactionsSlug: props.transactionsSlug } : {}),
      }),
    ],
    group: groupField,
    initiatePayment: initiatePayment(resolved),
    label,
  }
}

/** Browser-side counterpart of the adapter. */
export const mollieAdapterClient = (props: MollieAdapterClientArgs = {}): PaymentAdapterClient => ({
  name: MOLLIE_PAYMENT_METHOD,
  confirmOrder: true,
  initiatePayment: true,
  label: props.label || 'Card, BLIK, Przelewy24 and more (Mollie)',
})

export {
  MOLLIE_API_URL,
  MollieApiError,
  MollieClient,
  modeOfApiKey,
  type MollieAmount,
  type MollieClientOptions,
  type MollieMode,
  type MolliePayment,
  type MolliePaymentRequest,
} from './client.js'
export { idempotencyKeyFor, MOLLIE_DESCRIPTION_MAX } from './initiatePayment.js'
export {
  assertModeMatches,
  assertPaymentMatchesTransaction,
  isFullyReturned,
  MOLLIE_FINAL_UNPAID,
  MOLLIE_IN_PROGRESS,
  MOLLIE_PAID,
} from './remote.js'
export { isUnreachableFromInternet } from './url.js'
export {
  buildOrderData,
  decimalStringToMinor,
  markTransactionStatus,
  minorToDecimalString,
  PLN,
  settleTransaction,
  SettlementPendingError,
} from '@wellmade-online/payload-ecommerce-core'
export type { MollieAdapterArgs, MollieAdapterClientArgs } from './types.js'
