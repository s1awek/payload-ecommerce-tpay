import type { Field, GroupField } from 'payload'

import type { PaymentAdapter, PaymentAdapterClient } from '@payloadcms/plugin-ecommerce/types'

import { transactionStatusEndpoint } from '@wellmade-online/payload-ecommerce-core'

import { TpayClient } from './client.js'
import { confirmOrder } from './confirmOrder.js'
import { blikEndpoint, blikStatusEndpoint } from './endpoints/blik.js'
import { notificationsEndpoint } from './endpoints/notifications.js'
import { initiatePayment } from './initiatePayment.js'
import type { TpayAdapterArgs, TpayAdapterClientArgs } from './types.js'

export const TPAY_PAYMENT_METHOD = 'tpay'

const firstDefined = (...values: (string | undefined)[]): string | undefined =>
  values.find((value) => typeof value === 'string' && value.length > 0)

/**
 * Tpay payment adapter for @payloadcms/plugin-ecommerce.
 *
 * Tpay is a redirect method: the shop creates a transaction, sends the payer to
 * the Tpay page, and the result comes back by two independent routes - a
 * server-to-server notification and the return of the browser. The return goes
 * through the plugin's `confirm-order` and its `finalizeOrder`; the notification
 * (and a BLIK status poll) settles with the same compare-and-set, from the
 * shared core. Requires @payloadcms/plugin-ecommerce 3.90.0 or later.
 */
export const tpayAdapter = (props: TpayAdapterArgs = {}): PaymentAdapter => {
  const label = props.label || 'Tpay'
  const groupOverrides = props.groupOverrides

  const clientId = firstDefined(props.clientId, process.env.TPAY_CLIENT_ID)
  const clientSecret = firstDefined(props.clientSecret, process.env.TPAY_CLIENT_SECRET)
  const securityCode = firstDefined(props.securityCode, process.env.TPAY_SECURITY_CODE)
  const merchantId = props.merchantId ?? process.env.TPAY_MERCHANT_ID
  const sandbox = props.sandbox ?? process.env.TPAY_SANDBOX === 'true'

  const serverUrl = firstDefined(
    process.env.NEXT_PUBLIC_SERVER_URL,
    process.env.PAYLOAD_PUBLIC_SERVER_URL,
  )

  if (!clientId || !clientSecret) {
    throw new Error(
      'Tpay adapter requires clientId and clientSecret (or TPAY_CLIENT_ID and TPAY_CLIENT_SECRET in the environment).',
    )
  }

  const client = new TpayClient({
    ...(props.apiBaseUrl ? { baseUrl: props.apiBaseUrl } : {}),
    clientId,
    clientSecret,
    sandbox,
    ...(props.timeoutMs === undefined ? {} : { timeoutMs: props.timeoutMs }),
  })

  // The notification address is not fixed here: without an explicit
  // `notificationUrl`, `initiate` derives it from `serverUrl` per request,
  // because the API route (`routes.api`) is known only from the running config.
  const resolved: TpayAdapterArgs & { client: TpayClient; serverUrl?: string } = {
    ...props,
    client,
    clientId,
    clientSecret,
    merchantId,
    sandbox,
    ...(serverUrl ? { serverUrl } : {}),
    ...(securityCode ? { securityCode } : {}),
  }

  const baseFields: Field[] = [
    {
      name: 'transactionId',
      type: 'text',
      admin: { readOnly: true },
      label: 'Tpay transaction ID',
    },
    {
      name: 'title',
      type: 'text',
      admin: { readOnly: true },
      label: 'Tpay transaction title',
    },
    {
      name: 'paymentUrl',
      type: 'text',
      admin: { readOnly: true },
      label: 'Tpay payment URL',
    },
    {
      name: 'shippingAddress',
      type: 'json',
      admin: { readOnly: true },
      label: 'Shipping address snapshot',
    },
  ]

  const groupField: GroupField = {
    name: TPAY_PAYMENT_METHOD,
    type: 'group',
    ...groupOverrides,
    admin: {
      condition: (data) => data?.paymentMethod === TPAY_PAYMENT_METHOD,
      ...groupOverrides?.admin,
    },
    fields:
      groupOverrides?.fields && typeof groupOverrides.fields === 'function'
        ? groupOverrides.fields({ defaultFields: baseFields })
        : baseFields,
  }

  return {
    name: TPAY_PAYMENT_METHOD,
    confirmOrder: confirmOrder(resolved),
    // The BLIK endpoints stand ALONGSIDE the plugin's endpoints. A BLIK status
    // poll settles with the shared core's compare-and-set rather than through
    // `confirm-order`, because the plugin answers every error there (including
    // "not paid yet") with the same 500. `/status` reads the database only.
    endpoints: [
      notificationsEndpoint(resolved),
      blikEndpoint(resolved),
      blikStatusEndpoint(resolved),
      transactionStatusEndpoint({
        ...(props.cartsSlug ? { cartsSlug: props.cartsSlug } : {}),
        logPrefix: 'Tpay',
        providerIdField: 'tpay.transactionId',
        providerIdKey: 'tpayTransactionID',
        ...(props.transactionsSlug ? { transactionsSlug: props.transactionsSlug } : {}),
      }),
    ],
    group: groupField,
    initiatePayment: initiatePayment(resolved),
    label,
  }
}

/** Browser-side counterpart of the adapter. */
export const tpayAdapterClient = (props: TpayAdapterClientArgs = {}): PaymentAdapterClient => ({
  name: TPAY_PAYMENT_METHOD,
  confirmOrder: true,
  initiatePayment: true,
  label: props.label || 'BLIK, bank transfer, card (Tpay)',
})

export {
  apiAmountToMinor,
  decimalStringToMinor,
  minorToDecimalString,
  normalizeAmountString,
} from './amount.js'
export { assertRemoteMatchesTransaction, RemoteMismatchError } from './remote.js'
export {
  TpayApiError,
  TpayClient,
  TPAY_PRODUCTION_URL,
  TPAY_SANDBOX_URL,
  type TpayClientOptions,
  type TpayPayer,
  type TpayPayRequest,
  type TpayTransaction,
  type TpayTransactionRequest,
} from './client.js'
export {
  assertBlikToken,
  assertTransactionAccess,
  BLIK_CHANNEL_ID,
  BLIK_METHOD,
  BLIK_TOKEN_LENGTH,
  BlikError,
  normalizeBlikToken,
} from './blik.js'
export {
  isSupportedCurrency,
  minorUnitDecimals,
  PLN,
  TPAY_CURRENCY_DECIMALS,
} from './currencies.js'
export {
  buildOrderData,
  markTransactionStatus,
  settleTransaction,
  SettlementPendingError,
} from '@wellmade-online/payload-ecommerce-core'
export type { TpayAdapterArgs, TpayAdapterClientArgs } from './types.js'
export {
  allowedX5uHostsFor,
  isChecksumValid,
  jwsRootCertificateUrl,
  notificationChecksum,
  parseNotificationBody,
  verifyJwsSignature,
  type TpayNotification,
} from './verify.js'
