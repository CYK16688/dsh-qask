import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const name = process.argv[2]
assert.ok(name === 'dsh-plugin' || name === 'pi-plugin', 'Choose dsh-plugin or pi-plugin')
const source = fileURLToPath(new URL('../' + name + '/', import.meta.url))
const destination = process.argv[3] && resolve(process.argv[3])
const sharedTests = []
for (const directory of ['../workbench-core/test/', '../workbench-ui/test/']) {
  const url = new URL(directory, import.meta.url)
  for (const file of (await readdir(url)).sort()) {
    if (file.endsWith('.mjs')) sharedTests.push(fileURLToPath(new URL(file, url)))
  }
}
execFileSync(process.execPath, ['--test', ...sharedTests], { stdio: 'inherit' })

const temporary = await mkdtemp(join(tmpdir(), 'qask-package-'))
try {
  const npm = process.env.npm_execpath
  function runNpm(args, stdio = 'inherit') {
    return execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, {
      cwd: source, encoding: 'utf8', stdio,
    })
  }
  if (name === 'dsh-plugin') {
    execFileSync(process.execPath, ['scripts/sync-metadata.mjs', '--check'], {cwd: source, stdio: 'inherit'})
    // The DSH prepack already runs the full suite and stages its corresponding source.
    runNpm(['run', 'prepack'])
  } else {
    runNpm(['run', 'verify'])
    execFileSync(process.execPath, ['scripts/stage-source.mjs'], {cwd: source, stdio: 'inherit'})
  }
  const stdout = runNpm(['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], ['ignore', 'pipe', 'inherit'])
  const [{ filename }] = JSON.parse(stdout)
  execFileSync('tar', ['-xzf', join(temporary, filename), '-C', temporary])
  const extracted = join(temporary, 'package')
  const manifest = JSON.parse(await readFile(join(extracted, 'package.json'), 'utf8'))
  assert.equal(manifest.name, name === 'dsh-plugin' ? 'dsh-qask' : 'pi-qask-workbench')
  assert.equal(manifest.license, 'AGPL-3.0-or-later')
  for (const notice of ['LICENSE', 'NOTICE', 'COMMERCIAL-LICENSE.md']) {
    const upstream = await readFile(join(source, '..', notice))
    assert.deepEqual(await readFile(join(extracted, notice)), upstream)
    assert.deepEqual(await readFile(join(extracted, 'release-source', notice)), upstream)
  }
  for (const folder of [name + '/src', name + '/test', 'workbench-core/src', 'workbench-core/test', 'workbench-ui/src', 'workbench-ui/test']) {
    const original = (await readdir(join(source, '..', folder), {recursive: true})).sort()
    const bundled = (await readdir(join(extracted, 'release-source', folder), {recursive: true})).sort()
    assert.deepEqual(bundled, original, 'Incomplete corresponding source: ' + folder)
  }
  const nativeDir = join(extracted, name === 'dsh-plugin' ? 'lib/native' : 'dist/native')
  const helpers = name === 'dsh-plugin' ? ['qask-darwin'] : [
    'qask-darwin', 'qask-web-darwin', 'qask-project-darwin', 'qask-sandbox-linux-x64', 'qask-sandbox-linux-arm64',
  ]
  for (const file of helpers) {
    const owner = file === 'qask-darwin' ? 'workbench-core' : 'pi-plugin'
    const path = join(nativeDir, file)
    const corresponding = await readFile(join(extracted, 'release-source', owner, 'src/native', file))
    assert.ok((await readFile(path)).equals(corresponding), file + ' differs between runtime and corresponding source')
    if (process.platform !== 'win32') assert.ok((await stat(path)).mode & 0o100, file + ' must be executable')
  }
  if (name === 'pi-plugin') {
    await stat(join(nativeDir, 'web-adapters.js'))
    await stat(join(nativeDir, 'GO-LICENSE'))
  }
  if (name === 'dsh-plugin') {
    execFileSync(process.execPath, [join(extracted, 'release-source/dsh-plugin/scripts/sync-metadata.mjs'), '--check-distribution', extracted], {stdio: 'inherit'})
    for (const name of ['dsh-plugin/package-lock.json', 'dsh-plugin/scripts/build.mjs', 'dsh-plugin/src/index.ts',
      'workbench-core/src/comparison.ts', 'workbench-ui/src/comparison-client.ts']) {
      assert.ok((await stat(join(extracted, 'release-source', name))).isFile())
    }
    const media = join(source, 'media')
    const bundledMedia = join(extracted, 'release-source', 'dsh-plugin', 'media')
    const images = (await readdir(media, {recursive: true})).sort()
    assert.deepEqual((await readdir(bundledMedia, {recursive: true})).sort(), images)
    for (const name of images) {
      if (!(await stat(join(media, name))).isFile()) continue
      const image = await readFile(join(media, name))
      assert.deepEqual(await readFile(join(bundledMedia, name)), image)
      assert.deepEqual(await readFile(join(extracted, 'media', name)), image)
    }
    const entry = join(extracted, manifest.exports['.'])
    const client = join(extracted, manifest.exports['./client'])
    await stat(join(extracted, manifest.dsh.bundle.patch))
    execFileSync(process.execPath, ['--check', client])
    const plugin = await import(pathToFileURL(entry))
    assert.equal(typeof plugin.apply, 'function', entry)
  } else {
    const config = 'pi-plugin/tsconfig.json'
    assert.deepEqual(await readFile(join(extracted, 'release-source', config)), await readFile(join(source, '..', config)))
    // npm supplies these dependencies on install. The extension itself comes from the tarball.
    await symlink(join(source, 'node_modules'), join(extracted, 'node_modules'), 'junction')
    const extension = await import(pathToFileURL(join(extracted, manifest.pi.extensions[0])))
    assert.equal(typeof extension.default, 'function')
    for (const file of ['index.html', 'app.js', 'app.css', 'icon.svg']) await stat(join(extracted, 'dist', 'web', file))
  }
  if (destination) {
    await mkdir(destination, {recursive: true})
    await copyFile(join(temporary, filename), join(destination, filename))
  }
  console.log('Packed runtime entry points verified for ' + manifest.name)
} finally {
  await rm(temporary, { recursive: true, force: true })
}
