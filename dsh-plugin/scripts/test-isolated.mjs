import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

// Bundled copy of tools/test-isolated.mjs so the plugin package can run its own tests
// standalone. Even a regression in host scope selection must never reach a user's profile.
const directory = await mkdtemp(join(tmpdir(), 'qask-test-profiles-'))
try {
  const child = spawn(process.execPath, ['--test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: {...process.env, DSH_HOME: join(directory, 'dsh'), QASK_WORKBENCH_DATA_DIR: join(directory, 'pi')},
  })
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
  process.exitCode = code
} finally { await rm(directory, {recursive: true, force: true}) }
