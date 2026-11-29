import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// Portability guard: the shared workbench core/ui must stay platform-agnostic so the same
// feature can be hosted by DSH, pi, or any future platform. Concretely, they must not import
// any platform SDK (@deepseek-ai/*), nor any file from a platform adapter package
// (dsh-plugin / pi-plugin), nor reference platform-only module names.
const root = fileURLToPath(new URL('../..', import.meta.url))
const shared = [join(root, 'workbench-core/src'), join(root, 'workbench-ui/src')]

async function sources(dir, ext = /\.(ts|tsx)$/) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await sources(path, ext)))
    else if (ext.test(entry.name)) out.push(path)
  }
  return out
}

const forbidden = [
  { pattern: /@deepseek-ai\//, why: 'imports a DSH SDK package' },
  { pattern: /from ['"][^'"]*(dsh-plugin|pi-plugin)\//, why: 'imports from a platform adapter package' },
  { pattern: /from ['"][^'"]*\b(pi-native|pi-runtime|pi-sandbox|pi-team|comparison-native|native-conversation)\b/, why: 'imports a platform-only module' },
]

test('shared workbench core/ui stay platform-agnostic (portability guard)', async () => {
  const problems = []
  for (const dir of shared) {
    for (const file of await sources(dir)) {
      const text = await readFile(file, 'utf8')
      for (const rule of forbidden) {
        if (rule.pattern.test(text)) problems.push(file.replace(root + '/', '') + ' ' + rule.why)
      }
    }
  }
  assert.deepEqual(problems, [], 'platform leakage into shared packages:\n' + problems.join('\n'))
})
test('shared workbench-ui styles use neutral --qask- tokens, not platform --dsh- tokens', async () => {
  const leaks = []
  for (const file of await sources(join(root, 'workbench-ui/src'), /\.css$/)) {
    const text = await readFile(file, 'utf8')
    if (/--dsh-/.test(text)) leaks.push(file.replace(root + '/', ''))
  }
  assert.deepEqual(leaks, [], 'platform --dsh- CSS tokens leaked into shared styles:\n' + leaks.join('\n'))
})

test('shared packages never name a specific platform in user-facing text', async () => {
  // Platform names in string literals leak to the other host ("请在 DSH 完成…" under pi).
  // Comments may mention a platform; only string literals are checked.
  const leaks = []
  const literal = /(['"`])DSH |(['"`])DSH未|(['"`])DSH 未|请在 DSH|到 DSH/
  for (const dir of shared) {
    for (const file of await sources(dir)) {
      const text = await readFile(file, 'utf8')
      text.split('\n').forEach((line, index) => {
        const code = line.replace(/\/\/.*$/, '')
        if (literal.test(code)) leaks.push(file.replace(root + '/', '') + ':' + (index + 1) + ' ' + line.trim())
      })
    }
  }
  assert.deepEqual(leaks, [], 'platform name hard-coded in shared source:\n' + leaks.join('\n'))
})
