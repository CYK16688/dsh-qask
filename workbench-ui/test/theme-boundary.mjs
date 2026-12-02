import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const files = await readdir(new URL('../src/', import.meta.url))
const shared = (await Promise.all(files.map(name => read('../src/' + name)))).join('\n')
const styles = (await Promise.all(files.filter(name => name.endsWith('.css')).map(name => read('../src/' + name)))).join('\n')
const dsh = await read('../../dsh-plugin/src/theme.css')
const pi = await read('../../pi-plugin/theme.css')

test('shared UI does not depend on a DSH implementation or theme', () => {
  assert.doesNotMatch(shared, /(?:from|import\s*\()\s*['"][^'"]*dsh-plugin/)
  assert.doesNotMatch(shared, /--dsw-|--dsh-|dshDesktop/)
  assert.doesNotMatch(pi, /--dsw-|--dsh-|dsh-plugin/)
  assert.match(dsh, /--dsw-/)
})

test('both themes supply all shared appearance tokens', () => {
  const required = new Set([...styles.matchAll(/var\((--qask-[\w-]+)/g)].map(match => match[1]))
  // Grid columns and rows are passed by the component, the rest must resolve
  // from shared layout declarations or the selected host theme.
  required.delete('--qask-columns')
  required.delete('--qask-rows')
  for (const [host, theme] of [['DSH', dsh], ['Pi', pi]]) {
    const declared = new Set([...`${styles}\n${theme}`.matchAll(/(--qask-[\w-]+)\s*:/g)].map(match => match[1]))
    for (const token of required) assert.ok(declared.has(token), `${host} does not resolve ${token}`)
  }
})
