import { build } from 'esbuild'
import { cp, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const entries = (await readdir(new URL('../src/', import.meta.url)))
  .filter(name => name.endsWith('.ts')).map(name => 'src/' + name)
// Shared chunks preserve singleton storage scopes across compatibility entry points.
// The installed plugin is self-contained; it never resolves source siblings at runtime.
await build({ absWorkingDir: root, entryPoints: entries, outdir: process.argv[2] ?? 'lib',
  bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node18',
  packages: 'external', chunkNames: 'shared/[name]-[hash]' })

const native = join(process.argv[2] ?? join(root, 'lib'), 'native')
await mkdir(native, { recursive: true })
await cp(new URL('../../workbench-core/src/native/qask-darwin', import.meta.url), join(native, 'qask-darwin'))
