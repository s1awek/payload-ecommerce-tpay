import type { PayloadRequest } from 'payload'

type AnyDoc = Record<string, any>

/** The part of a sanitized Payload field (`flattenedFields`) this file reads. */
type SchemaField = {
  blockReferences?: (AnyDoc | string)[]
  blocks?: AnyDoc[]
  flattenedFields?: SchemaField[]
  name?: string
  type: string
}

const withoutId = (row: AnyDoc): AnyDoc => {
  const { id: _rowID, ...rest } = row

  return rest
}

const isRow = (value: unknown): value is AnyDoc =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * Drops the row ids of every array and blocks field inside `value`, following the
 * schema. The schema is what tells a row id from any other `id`: the plugin loads
 * the cart with `depth: 2`, so a custom relationship arrives as a whole document,
 * and a JSON field may hold any object. Those keep their ids.
 */
const withoutNestedRowIDs = (value: AnyDoc, fields: SchemaField[], sharedBlocks: AnyDoc): AnyDoc => {
  const result = { ...value }

  for (const field of fields) {
    const current = field.name ? result[field.name] : undefined

    if (!field.name || !current) {
      continue
    }

    if (field.type === 'array' && Array.isArray(current)) {
      result[field.name] = current.map((row) =>
        isRow(row) ? withoutNestedRowIDs(withoutId(row), field.flattenedFields ?? [], sharedBlocks) : row,
      )
    } else if (field.type === 'blocks' && Array.isArray(current)) {
      const blocks = [...(field.blockReferences ?? []), ...(field.blocks ?? [])].map((block) =>
        typeof block === 'string' ? sharedBlocks[block] : block,
      )

      result[field.name] = current.map((row) =>
        isRow(row)
          ? withoutNestedRowIDs(
              withoutId(row),
              blocks.find((block) => block?.slug === row.blockType)?.flattenedFields ?? [],
              sharedBlocks,
            )
          : row,
      )
    } else if ((field.type === 'group' || field.type === 'tab') && isRow(current)) {
      result[field.name] = withoutNestedRowIDs(current, field.flattenedFields ?? [], sharedBlocks)
    }
  }

  return result
}

/**
 * Flattens cart items into the shape stored on the transaction and the order.
 *
 * The cart row's own `id` is dropped, and so are the row ids of any list a shop
 * added inside a cart item (personalisations, options): pass `schema` for that. In the SQL adapters an array row id is the
 * primary key of the array table (`transactions_items.id`), so a transaction that
 * reuses the cart's row ids can be written once per cart: the second payment from
 * the same cart (after a failed, canceled, expired or abandoned first one) failed
 * with `UNIQUE constraint failed: transactions_items.id` and left an empty pending
 * transaction behind (acceptance run 21.12.2026, SQLite, plugin 3.90.0-3.97.0).
 * Payload gives every new row a fresh id. A list inside an item has its own table
 * and failed the same way (`transactions_items_customizations.id`, acceptance run
 * 22.12.2026).
 */
export const flattenCartItems = (
  items: AnyDoc[],
  schema?: { req: PayloadRequest; transactionsSlug: string },
): AnyDoc[] => {
  const payload = schema?.req.payload as AnyDoc | undefined
  const transactionFields: SchemaField[] =
    payload?.collections?.[schema?.transactionsSlug ?? '']?.config?.flattenedFields ?? []
  const itemFields = transactionFields.find((field) => field.name === 'items')?.flattenedFields ?? []

  return items.map((item) => {
    const productID = typeof item.product === 'object' ? item.product?.id : item.product
    const variantID = item.variant
      ? typeof item.variant === 'object'
        ? item.variant?.id
        : item.variant
      : undefined

    const { product: _product, variant: _variant, ...customProperties } = withoutId(item)

    return {
      ...withoutNestedRowIDs(customProperties, itemFields, payload?.blocks ?? {}),
      product: productID,
      quantity: item.quantity,
      ...(variantID ? { variant: variantID } : {}),
    }
  })
}

