import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  hostModuleFiles, hostPlugins, importsFrom, moduleReferences, sourceFiles, typescriptForBoundaryTests, ui,
} from '../../workbench-core/test/support/module-boundaries.mjs'

function withoutComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function references(css) {
  return [...css.matchAll(/var\(\s*(--[\w-]+)/g)].map(match => match[1])
}

function declarations(css) {
  return [...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1])
}

const inline = new Set(['--qask-columns', '--qask-rows', '--comparison-columns', '--diff-matrix-columns'])

test('shared UI supplies its own layout variables and injects host appearance via --qask-*', async () => {
  for (const file of await sourceFiles(ui)) {
    assert.doesNotMatch(await readFile(file, 'utf8'), /\bdshDesktop\b/, file)
  }
  const styles = await sharedStyles()
  const local = new Set(declarations(styles))
  for (const token of new Set(references(styles))) {
    assert.ok(token.startsWith('--qask-') || local.has(token) || inline.has(token),
      'shared UI reads an undeclared host token ' + token)
  }
})

test('each plugin using the shared UI supplies the appearance contract', async () => {
  const hosts = await hostPlugins()
  assert.ok(hosts.length, 'No host plugin found')
  const styles = await sharedStyles()
  const ts = await typescriptForBoundaryTests()
  for (const { name, directory } of hosts) {
    const themes = [join(directory, 'theme.css'), join(directory, 'src', 'theme.css')].filter(existsSync)
    if (!themes.length && !await importsSharedUi(ts, directory)) continue
    assert.equal(themes.length, 1, name + ' must provide a single theme.css in its root or src when it uses the shared UI')
    const theme = withoutComments(await readFile(themes[0], 'utf8'))
    const available = new Set([...declarations(styles), ...declarations(theme), ...inline])
    const required = new Set([...references(styles), ...references(theme)].filter(token => token.startsWith('--qask-')))
    const missing = [...required].filter(token => !available.has(token)).sort()
    assert.deepEqual(missing, [], name + ' has unresolved appearance tokens: ' + missing.join(', '))
  }
})

async function importsSharedUi(ts, directory) {
  for (const file of await hostModuleFiles(directory)) {
    const source = await readFile(file, 'utf8')
    if (moduleReferences(ts, file, source).some(({ specifier }) => importsFrom(file, specifier, ui))) return true
  }
  return false
}

async function sharedStyles() {
  const shared = await sourceFiles(ui, /\.css$/)
  assert.ok(shared.length, 'No shared UI styles found')
  return withoutComments((await Promise.all(shared.map(file => readFile(file, 'utf8')))).join('\n'))
}
