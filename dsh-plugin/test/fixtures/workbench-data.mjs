import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dshWorkbenchData } from '../../lib/workbench-data.js'

const directories = new WeakMap()

export function fixtureRoot(context) {
  const directory = directories.get(context)
  assert.ok(directory, 'the test must run with its own workbench data')
  return directory
}

export function testWithWorkbenchData(name, options, run) {
  if (typeof options === 'function') {
    run = options
    options = {}
  }
  return test(name, options, async context => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-workbench-test-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    const root = await realpath(directory)
    directories.set(context, root)
    return dshWorkbenchData(join(root, 'dsh-home')).run(() => run(context))
  })
}
