import { cp, mkdir, rm, copyFile, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const repository = join(root, '..')
const notices = ['LICENSE', 'NOTICE', 'COMMERCIAL-LICENSE.md']
const source = join(root, 'release-source')
const inputs = {
  'dsh-plugin': ['package.json', 'package-lock.json', 'tsconfig.json', 'cordis.patch.yml', 'icon.svg', 'README.md', 'docs/user-guide.md', 'docs/release.md', 'locale', 'media', 'src', 'scripts', 'test'],
  'workbench-core': ['package.json', 'src', 'test'],
  'workbench-ui': ['package.json', 'src', 'test'],
}

await rm(source, { recursive: true, force: true })
await mkdir(source, { recursive: true })
for (const name of notices) {
  await copyFile(join(repository, name), join(root, name))
  await copyFile(join(repository, name), join(source, name))
}
for (const [directory, files] of Object.entries(inputs)) {
  await mkdir(join(source, directory))
  for (const file of files) await cp(join(repository, directory, file), join(source, directory, file), { recursive: true })
}
if (process.argv.includes('--prepare')) {
  console.log('Notices and corresponding source staged for npm')
  process.exit(0)
}

const out = join(root, 'dist-pkg')
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
const { scripts, ...manifest } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
await writeFile(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
for (const name of ['cordis.patch.yml', 'icon.svg', 'README.md', 'docs/user-guide.md', 'docs/release.md', ...notices, 'lib', 'locale', 'media', 'release-source']) {
  await cp(join(root, name), join(out, name), { recursive: true })
}
console.log('dist-pkg ready (standalone package root)')
