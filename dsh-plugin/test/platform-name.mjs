import assert from 'node:assert/strict'
import { test } from 'node:test'
import { platformName, setPlatformName } from '../lib/platform.js'

test('platform name defaults to a neutral word and follows the adapter', () => {
  setPlatformName(undefined)
  assert.equal(platformName(), '宿主', 'no adapter configured -> neutral, never another platform name')

  setPlatformName('DSH')
  assert.equal(platformName(), 'DSH', 'DSH adapter keeps showing DSH to its users')

  setPlatformName('Pi')
  assert.equal(platformName(), 'Pi')

  // Blank/whitespace falls back rather than rendering an empty name.
  setPlatformName('   ')
  assert.equal(platformName(), '宿主')
  setPlatformName('')
  assert.equal(platformName(), '宿主')
})
