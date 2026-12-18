/**
 * The REAL `confirm-order` handler of @payloadcms/plugin-ecommerce (the version
 * in devDependencies), run against the in-memory payload stub.
 *
 * The handler is not exported by the package, so it is imported by file path
 * from the package's `dist`. Running the plugin's own code rather than a copy of
 * it is the point: these tests measure the adapter against the contract the
 * plugin actually enforces (`finalizeOrder` called exactly once, the
 * compare-and-set, the stock decrement), and they break when a new plugin
 * release changes it.
 */
import { makeReq } from './payload-stub.js'

const pluginEntry = import.meta.resolve('@payloadcms/plugin-ecommerce')
const { confirmOrderHandler } = await import(new URL('./endpoints/confirmOrder.js', pluginEntry).href)

/**
 * Calls `POST /api/payments/mollie/confirm-order` the way the plugin would, with
 * the adapter's `confirmOrder` as the payment method. Returns the HTTP answer
 * plus what the adapter itself returned or threw, and how many times it called
 * `finalizeOrder`.
 */
export const confirmThroughPlugin = async ({ adapterConfirmOrder, data, payload, user }) => {
  const seen = { adapterError: undefined, adapterResult: undefined, finalizeCalls: 0 }

  const paymentMethod = {
    name: 'mollie',
    confirmOrder: async (args) => {
      const finalizeOrder = async (finalizeArgs) => {
        seen.finalizeCalls += 1

        return await args.finalizeOrder(finalizeArgs)
      }

      try {
        seen.adapterResult = await adapterConfirmOrder({ ...args, finalizeOrder })

        return seen.adapterResult
      } catch (error) {
        seen.adapterError = error
        throw error
      }
    },
  }

  const handler = confirmOrderHandler({
    cartsSlug: 'carts',
    currenciesConfig: { defaultCurrency: 'PLN', supportedCurrencies: [{ code: 'PLN', decimals: 2 }] },
    ordersSlug: 'orders',
    paymentMethod,
    productsSlug: 'products',
    transactionsSlug: 'transactions',
    variantsSlug: 'variants',
  })

  const response = await handler(makeReq(payload, { data, user }))

  return { ...seen, body: await response.json(), status: response.status }
}
