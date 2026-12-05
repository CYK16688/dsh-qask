import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'

const exec = promisify(execFile)
const here = path => fileURLToPath(new URL(path,import.meta.url))

test('macOS WebKit restores broadcasts and retries interrupted sites only after explicit selection', {
  skip: process.platform !== 'darwin' || Number(release().split('.')[0]) < 23, timeout:60000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(),'qask-web-native-'))
  const state = join(root,'state')
  await mkdir(state)
  const fixture = createServer((request,response) => {
    const html = '<!doctype html><meta charset=utf-8><title>Local fixture</title>' +
      (request.url === '/missing' ? '' : '<textarea aria-label="message"></textarea>') +
      (request.url === '/changes' ? '<script>document.querySelector("textarea").addEventListener("input", () => history.replaceState(null,"","/changed"))</script>' : '')
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); response.end(html)
  })
  fixture.listen(0,'127.0.0.1')
  await once(fixture,'listening')
  t.after(async () => { fixture.closeAllConnections(); await new Promise(ok => fixture.close(ok)) })
  const adapter = here('../dist/native/web-adapters.js'), program = join(root,'qask-web-darwin')
  await exec('xcrun',['clang','-fobjc-arc','-mmacosx-version-min=14.0','-framework','Cocoa','-framework','WebKit',here('fixtures/native-web.m'),'-o',program])
  t.after(async () => { try { await exec(program,['--remove',state],{timeout:15000}) } finally { await rm(root,{recursive:true,force:true}) } })
  const {stdout} = await exec(program,[state,adapter,'http://127.0.0.1:'+fixture.address().port],{timeout:30000})
  assert.match(stdout,/READY/)
  await exec(program,['--reopen',state,'http://127.0.0.1:'+fixture.address().port+'/ready'],{timeout:15000})
  await exec(program,[state,adapter,'--restore-broadcast'],{timeout:15000})
  await exec(program,[state,adapter,'--restore-completed'],{timeout:15000})
  await exec(program,[state,adapter,'--restore-draft'],{timeout:15000})
  const legacy = join(root, 'empty-legacy')
  await mkdir(legacy)
  await writeFile(join(legacy, 'web-chat.json'), JSON.stringify({sites:[], layout:'quad'}))
  // An intentionally empty list must not restore the preset sites, including on the following process start.
  for (let attempt = 0; attempt < 2; attempt++) {
    await exec(program,[legacy,adapter,'--empty-legacy'],{timeout:15000})
  }

  // The actual shipped helper inherits the pipe, so it has to exit before 'close' is delivered.
  const executable = here('../dist/native/qask-web-darwin')
  const launcher = spawn(process.execPath, ['-e', [
    "const {spawn}=require('node:child_process');",
    "const child=spawn(process.argv[1],[process.argv[2]],{stdio:['ignore',1,2]});",
    "child.on('exit',()=>process.exit());",
    "process.on('SIGUSR1',()=>child.kill('SIGUSR1'));",
  ].join(''), executable, state], {stdio:['ignore','pipe','pipe']})
  const closed = once(launcher,'close')
  const lines = createInterface({input:launcher.stdout})
  try {
    const [ready] = await once(lines,'line',{signal:AbortSignal.timeout(10000)})
    assert.equal(ready,'READY')
    launcher.kill('SIGUSR1')
    launcher.kill('SIGKILL')
    const [code,signal] = await closed
    assert.equal(code,null)
    assert.equal(signal,'SIGKILL')
  } finally {
    lines.close()
    launcher.kill('SIGKILL')
  }
})
