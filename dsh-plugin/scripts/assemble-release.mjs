import { cp, mkdir, rm, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
const out = join(root, 'dist-pkg')
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
for (const name of ['package.json', 'cordis.patch.yml', 'icon.svg', 'README.md']) await copyFile(join(root, name), join(out, name))
await cp(join(root, 'lib'), join(out, 'lib'), { recursive: true })
await cp(join(root, 'locale'), join(out, 'locale'), { recursive: true })
console.log('dist-pkg ready (standalone package root)')
