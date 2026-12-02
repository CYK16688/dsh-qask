import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const pluginRoot = fileURLToPath(new URL('..', import.meta.url))

for (const source of ['override', 'vendor']) {
  test(`Pi builds outside the repository with ${source} shared sources`, async (t) => {
    const temporary = await mkdtemp(join(tmpdir(), 'qask-detached-build-'))
    t.after(() => rm(temporary, {recursive: true, force: true}))
    const plugin = join(temporary, 'detached pi')
    const shared = source === 'override' ? join(temporary, 'external sources') : join(plugin, 'vendor')
    const artifacts = join(temporary, 'artifacts')
    await mkdir(plugin)
    await Promise.all([
      ...['build.mjs', 'package.json', 'extension.mjs', 'README.md', 'theme.css', 'src'].map(name =>
        cp(join(pluginRoot, name), join(plugin, name), {recursive: true})),
      ...['workbench-core', 'workbench-ui'].map(name =>
        cp(join(pluginRoot, '..', name), join(shared, name), {recursive: true})),
      symlink(join(pluginRoot, 'node_modules'), join(plugin, 'node_modules'), 'junction'),
    ])
    const env = {...process.env, QASK_ADAPTERS_DIST: artifacts}
    if (source === 'override') env.QASK_WORKBENCH_SRC = relative(plugin, shared)
    else delete env.QASK_WORKBENCH_SRC

    await exec(process.execPath, ['build.mjs'], {cwd: plugin, env})

    for (const name of ['server.mjs', 'web/app.js', 'web/app.css', 'web/icon.svg']) {
      const content = await readFile(join(plugin, 'dist', name), 'utf8')
      assert.ok(content.length > 0, name)
      assert.equal(await readFile(join(artifacts, 'pi', 'dist', name), 'utf8'), content)
    }
  })
}
