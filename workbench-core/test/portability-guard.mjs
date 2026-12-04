import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { core, moduleReferences, root, sharedImportAllowed, sourceFiles, typescriptForBoundaryTests, ui } from './support/module-boundaries.mjs'

test('shared workbench core/ui stay platform-agnostic (portability guard)', async () => {
  const ts = await typescriptForBoundaryTests()
  const problems = []
  for (const scope of [core, ui]) {
    for (const file of await sourceFiles(scope)) {
      const source = await readFile(file, 'utf8')
      for (const { specifier, line } of moduleReferences(ts, file, source)) {
        if (!sharedImportAllowed(file, specifier, scope)) {
          problems.push(relative(root, file) + ':' + line + ' cannot import ' + (specifier ?? 'a computed module'))
        }
      }
    }
  }
  assert.deepEqual(problems, [], 'invalid dependency direction:\n' + problems.join('\n'))
})

test('module boundaries catch static, dynamic, re-exported, CommonJS and type-only host dependencies', async () => {
  const ts = await typescriptForBoundaryTests()
  const file = join(core, 'example.ts')
  const source = [
    "import '@deepseek-ai/dsh-session'",
    "import type { Agent } from '@earendil-works/pi-agent-core'",
    "export * from '../../another-plugin/src/index.js'",
    "const ui = import('../../workbench-ui/src/layout-ui.js')",
    "const plugin = require('../../pi-plugin/src/host.js')",
    "type HostPort = import('../../dsh-plugin/src/index.js').HostPort",
    "const computed = import(moduleName)",
    "import { join } from 'node:path'",
    "import './comparison.js'",
    "// import '@deepseek-ai/ignored'",
  ].join('\n')
  const violations = moduleReferences(ts, file, source)
    .filter(({ specifier }) => !sharedImportAllowed(file, specifier, core))
  assert.deepEqual(violations.map(({ line }) => line), [1, 2, 3, 4, 5, 6, 7])
  assert.equal(sharedImportAllowed(join(ui, 'example.ts'), '../../workbench-core/src/host.js', ui), true)
  assert.equal(sharedImportAllowed(join(ui, 'example.ts'), 'node:fs', ui), false)
})

test('shared workbench-ui styles use neutral --qask- appearance tokens', async () => {
  const leaks = []
  for (const file of await sourceFiles(ui, /\.css$/)) {
    const text = await readFile(file, 'utf8')
    if (/--(?:dsh|dsw|pi)-/.test(text)) leaks.push(relative(root, file))
  }
  assert.deepEqual(leaks, [], 'host CSS tokens leaked into shared styles:\n' + leaks.join('\n'))
})

test('shared packages do not hard-code legacy DSH labels in user-facing text', async () => {
  const leaks = []
  const literal = /(['"\x60])DSH |(['"\x60])DSH未|(['"\x60])DSH 未|请在 DSH|到 DSH/
  for (const dir of [core, ui]) {
    for (const file of await sourceFiles(dir)) {
      const text = await readFile(file, 'utf8')
      text.split('\n').forEach((line, index) => {
        const code = line.replace(/\/\/.*$/, '')
        if (literal.test(code)) leaks.push(relative(root, file) + ':' + (index + 1) + ' ' + line.trim())
      })
    }
  }
  assert.deepEqual(leaks, [], 'platform name hard-coded in shared source:\n' + leaks.join('\n'))
})
