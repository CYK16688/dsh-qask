import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
const root = new URL('../../', import.meta.url)
async function sources(directory) {
  const base = new URL(directory + '/', root)
  return Promise.all((await readdir(base)).filter(name => /\.(?:ts|tsx)$/.test(name))
    .map(async name => [name, await readFile(new URL(name, base), 'utf8')]))
}
test('shared core never imports a host or UI and receives host operations explicitly', async () => {
  for (const [name, source] of await sources('workbench-core/src')) {
    assert.doesNotMatch(source, /(?:from|import\s*\()\s*['"][^'"]*(?:dsh-plugin|pi-plugin|workbench-adapters|workbench-ui)/, name)
    assert.doesNotMatch(source, /(?:ctx|scope)\.get\??\./, name)
  }
})
test('Pi owns its adapter and build without DSH implementation or theme imports', async () => {
  for (const [name, source] of await sources('pi-plugin/src')) {
    assert.doesNotMatch(source, /(?:from|import\s*\()\s*['"][^'"]*dsh-plugin/, name)
  }
  const build = await readFile(new URL('pi-plugin/build.mjs', root), 'utf8')
  assert.doesNotMatch(build, /dsh-plugin|dshStyles/)
  const manifest = JSON.parse(await readFile(new URL('pi-plugin/package.json', root)))
  assert.deepEqual(manifest.pi.extensions, ['./extension.mjs'])
  const dsh = JSON.parse(await readFile(new URL('dsh-plugin/package.json', root)))
  assert.equal(dsh.main, 'lib/index.js')
})
