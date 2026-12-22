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

/**
 * Refuses a cart that has already been paid for.
 *
 * `purchasedAt` is written by whoever closed the order (the plugin's own
 * `confirm-order` settlement, `settleTransaction` here), and a cart carrying it has
 * goods behind it that are already sold. Starting a second payment from the
 * same cart takes money for them twice, and the customer has no way of telling
 * the two checkouts apart.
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

  const refuse = (purchasedAt: unknown): never => {
    throw new Error(
      `Cart ${String(cart?.id)} was already paid for (purchasedAt: ${String(purchasedAt)}). Create a new cart instead of paying for this one twice.`,
    )
  }

  if (cart?.purchasedAt) {
    refuse(cart.purchasedAt)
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
      select: { purchasedAt: true },
    })) as AnyDoc | undefined
  } catch (error) {
    req.payload.logger.warn({
      err: error,
      msg: `${logPrefix}: cart ${String(cart.id)} could not be read before starting a payment, so its purchasedAt flag was not checked`,
    })

    return
  }

  if (stored?.purchasedAt) {
    refuse(stored.purchasedAt)
  }
}
