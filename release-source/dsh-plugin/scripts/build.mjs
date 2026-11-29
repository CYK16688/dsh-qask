import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Publish complete host and client bundles together. A clean generation also
// ensures that packing and desktop installation cannot copy obsolete chunks.
const root = fileURLToPath(new URL('../', import.meta.url))
const staging = mkdtempSync(join(root, '.build-'))
const output = join(staging, 'lib')
const previous = join(staging, 'previous')
const lib = join(root, 'lib')
try {
  mkdirSync(output)
  for (const script of ['build-host.mjs', 'build-client.mjs']) {
    execFileSync(process.execPath, [join(root, 'scripts', script), output], { stdio: 'inherit' })
  }
  try {
    renameSync(lib, previous)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  try {
    renameSync(output, lib)
  } catch (error) {
    if (!existsSync(lib) && existsSync(previous)) renameSync(previous, lib)
    throw error
  }
} finally {
  if (existsSync(lib) || !existsSync(previous)) rmSync(staging, { recursive: true, force: true })
}
