import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const pluginName = 'dsh-qask'
const legacyPluginName = 'dsh-multipane'
const publishedPaths = ['package.json', 'cordis.patch.yml', 'icon.svg', 'lib', 'locale']
const bundledCli = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const execFileAsync = promisify(execFile)

function publishedChild(parent, name) {
  if (parent === 'locale') return name.endsWith('.json')
  // build-client.mjs can leave this temporary file visible during a concurrent build.
  return !['.git', 'node_modules'].includes(name) && !/^\.dsh-client-\d+\.js$/.test(name)
}

async function readTree(root, paths, includeChild = () => true) {
  if (!(await lstat(root)).isDirectory()) throw new Error(`Expected a directory: ${root}`)
  const entries = new Map()
  async function readEntry(relativePath) {
    const path = join(root, relativePath)
    const stat = await lstat(path)
    if (stat.isDirectory()) {
      entries.set(relativePath, null)
      for (const name of await readdir(path)) {
        if (includeChild(relativePath, name)) await readEntry(`${relativePath}/${name}`)
      }
      return
    }
    if (!stat.isFile()) throw new Error(`Expected a regular file: ${path}`)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!(await file.stat()).isFile()) throw new Error(`Expected a regular file: ${path}`)
      entries.set(relativePath, await file.readFile())
    } finally {
      await file.close()
    }
  }
  for (const path of paths ?? await readdir(root)) await readEntry(path)
  return entries
}

function contentDigest(entries) {
  const hash = createHash('sha256')
  for (const path of [...entries.keys()].sort()) {
    const contents = entries.get(path)
    hash.update(`${path}\0${contents === null ? 'directory' : contents.length}\0`)
    if (contents !== null) hash.update(contents)
  }
  return hash.digest('hex')
}

