import { existsSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { ComparisonService } from '../../lib/comparison.js'

const [key, started, entered, release] = process.argv.slice(2)
const service = new ComparisonService({}, { native: {}, async validateModel() {} })
const update = service.store.update(db => {
  writeFileSync(entered, '')
  if (release) {
    const signal = new Int32Array(new SharedArrayBuffer(4))
    const deadline = Date.now() + 15_000
    while (!existsSync(release)) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting to release the store writer')
      Atomics.wait(signal, 0, 0, 10)
    }
  }
  db.continuations[key] = { sessionId: key, runId: 'run-' + key, routeId: 'route-' + key }
})
await writeFile(started, '')
await update
