import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { test } from 'node:test'

// npm shows the first README* it finds in the package root and packs every one of them, whatever
// "files" says. A translation next to README.md can therefore end up as the package page.
test('the package root holds exactly one README', () => {
  const root = new URL('..', import.meta.url)
  assert.deepEqual(readdirSync(root).filter((name) => /^readme/i.test(name)), ['README.md'])
})
