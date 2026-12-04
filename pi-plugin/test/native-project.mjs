import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { parseColor } from '@earendil-works/pi-tui'
import { startWorkbench } from '../dist/server.mjs'

const exec = promisify(execFile)
const here = path => fileURLToPath(new URL(path, import.meta.url))
const available = process.platform === 'darwin' && Number.parseInt(release(), 10) >= 23

test('the native Pi project window loads the selected React workbench with attachments and settings, and stays on its origin', {
  skip: !available, timeout: 45000,
}, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'qask-native-project-'))
  const cwd = join(temp, 'test project')
  const agentDir = join(temp, 'agent')
  const selectedFolder = join(temp, 'selected folder')
  await Promise.all([mkdir(cwd), mkdir(agentDir), mkdir(selectedFolder)])
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({providers:{'project-fixture':{
    baseUrl:'http://127.0.0.1:1/v1', api:'openai-completions', apiKey:'local-fixture',
    models:[{id:'fixture', name:'Fixture', contextWindow:4096, maxTokens:512}],
  }}}))
  let theme = {appearance:'dark', colors:{accent:parseColor('#ba91d6'), userMessageBg:parseColor('#262943')}}
  const host = await startWorkbench({dataDir:join(temp, 'state'), agentDir:join(temp, 'agent'), getTheme:() => theme})
  const attempts = []
  const other = createServer((req, res) => { attempts.push(req.url); res.end('other origin') })
  other.listen(0, '127.0.0.1')
  await once(other, 'listening')
  t.after(async () => {
    other.closeAllConnections()
    await Promise.all([host.close(), new Promise(resolve => other.close(resolve))])
    await rm(temp, {recursive:true, force:true})
  })
  const original = await host.request('comparison.standalone.open', {cwd, layout:'dual', nativeWorkbench:true, clientRequestId:'first'})
  let ready
  for (let attempt = 0; attempt < 100; attempt++) {
    ready = await host.request('comparison.get', {runId: original.id})
    if (ready.phase === 'ready' && ready.routes.every(route => route.cwd)) break
    await delay(40)
  }
  assert.equal(ready.phase, 'ready')
  for (const route of ready.routes) await host.request('comparison.layout.model.select', {
    sessionId:route.sessionId, selection:{provider:'project-fixture', model:'fixture'},
  })
  await host.request('comparison.standalone.open', {cwd, layout:'triple', nativeWorkbench:true, clientRequestId:'second'})
  const entry = new URL(host.url)
  entry.searchParams.set('cwd', cwd)
  entry.searchParams.set('run', original.id)
  const program = join(temp, 'test-window')
  await exec('/usr/bin/xcrun', ['clang', '-fobjc-arc', '-framework', 'Cocoa', '-framework', 'WebKit',
    '-mmacosx-version-min=14.0', here('./fixtures/native-project.m'), '-o', program])
  const driver = spawn(program, [], {stdio:['pipe', 'pipe', 'pipe'], timeout:30_000, killSignal:'SIGKILL'})
  const exited = once(driver, 'close')
  const driverLines = createInterface({input:driver.stdout})
  driverLines.on('line', line => {
    if (line === 'CHANGE_THEME') theme = {appearance:'light', colors:{accent:parseColor('#2b5596')}}
  })
  let diagnostic = ''
  driver.stderr.on('data', chunk => { diagnostic += chunk })
  driver.stdin.end(JSON.stringify({entry:entry.href, selectedFolder, other:'http://127.0.0.1:' + other.address().port + '/denied'}))
  t.after(() => driver.kill('SIGKILL'))
  assert.deepEqual(await exited, [0, null], diagnostic)
  assert.deepEqual(attempts, [])
  const projects = await host.request('comparison.projects')
  assert.ok(projects.some(project => project.path.endsWith('/selected folder')))
  await host.openProject({cwd, runId:original.id})
  await host.openProject({cwd, runId:original.id})
  const helper = here('../dist/native/qask-project-darwin')
  for (const invalid of [other.address().port + '/outside', other.address().port + entry.pathname + '?url=external']) {
    const child = spawn(helper, [], {stdio:['pipe', 'ignore', 'ignore']})
    const stopped = once(child, 'close')
    child.stdin.end('http://127.0.0.1:' + invalid + '\n')
    assert.deepEqual(await stopped, [64, null])
  }

  // This pipe is inherited by the shipped WebKit helper. It closes after the parent is killed
  // only if WebKit also exits without a shutdown message from the terminal extension.
  const launcher = spawn(process.execPath, ['-e', [
    "const {spawn}=require('node:child_process')",
    "const child=spawn(process.argv[1],[],{stdio:['pipe',1,2]})",
    "process.stdin.pipe(child.stdin)",
    "process.on('SIGUSR1',()=>child.kill('SIGUSR1'))",
    "child.once('exit',()=>process.exit())",
  ].join(';'), helper], {stdio:['pipe', 'pipe', 'pipe']})
  const closed = once(launcher, 'close', {signal:AbortSignal.timeout(15_000)})
  const lines = createInterface({input:launcher.stdout})
  try {
    const ready = once(lines, 'line', {signal:AbortSignal.timeout(8000)})
    launcher.stdin.end(entry.href + '\n')
    assert.deepEqual(await ready, ['READY'])
    launcher.kill('SIGUSR1')
    launcher.kill('SIGKILL')
    assert.deepEqual(await closed, [null, 'SIGKILL'])
  } finally {
    lines.close()
    launcher.kill('SIGKILL')
  }
})
