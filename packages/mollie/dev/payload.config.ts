/**
 * Minimal development host: real Payload + the e-commerce plugin + the Mollie
 * adapter. No Next.js: the run goes through the endpoints the plugin and the
 * adapter register, served by `server.mts`.
 *
 * Unlike the Tpay host, the plugin's access functions here check a role
 * instead of letting everyone in: the e2e driver seeds through the local API
 * and pays as a guest with the cart secret, which is exactly what a real shop
 * does, so nothing needs to be wide open.
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { ecommercePlugin } from '@payloadcms/plugin-ecommerce'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildConfig } from 'payload'

// Taken from the parent directory, straight from dist, so the adapter does not
// need to be installed as a package. It depends on the shared core package
// through the workspace link, which resolves `payload` to the core package's
// own dev copy of 3.96.0; the core only acts on `req.payload.db`, so the run is
// the same, but a check of a packed release belongs in a host that installs
// the tarballs.
import { EUR, mollieAdapter, PLN } from '../dist/index.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const publicAddress = (process.env.NEXT_PUBLIC_SERVER_URL || '').replace(/\/+$/, '')

type AccessArgs = { req: { user?: null | { id: number | string; role?: string } } }

const isAdmin = ({ req }: AccessArgs) => req.user?.role === 'admin'

export default buildConfig({
  admin: { disable: true },
  collections: [
    {
      slug: 'users',
      auth: true,
      fields: [{ name: 'role', type: 'select', defaultValue: 'customer', options: ['admin', 'customer'] }],
    },
  ],
  db: sqliteAdapter({
    client: { url: process.env.DATABASE_URI || `file:${path.resolve(dirname, 'mollie-dev.db')}` },
    push: true,
  }),
  editor: lexicalEditor(),
  plugins: [
    ecommercePlugin({
      access: {
        adminOnlyFieldAccess: isAdmin,
        adminOrPublishedStatus: ({ req }: AccessArgs) => (isAdmin({ req }) ? true : { _status: { equals: 'published' } }),
        isAdmin,
        isDocumentOwner: ({ req }: AccessArgs) =>
          isAdmin({ req }) ? true : req.user ? { customer: { equals: req.user.id } } : false,
        publicAccess: () => true,
      },
      // CHF and SEK for TWINT and Swish, defined the way a shop would define them.
      currencies: {
        defaultCurrency: 'PLN',
        supportedCurrencies: [
          PLN,
          EUR,
          { code: 'CHF', decimals: 2, label: 'Swiss franc', symbol: 'CHF' },
          { code: 'SEK', decimals: 2, label: 'Swedish krona', symbol: 'kr' },
        ],
      },
      customers: { slug: 'users' },
      payments: {
        paymentMethods: [
          mollieAdapter({
            // MOLLIE_API_KEY from the environment; a test_ key for this host.
            locale: 'en_US',
            // Fixes the method on Mollie's page, e.g. MOLLIE_METHOD=blik. The e2e
            // run needs it for the unpaid outcomes: without a fixed method Mollie
            // sends the buyer back to its method list and the payment stays open.
            ...(process.env.MOLLIE_METHOD ? { method: process.env.MOLLIE_METHOD } : {}),
            // The adapter appends `transactionID` to this address.
            redirectUrl: `${publicAddress || 'http://127.0.0.1:8098'}/return`,
            // The webhook address is derived from NEXT_PUBLIC_SERVER_URL, so the
            // derivation itself is part of what a run measures.
          }),
        ],
      },
      // `products` must be given explicitly: without it Payload's initialisation
      // aborts with InvalidFieldRelationship (the cart still points at products).
      // See the Tpay host's config for the measurement.
      products: {
        productsCollectionOverride: ({ defaultCollection }) => ({
          ...defaultCollection,
          fields: [...defaultCollection.fields, { name: 'title', type: 'text' }],
        }),
      },
    }),
  ],
  secret: process.env.PAYLOAD_SECRET || 'development-host-not-production',
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})
