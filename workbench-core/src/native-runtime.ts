import { fileURLToPath } from 'node:url'

// DSH splits shared code into lib/shared. Pi and source runs resolve beside the module.
export function qaskNativeDarwinPath(): string {
  const base = new URL('.', import.meta.url)
  return fileURLToPath(new URL(base.pathname.endsWith('/shared/')
    ? '../native/qask-darwin' : './native/qask-darwin', base))
}
