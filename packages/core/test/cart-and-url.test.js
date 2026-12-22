import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { flattenCartItems, publicEndpointUrl } from '../dist/index.js'

const text = (name) => ({ name, type: 'text' })

// The shape Payload keeps on `payload.collections[slug].config`: `flattenedFields`
// on the collection and on every field that has fields of its own.
const itemFields = [
  { name: 'product', type: 'relationship' },
  { name: 'quantity', type: 'number' },
  { name: 'warehouse', type: 'relationship' },
  { name: 'meta', type: 'json' },
  {
    name: 'customizations',
    type: 'array',
    flattenedFields: [text('label'), { name: 'layers', type: 'array', flattenedFields: [text('color')] }],
  },
  {
    name: 'extras',
    type: 'blocks',
    blockReferences: ['shared'],
    blocks: [{ slug: 'wrap', flattenedFields: [{ name: 'ribbons', type: 'array', flattenedFields: [text('color')] }] }],
  },
  { name: 'gift', type: 'group', flattenedFields: [{ name: 'cards', type: 'array', flattenedFields: [text('text')] }] },
]

const schema = {
  req: {
    payload: {
      blocks: { shared: { slug: 'shared', flattenedFields: [{ name: 'notes', type: 'array', flattenedFields: [text('n')] }] } },
      collections: { payments: { config: { flattenedFields: [{ name: 'items', type: 'array', flattenedFields: itemFields }] } } },
    },
  },
  transactionsSlug: 'payments',
}

describe('flattenCartItems', () => {
  it('drops the row ids of lists inside an item, at every depth, in arrays, blocks and groups', () => {
    const [item] = flattenCartItems(
      [
        {
          id: 'row-1',
          customizations: [{ id: 'c1', label: 'Anna', layers: [{ id: 'l1', color: 'red' }] }],
          extras: [
            { id: 'b1', blockType: 'wrap', ribbons: [{ id: 'r1', color: 'gold' }] },
            { id: 'b2', blockType: 'shared', notes: [{ id: 'n1', n: 'x' }] },
          ],
          gift: { cards: [{ id: 'g1', text: 'hi' }] },
          product: { id: 'p1' },
          quantity: 1,
        },
      ],
      schema,
    )

    assert.deepEqual(item, {
      customizations: [{ label: 'Anna', layers: [{ color: 'red' }] }],
      extras: [
        { blockType: 'wrap', ribbons: [{ color: 'gold' }] },
        { blockType: 'shared', notes: [{ n: 'x' }] },
      ],
      gift: { cards: [{ text: 'hi' }] },
      product: 'p1',
      quantity: 1,
    })
  })

  it('keeps ids that are not row ids: a populated relationship and a JSON value', () => {
    const [item] = flattenCartItems(
      [{ id: 'row-1', meta: [{ id: 'mine' }], product: 'p1', quantity: 1, warehouse: { id: 7, name: 'North' } }],
      schema,
    )

    assert.deepEqual(item.warehouse, { id: 7, name: 'North' })
    assert.deepEqual(item.meta, [{ id: 'mine' }])
  })

  it('leaves the cart it was given untouched', () => {
    const items = [{ id: 'row-1', customizations: [{ id: 'c1', label: 'Anna' }], product: 'p1', quantity: 1 }]
    flattenCartItems(items, schema)
    assert.equal(items[0].customizations[0].id, 'c1')
    assert.equal(items[0].id, 'row-1')
  })

  it('without a schema drops only the cart row id', () => {
    const [item] = flattenCartItems([{ id: 'row-1', customizations: [{ id: 'c1' }], product: 'p1', quantity: 1 }])
    assert.deepEqual(item, { customizations: [{ id: 'c1' }], product: 'p1', quantity: 1 })
  })
})

describe('publicEndpointUrl', () => {
  const before = process.env.NEXT_BASE_PATH
  afterEach(() => {
    if (before === undefined) delete process.env.NEXT_BASE_PATH
    else process.env.NEXT_BASE_PATH = before
  })

  const url = (serverUrl, api) =>
    publicEndpointUrl({
      path: '/payments/x/webhook',
      req: { payload: { config: api === undefined ? {} : { routes: { api } } } },
      serverUrl,
    })

  it('uses /api by default and the configured API route when there is one', () => {
    assert.equal(url('https://shop.example/'), 'https://shop.example/api/payments/x/webhook')
    assert.equal(url('https://shop.example', '/backend/'), 'https://shop.example/backend/payments/x/webhook')
  })

  it('adds the Next.js base path, once', () => {
    process.env.NEXT_BASE_PATH = '/store'
    assert.equal(url('https://shop.example'), 'https://shop.example/store/api/payments/x/webhook')
    assert.equal(url('https://shop.example/store/'), 'https://shop.example/store/api/payments/x/webhook')
  })

  it('has nothing to build without a public address', () => {
    assert.equal(url(undefined), undefined)
    assert.equal(url(''), undefined)
  })
})
