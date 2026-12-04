import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const plugin = fileURLToPath(new URL('../', import.meta.url))
const repository = join(plugin, '..')
const source = join(plugin, 'release-source')
const notices = ['LICENSE', 'NOTICE', 'COMMERCIAL-LICENSE.md']
const inputs = {
  'pi-plugin': ['package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'extension.mjs', 'README.md', 'theme.css', 'scripts', 'src', 'test'],
  'workbench-core': ['package.json', 'src', 'test'],
  'workbench-ui': ['package.json', 'src', 'test'],
}

await rm(source, { recursive: true, force: true })
await mkdir(source)
for (const name of notices) {
  await copyFile(join(repository, name), join(plugin, name))
  await copyFile(join(repository, name), join(source, name))
}
for (const [directory, files] of Object.entries(inputs)) {
  await mkdir(join(source, directory))
  for (const file of files) {
    await cp(join(repository, directory, file), join(source, directory, file), { recursive: true })
  }
}

// These three libraries are compiled into the browser bundle. Node dependencies
// installed alongside the extension retain the notices in their own packages.
const require = createRequire(import.meta.url)
const domManifest = require.resolve('react-dom/package.json')
const domRequire = createRequire(domManifest)
const components = [require.resolve('react/package.json'), domManifest, domRequire.resolve('scheduler/package.json')]
const bundledNotices = await Promise.all(components.map(async (manifestPath) => {
  const { name, version } = JSON.parse(await readFile(manifestPath, 'utf8'))
  const terms = await readFile(join(dirname(manifestPath), 'LICENSE'), 'utf8')
  return name + ' ' + version + '\n\n' + terms.trimEnd() + '\n'
}))
await writeFile(join(plugin, 'THIRD-PARTY-NOTICES.txt'), bundledNotices.join('\n'))
