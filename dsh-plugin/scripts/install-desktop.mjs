import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const pluginName = 'dsh-qask'
const legacyPluginName = 'dsh-multipane'
const publishedPaths = ['package.json', 'cordis.patch.yml', 'icon.svg', 'lib', 'locale']
const bundledCli = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'
const windowsDesktop = 'DeepSeek Harness.exe'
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
    const entries = await readTree(snapshot)
    if (contentDigest(entries) === digest) {
      if (process.platform === 'darwin' && entries.has('lib/native/qask-darwin')) {
        await access(join(snapshot, 'lib/native/qask-darwin'), constants.X_OK)
      }
      return true
    }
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
      else await writeFile(destination, contents, { flag: 'wx', mode: path === 'lib/native/qask-darwin' ? 0o755 : 0o644 })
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

export function dailyDesktopRunning(processes, platform = process.platform) {
  if (platform === 'win32') {
    return processes.split('\n').some(line => /^"DeepSeek Harness\.exe",/i.test(line.trim()))
  }
  return processes.split('\n').some((line) => {
    const command = line.trim()
    const isDesktop = /^(?:\/.*\/Contents\/MacOS\/)?DeepSeek Harness(?=\s|$)/.test(command)
    return isDesktop && !/\s--(?:user-data-dir|type|expose-internals|max-old-space-size)(?:=|\s|$)/.test(command)
  })
}

function windowsUtility(name) {
  return join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', name)
}

export function windowsDesktopInvocation(launcher) {
  const { basename, dirname, join, resolve } = win32
  const bin = dirname(launcher)
  const cli = dirname(bin)
  const runtime = dirname(cli)
  const resources = dirname(runtime)
  if ([launcher, bin, cli, runtime, resources].map(path => basename(path).toLowerCase()).join('/') !==
      'dsh.cmd/bin/cli/runtime/resources') return
  const archive = join(resources, 'app.asar')
  return {
    file: resolve(resources, '..', windowsDesktop),
    args: ['--expose-internals', join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    archive,
  }
}

async function findDshCli() {
  const configured = process.env.DSH_CLI
  if (process.platform === 'win32') {
    if (configured && !/\.(cmd|bat)$/i.test(configured)) return { file: configured, args: [] }
    const launchers = configured && isAbsolute(configured) ? [configured] :
      await execFileAsync(windowsUtility('where.exe'), [configured || 'dsh.cmd'], { windowsHide: true })
        .then(({ stdout }) => stdout.trim().split(/\r?\n/), error => {
          if (error.code === 1) return []
          throw error
        })
    for (const launcher of launchers) {
      const invocation = windowsDesktopInvocation(launcher)
      if (!invocation) continue
      try {
        await Promise.all([access(invocation.file), access(invocation.archive)])
        return invocation
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error
      }
    }
    throw new Error('DSH Desktop CLI not found. Install the dsh command from Desktop or set DSH_CLI to its bundled dsh.cmd.')
  }
  if (configured) return { file: configured, args: [] }
  if (process.platform === 'darwin') {
    try {
      await access(bundledCli, constants.X_OK)
      return { file: bundledCli, args: [] }
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error
    }
  }
  return { file: 'dsh', args: [] }
}

async function desktopProfile(directory) {
  const manifest = join(directory, 'package.json')
  return JSON.parse(await readFile(manifest, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  }))
}

function bundlesPlugin(profile, name) {
  const bundles = profile.dsh?.profile?.bundles
  return Array.isArray(bundles) && bundles.includes(name)
}

function hasPlugin(profile, name) {
  return ['dependencies', 'devDependencies', 'optionalDependencies'].some(section =>
    Object.hasOwn(profile[section] ?? {}, name)) || bundlesPlugin(profile, name)
}

function existingPath(path) {
  return realpath(path).catch(error => {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return undefined
    throw error
  })
}

async function snapshotConfigured(profile, directory, snapshot) {
  const dependency = profile.dependencies?.[pluginName]
  if (typeof dependency !== 'string' || !dependency.startsWith('link:') || dependency.length === 'link:'.length) return false
  const target = dependency.slice('link:'.length).replace(/^~(?=$|[\\/])/, () => homedir())
  return await existingPath(resolve(directory, target)) === snapshot
}

async function verifySnapshotRegistration(profile, directory, snapshot) {
  if (!bundlesPlugin(profile, pluginName) || !await snapshotConfigured(profile, directory, snapshot) ||
      await existingPath(join(directory, 'node_modules', pluginName)) !== snapshot) {
    throw new Error(`Desktop profile did not register ${pluginName} from the requested snapshot: ${snapshot}`)
  }
}

function runPluginCommand(cli, dshHome, action, target) {
  const result = spawnSync(cli.file, [...cli.args, 'plugin', '--profile', 'desktop', action, target], {
    env: { ...process.env, ...cli.env, DSH_HOME: dshHome },
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.signal) throw new Error(`DSH CLI ${action} stopped with signal ${result.signal}`)
  if (result.status !== 0) throw new Error(`DSH CLI ${action} exited with status ${result.status}`)
}

async function installSnapshot(cli, dshHome, snapshot) {
  const expected = await realpath(snapshot)
  const directory = join(dshHome, 'profiles', 'desktop')
  const profile = await desktopProfile(directory)
  const hasLegacy = hasPlugin(profile, legacyPluginName)
  const hasCurrent = hasPlugin(profile, pluginName)

  try {
    runPluginCommand(cli, dshHome, 'add', snapshot)
    await verifySnapshotRegistration(await desktopProfile(directory), directory, expected)
    if (!hasLegacy) return
    runPluginCommand(cli, dshHome, 'remove', legacyPluginName)
    const after = await desktopProfile(directory)
    if (hasPlugin(after, legacyPluginName)) {
      throw new Error(`Desktop profile still registers ${legacyPluginName}`)
    }
    await verifySnapshotRegistration(after, directory, expected)
  } catch (error) {
    // Desktop is stopped during an upgrade. If advancing to the new package
    // failed, remove only a registration introduced by this invocation.
    if (hasLegacy && !hasCurrent) {
      try {
        const after = await desktopProfile(directory)
        if (hasPlugin(after, legacyPluginName) && await snapshotConfigured(after, directory, expected)) {
          runPluginCommand(cli, dshHome, 'remove', pluginName)
          if (hasPlugin(await desktopProfile(directory), pluginName)) {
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
  if (args[0] !== '--prepare-only' && await isDefaultHome(dshHome)) {
    const [command, argv] = process.platform === 'win32'
      ? [windowsUtility('tasklist.exe'), ['/FI', `IMAGENAME eq ${windowsDesktop}`, '/FO', 'CSV', '/NH']]
      : ['ps', ['-axww', '-o', 'command=']]
    const { stdout } = await execFileAsync(command, argv, { maxBuffer: 8 * 1024 * 1024, windowsHide: true })
    if (dailyDesktopRunning(stdout)) {
      throw new Error('DeepSeek Harness Desktop is running. Fully quit the app before installing this snapshot.')
    }
  }
  const snapshot = await prepareSnapshot({ dshHome })
  console.log(snapshot)
  if (args[0] === '--prepare-only') return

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