async function verifyExistingSnapshot(snapshot, digest) {
  try {
    await lstat(snapshot)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  try {
    if (contentDigest(await readTree(snapshot)) === digest) return true
  } catch (error) {
    throw new Error(`Cannot verify existing snapshot: ${snapshot}`, { cause: error })
  }
  throw new Error(`Existing snapshot has unexpected contents: ${snapshot}`)
}

function defaultHome() {
  return join(homedir(), '.dsh')
}

export async function prepareSnapshot({ packageRoot = sourceRoot, dshHome = process.env.DSH_HOME || defaultHome() } = {}) {
  const entries = await readTree(packageRoot, publishedPaths, publishedChild)
  for (const path of ['package.json', 'cordis.patch.yml', 'icon.svg', 'lib/index.js', 'lib/dsh-client.js']) {
    if (!Buffer.isBuffer(entries.get(path))) throw new Error(`Missing plugin file: ${join(packageRoot, path)}`)
  }
  if (entries.get('locale') !== null) throw new Error(`Expected a directory: ${join(packageRoot, 'locale')}`)
  if (JSON.parse(entries.get('package.json')).name !== pluginName) {
    throw new Error(`Expected the ${pluginName} package in ${packageRoot}`)
  }

  const digest = contentDigest(entries)
  const snapshots = resolve(dshHome, 'local-plugins', pluginName)
  const snapshot = join(snapshots, digest)
  await mkdir(snapshots, { recursive: true })
  if (await verifyExistingSnapshot(snapshot, digest)) return snapshot

  const staging = await mkdtemp(join(snapshots, '.prepare-'))
  try {
    for (const [path, contents] of entries) {
      const destination = join(staging, path)
      if (contents === null) await mkdir(destination)
      else await writeFile(destination, contents, { flag: 'wx' })
    }
    if (await verifyExistingSnapshot(snapshot, digest)) return snapshot
    try {
      await rename(staging, snapshot)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !await verifyExistingSnapshot(snapshot, digest)) throw error
    }
    return snapshot
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function isDefaultHome(dshHome) {
  const expected = resolve(defaultHome())
  if (dshHome === expected) return true
  try {
    return await realpath(dshHome) === await realpath(expected)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

export function dailyDesktopRunning(processes) {
  return processes.split('\n').some((line) => {
    const command = line.trim()
    const isDesktop = /^(?:\/.*\/Contents\/MacOS\/)?DeepSeek Harness(?=\s|$)/.test(command)
    return isDesktop && !/\s--(?:user-data-dir|type|expose-internals|max-old-space-size)(?:=|\s|$)/.test(command)
  })
}

async function findDshCli() {
  if (process.env.DSH_CLI) return process.env.DSH_CLI
  if (process.platform === 'darwin') {
    try {
      await access(bundledCli, constants.X_OK)
      return bundledCli
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error
    }
  }
  return 'dsh'
}

async function desktopProfile(dshHome) {
  const manifest = join(dshHome, 'profiles', 'desktop', 'package.json')
  return JSON.parse(await readFile(manifest, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  }))
}

function hasPlugin(profile, name) {
  return ['dependencies', 'devDependencies', 'optionalDependencies'].some(section =>
    Object.hasOwn(profile[section] ?? {}, name)) ||
    profile.dsh?.profile?.bundles?.includes(name) === true
}

function runPluginCommand(cli, dshHome, action, target) {
  const result = spawnSync(cli, ['plugin', '--profile', 'desktop', action, target], {
    env: { ...process.env, DSH_HOME: dshHome },
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.signal) throw new Error(`DSH CLI ${action} stopped with signal ${result.signal}`)
  if (result.status !== 0) throw new Error(`DSH CLI ${action} exited with status ${result.status}`)
}

async function installSnapshot(cli, dshHome, snapshot) {
  const profile = await desktopProfile(dshHome)
  const hasLegacy = hasPlugin(profile, legacyPluginName)
  const hasCurrent = hasPlugin(profile, pluginName)

  try {
    runPluginCommand(cli, dshHome, 'add', snapshot)
    if (!hasLegacy) return
    if (!hasPlugin(await desktopProfile(dshHome), pluginName)) {
      throw new Error(`Desktop profile did not register ${pluginName}`)
    }
    runPluginCommand(cli, dshHome, 'remove', legacyPluginName)
    if (hasPlugin(await desktopProfile(dshHome), legacyPluginName)) {
      throw new Error(`Desktop profile still registers ${legacyPluginName}`)
    }
  } catch (error) {
    // Desktop is stopped during an upgrade. If advancing to the new package
    // failed, remove only a registration introduced by this invocation.
    if (hasLegacy && !hasCurrent) {
      try {
        const after = await desktopProfile(dshHome)
        if (hasPlugin(after, legacyPluginName) && hasPlugin(after, pluginName)) {
          runPluginCommand(cli, dshHome, 'remove', pluginName)
          if (hasPlugin(await desktopProfile(dshHome), pluginName)) {
            throw new Error(`Desktop profile still registers ${pluginName}`)
          }
        }
      } catch (rollbackError) {
        throw new Error(`${error.message}. Could not roll back ${pluginName}: ${rollbackError.message}. Keep Desktop closed and rerun the installer.`, {
          cause: rollbackError,
        })
      }
    }
    throw error
  }
}

async function main(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--prepare-only')) {
    throw new Error('Usage: node scripts/install-desktop.mjs [--prepare-only]')
  }
  const dshHome = resolve(process.env.DSH_HOME || defaultHome())
  const snapshot = await prepareSnapshot({ dshHome })
  console.log(snapshot)
  if (args[0] === '--prepare-only') return

  if (await isDefaultHome(dshHome)) {
    const { stdout } = await execFileAsync('ps', ['-axww', '-o', 'command='], { maxBuffer: 8 * 1024 * 1024 })
    if (dailyDesktopRunning(stdout)) {
      throw new Error('DeepSeek Harness Desktop is running. Fully quit the app before installing this snapshot.')
    }
  }
  const cli = await findDshCli()
  await installSnapshot(cli, dshHome, snapshot)
}

const entrypoint = process.argv[1] && await realpath(process.argv[1]).catch(() => process.argv[1])
if (entrypoint === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