/** Second at which a cart row was created, read from its ObjectId; undefined for any other id. */
const rowCreatedAt = (row: AnyDoc): number | undefined =>
  typeof row?.id === 'string' && /^[0-9a-f]{24}$/i.test(row.id)
    ? Number.parseInt(row.id.slice(0, 8), 16)
    : undefined

/**
 * True when the cart holds nothing that was in it at the moment it was paid for.
 * Compared in whole seconds, the precision of an ObjectId. A row from the very
 * second of the purchase counts as new: nobody adds a product and gets a payment
 * for it settled within one second.
 */
const holdsOnlyNewRows = (cart: AnyDoc): boolean => {
  const items: unknown = cart.items
  const purchasedAt = Math.floor(Date.parse(String(cart.purchasedAt)) / 1000)

  if (!Array.isArray(items) || items.length === 0 || Number.isNaN(purchasedAt)) {
    return false
  }

  return items.every((row) => {
    const createdAt = isRow(row) ? rowCreatedAt(row) : undefined

    return createdAt !== undefined && createdAt >= purchasedAt
  })
}

/**
 * Refuses to take money again for goods this cart has already been paid for.
 *
 * `purchasedAt` is written by whoever closed the order (the plugin's own
 * `confirm-order` settlement, `settleTransaction` here). A buyer who paid and never
 * came back to the shop still has the paid products in the cart, and starting a
 * second payment from it takes money for them twice.
 *
 * The flag alone does not say that. The plugin never replaces a cart after a
 * purchase and never clears `purchasedAt`: its `clearCart` empties `items`, and the
 * same cart, with the flag of the previous purchase, carries the next one. Refusing
 * every flagged cart therefore refused every later purchase of the same buyer
 * (found 22.12.2026 in Payload's own ecommerce template, plugin 3.97.0). What
 * decides is whether a row was already there when the cart was paid for: Payload
 * gives every array row an ObjectId when it is added, and the first four bytes of
 * an ObjectId are the time it was made. Raising the quantity of a row keeps its id,
 * so a paid row stays a paid row. A row whose id carries no time cannot be judged
 * and is treated as paid.
 *
 * The flag has to be read from the database rather than trusted to be on the
 * object handed in: the plugin's `initiate-payment` endpoint loads the cart with
 * `select: { id, currency, customerEmail, items, subtotal }` (measured on
 * plugin-ecommerce 3.88.0, the same in 3.96.0), so `purchasedAt` is simply not there, and a check
 * against the passed object alone would never fire.
 *
 * A cart that cannot be read at all is not evidence of a second payment, so it
 * does not block the checkout; it leaves a warning in the log instead. The
 * plugin loaded the same cart moments earlier, so a failure here is a transient
 * one, and refusing a real payment over it would be the worse mistake.
 */
export const assertCartNotPurchased = async (args: {
  cart: AnyDoc
  cartsSlug: string
  /** Prefix of log lines, e.g. the provider name. */
  logPrefix?: string
  req: PayloadRequest
}): Promise<void> => {
  const { cart, cartsSlug, logPrefix = 'Payment', req } = args

  const refusePaidRows = (paid: AnyDoc): void => {
    if (paid.purchasedAt && !holdsOnlyNewRows(paid)) {
      throw new Error(
        `Cart ${String(cart?.id)} was already paid for (purchasedAt: ${String(paid.purchasedAt)}) and still holds products from that purchase. Empty the cart and add the products again instead of paying for them twice.`,
      )
    }
  }

  if (cart?.purchasedAt) {
    refusePaidRows(cart)
  }

  if (!cart?.id) {
    return
  }

  let stored: AnyDoc | undefined

  try {
    stored = (await req.payload.findByID({
      id: cart.id,
      collection: cartsSlug,
      depth: 0,
      overrideAccess: true,
      req,
      select: { items: true, purchasedAt: true },
    })) as AnyDoc | undefined
  } catch (error) {
    req.payload.logger.warn({
      err: error,
      msg: `${logPrefix}: cart ${String(cart.id)} could not be read before starting a payment, so its purchasedAt flag was not checked`,
    })

    return
  }

  if (stored) {
    refusePaidRows(stored)
  }
}
