import { lstat, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { comparisonStorageGit, comparisonStorageRoot, parseComparisonSnapshot, type ComparisonSnapshot } from './comparison-snapshot.js'

const storageId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const snapshotFields = new Set(['snapshot', 'workspaceSnapshot', 'workspaceBaseline'])

export function snapshotReferences(value: unknown): Set<string> {
  const references = new Set<string>()
  const add = (id: unknown) => {
    if (typeof id === 'string' && storageId.test(id)) references.add(id)
  }
  function visit(current: unknown): void {
    if (!current || typeof current !== 'object') return
    if (Array.isArray(current)) {
      current.forEach(visit)
      return
    }
    for (const [key, entry] of Object.entries(current)) {
      if (key === 'files' || key === 'checkoutFiles') continue // Snapshot inventories are Git objects, not snapshot IDs.
      if (key === 'snapshotId' || key === 'committedSnapshotRef') add(entry)
      if (snapshotFields.has(key)) add(entry?.id)
      visit(entry)
    }
  }
  visit(value)
  return references
}

async function absent(path: string): Promise<boolean> {
  return lstat(path).then(() => false, error => {
    if (error.code === 'ENOENT') return true
    throw error
  })
}

async function regularFile(path: string): Promise<void> {
  if (!(await lstat(path)).isFile()) throw new Error('Unexpected snapshot file type')
}

async function directory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) throw new Error('Unexpected snapshot directory')
}

function pinnedObjects(snapshot: ComparisonSnapshot): string[] {
  return snapshot.checkoutTree ? [snapshot.commit, snapshot.checkoutTree] : [snapshot.commit]
}

function rootObjects(snapshot: ComparisonSnapshot): string[] {
  return [...pinnedObjects(snapshot), snapshot.baseCommit, snapshot.tree]
}

async function reachable(vault: string, roots: ReadonlySet<string>, allowMissing = false): Promise<Set<string>> {
  if (!roots.size) return new Set()
  const raw = await comparisonStorageGit(vault, ['rev-list', '--objects', '--no-object-names', '--stdin',
    ...(allowMissing ? ['--missing=allow-any', '--ignore-missing'] : [])], {input: [...roots].join('\n') + '\n'})
  return new Set(raw.split('\n').filter(value => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value)))
}

async function collectVault(vault: string, format: ComparisonSnapshot['objectFormat'],
  discarded: ComparisonSnapshot[], kept: ComparisonSnapshot[], verify: () => Promise<void>): Promise<void> {
  if (!discarded.length || await absent(vault)) return
  await directory(vault)
  const objects = join(vault, 'objects')
  const packDirectory = join(objects, 'pack')
  await directory(objects)
  await directory(packDirectory)
  if (!await absent(join(objects, 'info', 'alternates'))) throw new Error('Snapshot vault has alternate objects')
  const refs = await comparisonStorageGit(vault, ['for-each-ref', '--format=%(refname) %(objectname)'])
  const keptObjects = new Set(kept.flatMap(rootObjects))
  const candidates = new Set(discarded.flatMap(pinnedObjects))
  const pinNamespace = /^refs\/dsh-comparison\/(commits|checkout-trees)\/([a-f0-9]{40}|[a-f0-9]{64})$/
  const deletes: string[] = []
  for (const line of refs.split('\n').filter(Boolean)) {
    const [ref, oid] = line.split(' ')
    if (pinNamespace.exec(ref)?.[2] === oid && candidates.has(oid) && !keptObjects.has(oid)) {
      deletes.push(`delete ${ref} ${oid}`)
    } else keptObjects.add(oid)
  }
  const reflog = await comparisonStorageGit(vault, ['reflog', 'show', '--all', '--format=%H'])
  for (const oid of reflog.split('\n').filter(Boolean)) keptObjects.add(oid)
  const [retained, exclusive] = await Promise.all([reachable(vault, keptObjects), reachable(vault, candidates, true)])
  for (const oid of retained) exclusive.delete(oid)

  const packFiles: string[] = []
  // A mixed pack may still contain retained or independently created objects. Only release an entire proven pack.
  const packName = format === 'sha1' ? /^pack-[a-f0-9]{40}\.idx$/ : /^pack-[a-f0-9]{64}\.idx$/
  for (const name of await readdir(packDirectory)) {
    if (!exclusive.size || !packName.test(name)) continue
    const prefix = join(packDirectory, name.slice(0, -4))
    if (!await absent(prefix + '.keep') || !await absent(prefix + '.promisor')) continue
    await regularFile(prefix + '.idx')
    await regularFile(prefix + '.pack')
    const description = await comparisonStorageGit(vault, ['verify-pack', '-v', prefix + '.idx'])
    const ids = description.split('\n').map(line => line.split(' ')[0])
      .filter(value => /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(value))
    if (ids.length && ids.every(id => exclusive.has(id))) {
      if (!await absent(prefix + '.rev')) packFiles.push(prefix + '.rev')
      packFiles.push(prefix + '.idx', prefix + '.pack')
    }
  }
  const loose: string[] = []
  const objectDirectories = new Set(await readdir(objects))
  for (const oid of exclusive) {
    if (!objectDirectories.has(oid.slice(0, 2))) continue
    const parent = join(objects, oid.slice(0, 2))
    const path = join(parent, oid.slice(2))
    if (await absent(path)) continue
    await directory(parent)
    await regularFile(path)
    loose.push(path)
  }
  await verify()
  if (refs !== await comparisonStorageGit(vault, ['for-each-ref', '--format=%(refname) %(objectname)'])) {
    throw new Error('Snapshot vault refs changed during maintenance')
  }
  if (deletes.length) {
    await comparisonStorageGit(vault, ['update-ref', '--stdin'], {input: ['start', ...deletes, 'prepare', 'commit', ''].join('\n')})
  }
  for (const path of [...packFiles, ...loose]) {
    await regularFile(path)
    await unlink(path)
  }
}

