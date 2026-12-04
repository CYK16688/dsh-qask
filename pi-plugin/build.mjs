import { build } from 'esbuild'
import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
// Portability: resolve the platform-agnostic shared sources by env override first, so a ported
// or vendored copy of this plugin can point at its own shared sources without editing this file.
async function resolveShared(name) {
  const candidates = [process.env.QASK_WORKBENCH_SRC && resolve(process.env.QASK_WORKBENCH_SRC, name),
    join(root, '..', name), join(root, 'vendor', name)].filter(Boolean)
  for (const dir of candidates) { if (await access(dir).then(() => true, () => false)) return dir }
  throw new Error('Cannot locate shared package "' + name + '". Set QASK_WORKBENCH_SRC or vendor it next to the plugin.')
}
const workbenchCoreSrc = await resolveShared('workbench-core/src')
const sharedUI = await resolveShared('workbench-ui/src')
const sharedSources = { 'workbench-core': workbenchCoreSrc, 'workbench-ui': sharedUI }
const sharedImport = /^\.\.\/\.\.\/(workbench-core|workbench-ui)\/src\/(.+)$/
const sharedSourceResolver = {
  name: 'qask-shared-sources',
  setup(builder) {
    builder.onResolve({filter: sharedImport}, ({path, kind, resolveDir}) => {
      const [, packageName, modulePath] = sharedImport.exec(path)
      return builder.resolve(join(sharedSources[packageName], modulePath), {kind, resolveDir})
    })
  },
}
const styles = ['workbench', 'broadcast', 'pane-worktree', 'comparison', 'workbench-groups', 'web-chat']
const sharedStyles = await Promise.all(styles.map((name) => readFile(join(sharedUI, name + '.css'), 'utf8')))
const theme = await readFile(join(root, 'theme.css'), 'utf8')
const localStyles = await readFile(join(root, 'src/app.css'), 'utf8')
const directory = process.env.QASK_ADAPTERS_DIST ? join(process.env.QASK_ADAPTERS_DIST, 'pi') : join(root, '../workbench-adapters/dist/pi')
const output = join(root, 'dist')
const web = join(output, 'web')
const native = join(output, 'native')
await mkdir(native, { recursive: true })
await mkdir(web, { recursive: true })
await mkdir(directory, {recursive: true})
const { scripts, ...manifest } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
await writeFile(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
for (const name of ['extension.mjs', 'README.md']) await copyFile(join(root, name), join(directory, name))
await Promise.all([
  build({
    absWorkingDir: root, entryPoints: ['src/server.ts'], outfile: join(output, 'server.mjs'),
    platform: 'node', format: 'esm', bundle: true, packages: 'external', target: 'node22', plugins: [sharedSourceResolver],
  }),
  build({
    absWorkingDir: root, entryPoints: ['src/app.tsx'], outfile: join(web, 'app.js'),
    platform: 'browser', format: 'iife', bundle: true, target: 'es2022', minify: true, plugins: [sharedSourceResolver],
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
  writeFile(join(web, 'app.css'), [...sharedStyles, theme, localStyles].join('\n')),
  copyFile(join(root, 'src/index.html'), join(web, 'index.html')),
  writeFile(join(web, 'icon.svg'), (await import(pathToFileURL(join(workbenchCoreSrc, 'brand.ts')).href)).BRAND_ICON_SVG),
  build({ entryPoints: [join(sharedUI, 'web-chat-adapters.ts')], outfile: join(native, 'web-adapters.js'),
    bundle: true, format: 'iife', globalName: 'QaskWeb', platform: 'browser', target: 'safari17' }),
  cp(join(workbenchCoreSrc, 'native/qask-darwin'), join(native, 'qask-darwin')),
  ...['qask-sandbox-linux-arm64', 'qask-sandbox-linux-x64', 'GO-LICENSE', 'qask-web-darwin', 'qask-project-darwin']
    .map(name => cp(join(root, 'src/native', name), join(native, name))),
])

// Preserve the old artifact location for existing installation scripts.
for (const name of ['desktop.cjs', 'web-guest.cjs', 'web-guest-preload.cjs']) {
  await Promise.all([output, join(directory, 'dist')].map(dir => rm(join(dir, name), { force: true })))
}
await cp(output, join(directory, 'dist'), {recursive: true})
