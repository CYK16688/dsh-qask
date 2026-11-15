import { readFile, writeFile, rename, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
const { BRAND_ICON_SVG } = await import(new URL('lib/brand.js', root))
await writeFile(new URL('icon.svg', root), BRAND_ICON_SVG)
const sharedStylesheet = (await Promise.all(['workbench.css', 'broadcast.css', 'pane-worktree.css', 'broadcast-results.css', 'comparison.css', 'workbench-groups.css', 'web-chat.css'].map((file) =>
  readFile(new URL(`../workbench-ui/src/${file}`, root), 'utf8')))).join('\n')

const stylesheet = sharedStylesheet + '\n' + await readFile(new URL('src/theme.css', root), 'utf8')

// DSH evaluates client assets as scripts, then imports the registered factory.
// The factory's require supplies the same React instance used by the host.
const bundle = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/client.tsx'],
  outfile: manifest.exports['./client'],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  define: { __MULTIPANE_CSS__: JSON.stringify(stylesheet) },
  banner: {
    js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\nconst module = { exports: {} };\nconst exports = module.exports;`,
  },
  footer: { js: 'return module.exports;\n} });' },
})

// A running desktop may request this asset during a rebuild. Publish only complete bundles.
const output = new URL(manifest.exports['./client'], root)
const temporary = new URL(`lib/.dsh-client-${process.pid}.js`, root)
try {
  await writeFile(temporary, bundle.outputFiles[0].contents)
  await rename(temporary, output)
} finally {
  await rm(temporary, { force: true })
}
