# @wellmade-online/payload-ecommerce-core

Shared core of the Wellmade payment adapters for [`@payloadcms/plugin-ecommerce`](https://payloadcms.com) 3.90 and newer.

**You do not install this package yourself.** It comes with an adapter:

- [`@wellmade-online/payload-ecommerce-tpay`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay): Tpay (BLIK, bank transfers and cards for Polish shops)
- [`@wellmade-online/payload-ecommerce-mollie`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-mollie): Mollie (cards, BLIK, Przelewy24, iDEAL and the other Mollie methods)

## What it does

Everything here is independent of the payment provider:

- `settleTransaction` settles a payment the provider has verified, with the same compare-and-set the plugin uses, so the provider's notification and the buyer's return can race and still end with one order and one stock decrement.
- `confirmWithPlugin` handles the buyer's return: it verifies the payment with the provider, then calls the plugin's `finalizeOrder` exactly once.
- `transactionStatusEndpoint` is a read-only status endpoint the checkout can poll.
- `assertTransactionAccess` decides who may touch a payment: its logged in owner, or whoever holds the secret of the cart it was made from.
- `assertCartNotPurchased` refuses a cart that still holds products it has already been paid for. The plugin keeps using the same cart after a purchase, so products added later are let through.
- Amounts move between minor units and decimal strings without floating point, and a currency without two decimal places is refused instead of being scaled wrongly.

Why adapters need this since 3.90: [the `confirmOrder` contract and what changed](https://github.com/s1awek/payload-ecommerce-payments/blob/master/docs/plugin-ecommerce-contract.md).

## Stability

The exports exist for the adapters above. Before 1.0 a minor version may change them, and the adapters pin the range they work with. If you are writing an adapter for another provider and want to build on this, open an [issue](https://github.com/s1awek/payload-ecommerce-payments/issues) first.

## License

MIT
