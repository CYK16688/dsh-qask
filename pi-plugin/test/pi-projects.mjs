import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { startWorkbench } from '../dist/server.mjs'

test('project picker registers canonical paths for the Pi sidebar without creating sessions', async t => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'qask-pi-projects-')))
  const agentDir = join(tmp, 'agent')
  const dataDir = join(tmp, 'data')
  const project = join(tmp, 'project')
  const second = join(tmp, 'second')
  const alias = join(tmp, 'alias')
  const inferred = join(tmp, 'inferred')
  const file = join(tmp, 'not-a-directory')
  let host
  t.after(async () => {
    await host?.close()
    await rm(tmp, { recursive: true, force: true })
  })
  await Promise.all([agentDir, project, second, inferred].map(path => mkdir(path)))
  await Promise.all([symlink(project, alias, 'junction'), writeFile(file, '')])
  async function open() {
    host = await startWorkbench({ agentDir, dataDir })
    const html = await (await fetch(host.url)).text()
    const token = html.match(/name="qask-token" content="([^"]+)"/)?.[1]
    assert.ok(token)
    return async function post(method, body = {}, withToken = true) {
      const response = await fetch(new URL(method, host.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(withToken ? { 'x-qask-token': token } : {}) },
        body: JSON.stringify(body),
      })
      return response.json()
    }
  }
  let post = await open()
  const registration = 'multipane/api/comparison.project.register'
  const projects = 'multipane/api/comparison.projects'
  assert.deepEqual((await post(projects)).value, [])
  assert.equal((await post(registration, { path: project }, false)).error?.code, 'forbidden')
  for (const path of [file, join(tmp, 'missing'), 'relative', 42]) {
    assert.equal((await post(registration, { path })).error?.code, 'bad-request')
  }
  const results = await Promise.all([project, second, alias].map(path => post(registration, { path })))
  assert.deepEqual(results.map(result => result.value), [{ path: project }, { path: second }, { path: project }])
  assert.deepEqual((await post('api/sessions')).value, [])
  assert.equal((await post('api/session/create', { cwd: inferred })).ok, true)
  assert.equal((await post('api/session/create', { cwd: project })).ok, true)
  async function projectPaths() {
    const reply = await post(projects)
    assert.equal(reply.ok, true, JSON.stringify(reply))
    return reply.value.map(({ path }) => path).sort()
  }
  assert.deepEqual(await projectPaths(), [inferred, project, second].sort())
  await host.close()
  host = undefined
  post = await open()
  assert.deepEqual(await projectPaths(), [inferred, project, second].sort())
})
