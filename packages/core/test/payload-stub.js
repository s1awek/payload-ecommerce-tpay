// In-memory payload stub shared with the provider packages' suites (copy of packages/tpay/test/helpers/payload-stub.js).
/**
 * `payload` stub for tests: in-memory collections, with real semantics for the
 * conditional update (`update` with `where`) and for the database adapter's
 * `db.updateOne` with `where` and `options.atomic` (a compare-and-set) and `$inc`.
 * The compare-and-set is what resolves the race between a notification and the
 * buyer's return, so a stub that always lets the update through would not
 * measure anything. Find and write happen without an `await` in between, so the
 * stub's compare-and-set is atomic the way a single UPDATE ... WHERE is.
 */

const getPath = (doc, path) =>
  String(path)
    .split('.')
    .reduce((acc, key) => (acc == null ? undefined : acc[key]), doc)

const idOf = (value) => (value && typeof value === 'object' ? value.id : value)

const equalsValue = (value, expected) =>
  Array.isArray(value)
    ? value.some((entry) => String(idOf(entry)) === String(expected))
    : String(idOf(value)) === String(expected)

const matches = (doc, where) => {
  if (!where || typeof where !== 'object') {
    return true
  }

  if (Array.isArray(where.and)) {
    return where.and.every((clause) => matches(doc, clause))
  }

  if (Array.isArray(where.or)) {
    return where.or.some((clause) => matches(doc, clause))
  }

  return Object.entries(where).every(([field, condition]) => {
    const value = getPath(doc, field)

    if (condition && typeof condition === 'object') {
      if ('equals' in condition) {
        return value != null && equalsValue(value, condition.equals)
      }
      if ('contains' in condition) {
        return value != null && equalsValue(value, condition.contains)
      }
      if ('in' in condition) {
        return value != null && condition.in.some((expected) => equalsValue(value, expected))
      }
      if ('exists' in condition) {
        return condition.exists ? value != null : value == null
      }
    }

    return String(value) === String(condition)
  })
}

export class PayloadStub {
  constructor() {
    this.collections = new Map()
    this.logs = { error: [], warn: [] }
    this.calls = []
    this.nextId = 1
    this.logger = {
      error: (entry) => this.logs.error.push(entry),
      info: () => {},
      warn: (entry) => this.logs.warn.push(entry),
    }
    this.db = {
      updateOne: async ({ collection, data, id, where }) => {
        this.calls.push({ collection, data, op: 'db.updateOne' })

        const doc =
          id !== undefined
            ? this.collection(collection).get(String(id))
            : this.docs(collection).find((candidate) => matches(candidate, where))

        if (!doc) {
          return null
        }

        const updated = { ...doc }

        for (const [key, value] of Object.entries(data)) {
          updated[key] =
            value && typeof value === 'object' && '$inc' in value
              ? (Number(updated[key]) || 0) + value.$inc
              : value
        }

        this.collection(collection).set(String(doc.id), updated)

        return { ...updated }
      },
    }
  }

  collection(slug) {
    if (!this.collections.has(slug)) {
      this.collections.set(slug, new Map())
    }

    return this.collections.get(slug)
  }

  seed(slug, doc) {
    const id = doc.id ?? `seed-${this.nextId++}`
    const stored = { ...doc, id }
    this.collection(slug).set(String(id), stored)

    return stored
  }

  docs(slug) {
    return [...this.collection(slug).values()]
  }

  async create({ collection, data }) {
    this.calls.push({ collection, op: 'create' })
    const id = `${collection}-${this.nextId++}`
    const doc = { ...data, id }
    this.collection(collection).set(String(id), doc)

    return { ...doc }
  }

  async findByID({ collection, id }) {
    const doc = this.collection(collection).get(String(id))

    if (!doc) {
      throw new Error(`Not found: ${collection}/${String(id)}`)
    }

    return { ...doc }
  }

  async find({ collection, limit = 10, where }) {
    const found = this.docs(collection).filter((doc) => matches(doc, where))

    return { docs: found.slice(0, limit).map((doc) => ({ ...doc })), totalDocs: found.length }
  }

  async update({ collection, data, id, where }) {
    this.calls.push({ collection, op: 'update' })

    if (id !== undefined) {
      const doc = this.collection(collection).get(String(id))

      if (!doc) {
        throw new Error(`Not found: ${collection}/${String(id)}`)
      }

      const updated = { ...doc, ...data }
      this.collection(collection).set(String(id), updated)

      return { ...updated }
    }

    const targets = this.docs(collection).filter((doc) => matches(doc, where))

    for (const doc of targets) {
      this.collection(collection).set(String(doc.id), { ...doc, ...data })
    }

    return {
      docs: targets.map((doc) => ({ ...this.collection(collection).get(String(doc.id)) })),
      errors: [],
    }
  }

  async delete({ collection, id }) {
    this.calls.push({ collection, op: 'delete' })
    const doc = this.collection(collection).get(String(id))
    this.collection(collection).delete(String(id))

    return doc ? { ...doc } : null
  }
}

export const makeReq = (payload, extra = {}) => ({
  headers: new Headers(extra.headers || {}),
  payload,
  user: extra.user,
  ...(extra.body === undefined ? {} : { text: async () => extra.body }),
  // `data` mirrors a request that the layer above has already unpacked,
  // `json` - one that still needs to be read manually. The BLIK endpoints must
  // handle both shapes, so the stub can supply each of them separately.
  ...(extra.data === undefined ? {} : { data: extra.data }),
  ...(extra.json === undefined ? {} : { json: async () => extra.json }),
})
