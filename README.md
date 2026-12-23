# Payment adapters for Payload ecommerce

Payment adapters for [`@payloadcms/plugin-ecommerce`](https://www.npmjs.com/package/@payloadcms/plugin-ecommerce)
(Payload CMS 3, plugin 3.90 or newer), built on one shared core.

| Package | What it does | Docs |
|---|---|---|
| [`@wellmade-online/payload-ecommerce-tpay`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-tpay) | Tpay: BLIK, bank transfers and cards for Polish shops | [README](packages/tpay/README.md), [po polsku](packages/tpay/docs/README.pl.md) |
| [`@wellmade-online/payload-ecommerce-mollie`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-mollie) | Mollie: cards, BLIK, Przelewy24, iDEAL, Bancontact, PayPal, bank transfer and more on Mollie's hosted checkout ([list](packages/mollie/README.md#payment-methods)) | [README](packages/mollie/README.md), [po polsku](packages/mollie/docs/README.pl.md) |
| [`@wellmade-online/payload-ecommerce-core`](https://www.npmjs.com/package/@wellmade-online/payload-ecommerce-core) | Shared core the adapters depend on; installed with them | [README](packages/core/README.md) |

**Tpay, 23 December 2026:** version 0.1.0 does not work with plugin 3.90 and later (a buyer who has paid gets an
HTTP 500 and no stock is taken). Version 0.2.0 fixes that, but no payment in the Tpay sandbox has confirmed it yet,
because the sandbox has refused the requests of this project since 18 December 2026. Details in the
[package README](packages/tpay/README.md).

The core settles a payment with the same compare-and-set the plugin uses, confirms the buyer's return with the
provider before calling the plugin's `finalizeOrder`, and adds a read-only status endpoint, so one payment gives
exactly one order whichever arrives first: the provider's notification or the buyer. How the plugin's
`confirmOrder` contract changed in 3.90 and what that means for adapters: [docs/plugin-ecommerce-contract.md](docs/plugin-ecommerce-contract.md).

This repository was called `payload-ecommerce-tpay` until December 2026; old links redirect here.

## Development

pnpm workspace, Node 20.9 or newer.

```sh
pnpm install
pnpm build
pnpm test
```

## License

MIT
