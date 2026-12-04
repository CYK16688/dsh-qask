import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { relative } from 'node:path'
import { test } from 'node:test'
import { core, hostImportAllowed, hostModuleFiles, hostPlugins, moduleReferences, root, sourceFiles, typescriptForBoundaryTests } from './support/module-boundaries.mjs'

test('shared core receives host operations explicitly', async () => {
  for (const file of await sourceFiles(core)) {
    assert.doesNotMatch(await readFile(file, 'utf8'), /\b(?:ctx|scope)\.get(?:\?\.)?\s*\(/, relative(root, file))
  }
})

test('each plugin owns its source and build independently of other host adapters', async () => {
  const ts = await typescriptForBoundaryTests()
  const hosts = await hostPlugins()
  assert.ok(hosts.length, 'No host plugin found')
  const problems = []
  for (const host of hosts) {
    const siblings = hosts.filter(candidate => candidate !== host)
    for (const file of await hostModuleFiles(host.directory)) {
      const source = await readFile(file, 'utf8')
      for (const { specifier, line } of moduleReferences(ts, file, source)) {
        if (!hostImportAllowed(file, specifier, host, siblings)) {
          problems.push(relative(root, file) + ':' + line + ' cannot import ' + specifier)
        }
      }
    }
  }
  assert.deepEqual(problems, [], 'cross-host dependencies:\n' + problems.join('\n'))
})

test('the DSH and Pi manifests declare their installed entry points', async () => {
  for (const { manifest } of await hostPlugins()) {
    if (manifest.dsh) assert.equal(manifest.main, 'lib/index.js')
    if (manifest.pi) assert.deepEqual(manifest.pi.extensions, ['./extension.mjs'])
  }
})
