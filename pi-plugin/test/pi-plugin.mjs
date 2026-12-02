import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const file = (path) => fileURLToPath(new URL(path, import.meta.url))

test('Pi loads the packaged extension and registers /qask in the real RPC runtime', { timeout: 20000 }, async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'qask-pi-plugin-'))
  const child = spawn(process.execPath, [
    file('../node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    '--mode', 'rpc', '--offline', '--no-session', '--no-mcp', '--no-extensions',
    '--extension', file('../extension.mjs'),
  ], { cwd, env: { ...process.env, PI_CODING_AGENT_DIR: cwd }, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(child, 'exit')
  t.after(async () => {
    child.stdin.end()
    child.kill()
    await exited
    await rm(cwd, { recursive: true, force: true })
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const stream = createInterface({ input: child.stdout })
  const reply = new Promise((resolve, reject) => {
    stream.on('line', (line) => {
      try {
        const parsed = JSON.parse(line)
        if (parsed.id === 'commands') resolve(parsed)
      } catch (error) { reject(error) }
    })
    void exited.then(([code]) => reject(new Error('Pi exited with ' + code + ': ' + stderr)))
  })
  child.stdin.write(JSON.stringify({ id: 'commands', type: 'get_commands' }) + '\n')
  const result = await reply
  assert.equal(result.success, true)
  assert.ok(result.data.commands.some((command) => command.name === 'qask'), JSON.stringify(result))
})