/** Consider only IDs released by a committed database edit. Never discover garbage by walking the vault. */
export async function collectReleasedSnapshots(candidates: readonly string[], live: ReadonlySet<string>,
  verify: () => Promise<void>): Promise<Set<string>> {
  const completed = new Set(candidates.filter(id => live.has(id)))
  const requested = candidates.filter(id => !completed.has(id) && storageId.test(id)).slice(0, 128)
  if (!requested.length) return completed
  const location = comparisonStorageRoot()
  if (await absent(location)) return new Set([...completed, ...requested])
  if (!(await lstat(location)).isDirectory()) throw new Error('Unexpected snapshot storage directory')
  const root = await realpath(location)
  const manifests = join(root, 'snapshots')
  if (await absent(manifests)) return new Set([...completed, ...requested])
  await directory(manifests)
  const names = (await readdir(manifests)).sort()
  const protectedIds = new Set<string>()
  const kept: ComparisonSnapshot[] = []
  const discarded: ComparisonSnapshot[] = []
  const available = new Set(names)
  for (const id of requested) {
    if (!available.has(id + '.json')) completed.add(id)
    // Older private copies may still use the snapshot through a route marker.
    if (!await absent(join(root, 'routes', id))) protectedIds.add(id)
  }
  const pending = new Set(requested.filter(id => !completed.has(id) && !protectedIds.has(id)))
  if (!pending.size) return completed
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(manifests, name)
    await regularFile(path)
    const snapshot = parseComparisonSnapshot(name.slice(0, -5), await readFile(path, 'utf8'))
    const destination = pending.has(snapshot.id) ? discarded : kept
    destination.push(snapshot)
  }
  const verifyManifests = async () => {
    await verify()
    if (JSON.stringify(names) !== JSON.stringify((await readdir(manifests)).sort())) {
      throw new Error('Snapshot manifests changed during maintenance')
    }
    for (const id of pending) if (!await absent(join(root, 'routes', id))) throw new Error('Snapshot route was retained')
  }
  for (const format of ['sha1', 'sha256'] as const) {
    await collectVault(join(root, format + '.git'), format,
      discarded.filter(snapshot => snapshot.objectFormat === format),
      kept.filter(snapshot => snapshot.objectFormat === format), verifyManifests)
  }
  await verifyManifests()
  for (const snapshot of discarded) {
    await unlink(join(manifests, snapshot.id + '.json'))
    completed.add(snapshot.id)
  }
  return completed
}
