import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runPiWorkbench, startWorkbench } from '../dist/server.mjs'

function terminal(actions) {
  const notices = [], screens = [], selected = []
  let failure
  function next(type) {
    const item = actions.shift()
    if (!item || item[0] !== type) {
      failure = new Error('Expected ' + JSON.stringify(item) + ', got ' + type)
      throw failure
    }
    return item[1]
  }
  const ui = {
    async select(title, options) {
      const pattern = next('select')
      if (!pattern) return
      const answer = options.find(o => o.includes(pattern))
      assert.ok(answer, title + ': ' + pattern + ' missing from ' + options)
      selected.push(answer)
      return answer
    },
    async editor() { return next('editor') },
    async confirm() { return next('confirm') },
    setStatus() {},
    notify(message, kind) { notices.push({message,kind}); if (kind === 'error') throw new Error(message) },
    async custom(factory) {
      let dismissed = false, value
      const component = await factory({terminal:{rows:20}, requestRender() {}}, {fg:(_color, text) => text}, {}, result => { dismissed = true; value = result })
      const screen = []
      for (const width of [100, 42]) {
        screen.push(component.render(width).join('\n'))
        component.handleInput('\x1b[C')
        screen.push(component.render(width).join('\n'))
        component.handleInput('\x1b[D')
      }
      component.handleInput('\x1b[6~')
      screen.push(component.render(42).join('\n'))
      component.handleInput('\r')
      assert.equal(dismissed, true)
      component.dispose()
      screens.push(screen)
      return value
    },
  }
  return {ui, screens, notices, selected, verify() {if (failure) throw failure; assert.deepEqual(actions, [])}}
}

test('Pi terminal creates and reopens a real project workbench before the first message', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-test-')))
  const cwd = join(dir, 'project')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const instance = await startWorkbench({agentDir, dataDir:join(dir, 'state')})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const signal = AbortSignal.timeout(10000)
  const first = terminal([['select','当前项目'], ['select','2 个窗口'], ['select','仅讨论'],
    ['select','打开窗口'], ['select','窗口 1'], ['select','阅读对话'], ['select','返回 Pi']])
  await runPiWorkbench(first.ui, instance.request, {cwd, fresh:true, signal})
  first.verify()
  assert.match(first.screens.flat().join(''), /还没有消息/)
  const prefs = await instance.request('api/browser/preferences')
  const runId = prefs['dsh-multipane:last-workbench:' + cwd]
  const run = await instance.request('comparison.get', {runId})
  assert.equal(run.chatOnly, true)
  assert.equal(run.routes.length, 2)
  const second = terminal([['select','继续 '], ['select','返回 Pi']])
  await runPiWorkbench(second.ui, instance.request, {cwd, signal})
  second.verify()
  assert.equal((await instance.request('api/browser/preferences'))['dsh-multipane:last-workbench:' + cwd], runId)
})

test('Pi terminal archives, restores and dissolves a workbench and separately previews session deletion', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-lifecycle-')))
  const cwd = join(dir, 'project')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const instance = await startWorkbench({agentDir, dataDir:join(dir, 'state')})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const signal = AbortSignal.timeout(15000)
  const call = instance.request
  async function use(actions, runId) {
    const view = terminal(actions)
    await runPiWorkbench(view.ui, call, {cwd, runId, signal})
    view.verify()
    return view
  }
  const run = await call('comparison.standalone.open', {cwd, layout:'dual', nativeWorkbench:true, chatOnly:true, clientRequestId:'lifecycle'})
  await use([['select','管理当前工作台'], ['select','归档工作台'], ['confirm',true], ['select',undefined]], run.id)
  assert.ok((await call('comparison.get', {runId:run.id})).archivedAt)
  const manage = [['select','管理项目工作台、会话和工作树'], ['select','当前项目']]
  await use([...manage, ['select','项目工作台'], ['select','已归档'], ['select','已归档'],
    ['select','恢复工作台'], ['confirm',true], ['select',undefined]])
  assert.equal((await call('comparison.get', {runId:run.id})).archivedAt, undefined)

  const before = await call('api/sessions')
  await use([['select','管理当前工作台'], ['select','解散组合'], ['confirm',true], ['select',undefined]], run.id)
  await assert.rejects(call('comparison.get', {runId:run.id}), /找不到|不存在|unknown|not found/i)
  assert.deepEqual((await call('api/sessions')).map(row => row.id).sort(), before.map(row => row.id).sort())

  const first = [['select','项目会话'], ['select','未归档'], ['select','窗口 1']]
  await use([...manage, ...first, ['select','归档会话'], ['confirm',true], ['select',undefined]])
  const archived = (await call('api/sessions')).find(row => row.archived && row.cwd === cwd)
  assert.ok(archived)
  const archivedSession = [['select','项目会话'], ['select','已归档'], ['select','已归档']]
  await use([...manage, ...archivedSession, ['select','恢复会话'], ['confirm',true], ['select',undefined]])
  assert.equal((await call('api/sessions')).find(row => row.id === archived.id).archived, false)

  const cancelled = await use([...manage, ...first, ['select','永久删除会话'], ['confirm',false], ['select',undefined]])
  assert.match(cancelled.screens.flat().join('\n'), /已落盘的文件/)
  assert.equal((await call('api/sessions')).length, before.length)
  await use([...manage, ...first, ['select','永久删除会话'], ['confirm',true], ['select',undefined]])
  assert.equal((await call('api/sessions')).length, before.length - 1)
})

test('terminal confirms permanent deletion of an exact workbench preview and preserves its project', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-group-delete-')))
  const cwd = join(dir, 'project')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const instance = await startWorkbench({agentDir, dataDir:join(dir, 'state')})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const {request} = instance
  const run = await request('comparison.standalone.open', {cwd, layout:'dual', nativeWorkbench:true, chatOnly:true, clientRequestId:'lifecycle'})
  const view = terminal([['select','管理当前工作台'], ['select','永久删除组合会话'], ['confirm',true], ['select',undefined]])
  await runPiWorkbench(view.ui, request, {cwd, runId:run.id, signal:AbortSignal.timeout(10000)})
  view.verify()
  assert.match(view.screens.flat().join('\n'), /保留.*共享或来源会话/)
  assert.equal(await realpath(cwd), cwd)
  await assert.rejects(request('comparison.get', {runId:run.id}), /找不到|不存在|unknown|not found/i)
})

test('Pi terminal persists Agent permissions and the preferred layout for a new project workbench', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-settings-')))
  const cwd = join(dir, 'project')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const instance = await startWorkbench({agentDir, dataDir:join(dir, 'state')})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const {request} = instance
  const view = terminal([['select','工作台设置'], ['select','Agent 发起'], ['select','仅手动'],
    ['select','工作台设置'], ['select','默认布局'], ['select','四格'],
    ['select','新建独立工作台'], ['select','当前项目'], ['select','4 个窗口 · 默认'],
    ['select','仅讨论'], ['select','返回 Pi']])
  await runPiWorkbench(view.ui, request, {cwd, signal:AbortSignal.timeout(10000)})
  view.verify()
  const settings = await request('comparison.settings.get')
  assert.equal(settings.automatic, 'manual')
  assert.equal(settings.defaultLayout, 'quad')
  const preferences = await request('api/browser/preferences')
  assert.equal(preferences['dsh-multipane:last-layout:' + cwd], 'quad')
  const run = await request('comparison.get', {runId:preferences['dsh-multipane:last-workbench:' + cwd]})
  assert.equal(run.routes.length, 4)
})

test('Pi terminal removes a specific Git worktree after confirmation and preserves its branch by default', {
  skip: process.platform !== 'darwin' && process.platform !== 'linux',
}, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-worktree-cleanup-')))
  const cwd = join(dir, 'project')
  const checkout = join(dir, 'topic-checkout')
  const agentDir = join(dir, 'agent')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Qask Fixture', '-c', 'user.email=qask@example.invalid', ...args], {encoding:'utf8', stdio:['ignore','pipe','pipe']})
  git('init', '-b', 'main')
  git('commit', '--allow-empty', '-m', 'Start')
  const head = git('rev-parse', 'HEAD').trim()
  git('worktree', 'add', '-b', 'topic', checkout)
  const instance = await startWorkbench({agentDir, dataDir:join(dir, 'state')})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const {request} = instance
  const run = await request('comparison.standalone.open', {cwd, layout:'dual', nativeWorkbench:true, chatOnly:true, clientRequestId:'cleanup'})
  const view = terminal([['select','管理项目 Git 工作树'], ['select','topic-checkout'], ['select','仅删除目录'],
    ['confirm',false], ['select','管理项目 Git 工作树'], ['select','topic-checkout'], ['select','仅删除目录'],
    ['confirm',true], ['select','返回 Pi']])
  await runPiWorkbench(view.ui, request, {cwd, runId:run.id, signal:AbortSignal.timeout(15000)})
  view.verify()
  await assert.rejects(realpath(checkout), {code:'ENOENT'})
  assert.equal(git('rev-parse', 'refs/heads/topic').trim(), head)
})

test('native comparison, adoption and next broadcast retain the decision and each window identity', async () => {
  const routes = ['A','B','C'].map(id => ({id, sessionId:'pi-' + id, title:'窗口 ' + id, cwd:'/project/' + id,
    phase:'completed', branch:'feature/' + id, dispatches:[], result:{id:'r' + id, status:'completed',
      replies:['回复 ' + id + '\x1b[31m'], tests:[]}}))
  const run = {id:'workbench', routes, sourceCwd:'/project', entry:'standalone', mergeTarget:{cwd:'/project'}, phase:'ready'}
  const calls = []
  const request = async (method, data) => {
    calls.push({method,data})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.select':
        assert.equal(data.routeId,'B')
        assert.equal(data.expectedDecisionId,null)
        assert.equal(data.resultId,'rB')
        run.selection = {routeId:'B', decisionId:'decision', resultId:'rB'}
        return {run, sessionId:'pi-B'}
      case 'comparison.round.prepare':
        assert.equal(data.decisionId,'decision')
        run.adoptionRound = {decisionId:'decision', ready:true, routeIds:routes.map(r => r.id),
          bindings:Object.fromEntries(routes.map(r => [r.id, {sourceSessionId:r.sessionId, sessionId:r.sessionId+'-next'}]))}
        for (const r of routes) r.sessionId += '-next'
        return run
      case 'comparison.followup':
        assert.equal(data.roundDecisionId,'decision')
        assert.deepEqual(data.routeIds,['A','C'])
        assert.equal(data.text,'第二轮广播')
        assert.ok(data.clientRequestId)
        return run
      default: throw new Error('unexpected ' + method)
    }
  }
  const view = terminal([['select','比较回复'], ['select','采纳本轮回复'], ['select','窗口 B'], ['confirm',true],
    ['select','广播消息'], ['select','☑ 窗口 B'], ['select','完成选择'], ['editor','第二轮广播'], ['select','返回 Pi']])
  await runPiWorkbench(view.ui, request, {cwd:'/project', runId:run.id, signal:new AbortController().signal})
  view.verify()
  const [wide, side, narrow, next] = view.screens[0]
  assert.match(wide, /回复 A.*│ 回复 B/)
  assert.match(side, /回复 C/)
  assert.doesNotMatch(narrow, /回复 B/)
  assert.match(next, /回复 B/)
  assert.doesNotMatch(wide, /\x1b/)
  assert.ok(calls.findIndex(c => c.method === 'comparison.round.prepare') < calls.findIndex(c => c.method === 'comparison.followup'))
})

test('Pi terminal broadcasts original bytes with route-scoped receipts and retries only the failed window', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'qask-native-attachments-')))
  const cwd = join(dir, 'project'), agentDir = join(dir, 'agent'), dataDir = join(dir, 'state')
  await Promise.all([mkdir(cwd), mkdir(agentDir)])
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64')
  const text = Buffer.from('原始文件\n')
  await Promise.all([writeFile(join(cwd, 'preview.png'), image), writeFile(join(cwd, 'note file.txt'), text)])
  const instance = await startWorkbench({agentDir, dataDir})
  t.after(async () => { await instance.close(); await rm(dir, {recursive:true,force:true}) })
  const run = await instance.request('comparison.standalone.open', {
    cwd, layout:'dual', nativeWorkbench:true, chatOnly:true, clientRequestId:'native-broadcast-fixture',
  })
  for (const route of run.routes) {
    const {sessionId} = await instance.request('api/session/create', {cwd})
    route.sessionId = sessionId
  }
  const [first, second] = run.routes
  const attempts = [], delivered = [], retries = []
  const transport = {
    ...instance.broadcastFiles,
    upload: {
      ...instance.broadcastFiles.upload,
      async uploadImage(id, file, media, name, signal) {
        attempts.push({id, media, name, bytes:Buffer.from(await file.arrayBuffer())})
        if (id === second.sessionId && attempts.filter(item => item.id === id).length === 1) {
          throw new Error('fixture upload interruption')
        }
        return instance.broadcastFiles.upload.uploadImage(id, file, media, name, signal)
      },
    },
  }
  run.broadcasts = []
  let batch
  async function request(method, data) {
    if (method === 'comparison.get') return run
    if (method === 'api/browser/preferences') return {}
    if (method === 'comparison.followup.reserve') {
      assert.equal(data.mode, 'steer')
      assert.equal(data.text, '', 'attachment-only broadcast should be available')
      assert.deepEqual(data.routeIds, [first.id, second.id])
      assert.deepEqual(data.attachments.map(({name, type}) => [name, type]), [
        ['preview.png', 'image/png'], ['note file.txt', 'application/octet-stream'],
      ])
      assert.ok(data.attachments.every(item => /^[0-9a-f]{64}$/.test(item.sha256)))
      batch = {id:data.clientRequestId, attachments:data.attachments}
      run.broadcasts = [batch]
      for (const route of run.routes) route.dispatches.push({
        id:'dispatch-' + route.id, broadcastId:batch.id, hasAttachments:true, phase:'not-sent', question:'附件广播',
      })
      return run
    }
    if (method === 'comparison.followup.deliver') {
      const route = run.routes.find(item => item.id === data.delivery.routeId)
      assert.equal(data.delivery.sessionId, route.sessionId)
      assert.equal(data.delivery.dispatchId, route.dispatches[0].id)
      assert.equal(data.clientRequestId, batch.id)
      delivered.push(route.id)
      if (route === second) {
        assert.match(data.uploadErrors?.[route.id] ?? JSON.stringify(data.attachmentReceipts), /fixture upload interruption/)
        assert.equal(data.attachmentReceipts, undefined)
        route.dispatches[0].error = '附件上传失败'
      } else {
        assert.ok(data.attachmentReceipts, data.uploadErrors?.[route.id] || 'Missing attachment receipts')
        const receipts = data.attachmentReceipts[route.id]
        assert.equal(receipts.length, 2)
        assert.deepEqual(await readFile(join(dataDir, 'attachments', receipts[0], 'preview.png')), image)
        assert.deepEqual(await readFile(join(dataDir, 'attachments', receipts[1], 'note file.txt')), text)
        route.dispatches[0].phase = 'sent'
      }
      return {accepted:true}
    }
    if (method === 'comparison.followup.retry') {
      retries.push(data.routeId)
      assert.equal(data.routeId, second.id)
      assert.equal(data.broadcastId, batch.id)
      assert.equal(data.dispatchId, second.dispatches[0].id)
      assert.equal(data.attachmentReceipts.length, 2)
      assert.deepEqual(await readFile(join(dataDir, 'attachments', data.attachmentReceipts[0], 'preview.png')), image)
      assert.deepEqual(await readFile(join(dataDir, 'attachments', data.attachmentReceipts[1], 'note file.txt')), text)
      second.dispatches[0].phase = 'sent'
      return run
    }
    throw new Error(method)
  }
  const send = terminal([['select','广播附件或引导当前轮次'], ['select','完成选择'], ['select','引导当前轮次'],
    ['editor',''], ['editor','preview.png\nnote file.txt'], ['select','返回 Pi']])
  const entry = {cwd, runId:run.id, signal:AbortSignal.timeout(15000), broadcastFiles:transport}
  await runPiWorkbench(send.ui, request, entry)
  send.verify()
  assert.deepEqual(delivered.sort(), [first.id, second.id].sort())
  await Promise.all([rm(join(cwd, 'preview.png')), writeFile(join(cwd, 'note file.txt'), '修改后的版本')])
  const retry = terminal([['select','核对或补发广播'], ['select',second.title], ['select','返回 Pi']])
  // A separate TUI invocation recovers the original bytes from Pi's persisted cache.
  await runPiWorkbench(retry.ui, request, entry)
  retry.verify()
  assert.deepEqual(retries, [second.id])
  assert.equal(attempts.filter(attempt => attempt.id === first.sessionId).length, 1, 'the sent window must not receive another upload')
  assert.ok(attempts.every(attempt => attempt.bytes.equals(image)))

  for (const [paths, diagnosis] of [
    [Array.from({length:17}, (_, i) => 'file-' + i).join('\n'), /最多发送 16 个附件/],
    ['oversized.bin', /每个附件最多 20 MiB/],
  ]) {
    await writeFile(join(cwd, 'oversized.bin'), '')
    await truncate(join(cwd, 'oversized.bin'), 20 * 1024 * 1024 + 1)
    const rejected = terminal([['select','广播附件或引导当前轮次'], ['select','完成选择'], ['select','按顺序排队'],
      ['editor',''], ['editor',paths]])
    await assert.rejects(runPiWorkbench(rejected.ui, request, entry), diagnosis)
    rejected.verify()
  }
  assert.deepEqual(retries, [second.id])
  assert.equal(delivered.length, 2)
})

test('Pi terminal selects commit paths and requires confirmation against the exact merge preview', async () => {
  const run = {id:'workbench', sourceCwd:'/repo', mode:'trial', entry:'standalone', nativeWorkbench:true, phase:'ready',
    mergeTarget:{cwd:'/repo'}, routes:['A','B'].map(id => ({id, sessionId:id, title:id, cwd:'/repo-'+id, repoRoot:'/repo-'+id,
      phase:'idle', branch:id, dispatches:[], allocatedWorktree:{path:'/repo-'+id, branch:id, createdBranch:id, linked:{ready:true}}}))}
  const records = []
  const gitRequest = async (method, data) => {
    records.push({method,data})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.git.commit.preview': return {branch:'A',head:'1'.repeat(40),fingerprint:'before',
        files:[{path:'reviewed.txt', staged:false}, {path:'reserved.txt', staged:true}]}
      case 'comparison.git.commit.apply': return {branch:'A',head:'2'.repeat(40)}
      case 'comparison.git.integration.preview': return {target:{cwd:'/repo',branch:'main',head:'target'},steps:[],
        canApply:true, fingerprint:'merge-before'}
      case 'comparison.git.integration.apply': return {applied:true,target:{branch:'main',head:'merged'}}
      default: throw new Error(method)
    }
  }
  const actions = [['select','打开窗口'], ['select','. A ·'], ['select','提交所选文件'],
    ['select','☐ reviewed.txt'], ['select','完成选择'], ['editor','selected only'], ['confirm',true]]
  for (const consent of [false,true]) actions.push(['select','合入所选窗口'], ['select','☐ B'], ['select','☐ A'],
    ['select','完成选择'], ['confirm',consent])
  const view = terminal([...actions, ['select','返回 Pi']])
  await runPiWorkbench(view.ui, gitRequest, {cwd:'/repo', runId:run.id, signal:new AbortController().signal})
  view.verify()
  assert.deepEqual(records.find(c => c.method === 'comparison.git.commit.apply').data,
    {runId:run.id,routeId:'A',fingerprint:'before',paths:['reviewed.txt'],message:'selected only'})
  assert.deepEqual(records.filter(c => c.method === 'comparison.git.integration.apply').map(c => c.data),
    [{runId:run.id,routeIds:['B','A'],fingerprint:'merge-before'}])
})

test('Pi terminal selects a checked-out target and repeats the merge preview after committing source files', async () => {
  const source = {id:'A', sessionId:'source', title:'A', cwd:'/repo-A', repoRoot:'/repo-A', phase:'idle', branch:'candidate',
    dispatches:[], allocatedWorktree:{path:'/repo-A', branch:'candidate', createdBranch:'candidate', linked:{ready:true}}}
  const run = {id:'run', sourceCwd:'/repo', entry:'standalone', nativeWorkbench:true, phase:'ready',
    mergeTarget:{cwd:'/repo'}, routes:[source]}
  const main = {cwd:'/repo',branch:'main',head:'main-head'}
  const release = {cwd:'/repo-release',branch:'release',head:'release-head'}
  const merge = {targetBranch:release.branch,targetCwd:release.cwd}
  const records = []
  let committed = false
  const request = async (method, data) => {
    records.push({method,data})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.git.integration.preview':
        if (!data.merge) return {target:main, targets:[main,release], steps:[], canApply:false}
        assert.deepEqual(data.merge,merge)
        return committed ? {target:release, steps:[], canApply:true, fingerprint:'new-release-preview'} :
          {target:release, steps:[], canApply:false, fingerprint:'',
            uncommitted:{cwd:source.cwd,sessionId:source.sessionId,files:['a.txt'],truncated:false}}
      case 'comparison.git.commit.preview': return {branch:source.branch, head:'base', fingerprint:'selected-file', files:[{path:'a.txt'}]}
      case 'comparison.git.commit.apply': committed = true; return {branch:source.branch,head:'new-commit'}
      case 'comparison.git.integration.apply': return {applied:true,target:release}
      case 'comparison.git.integration.cleanup': return {removed:[source.cwd],kept:[]}
      default: throw new Error(method)
    }
  }
  const view = terminal([['select','合入所选窗口'],['select','☐ A'],['select','完成选择'],['select','release · /repo-release'],
    ['select','选择文件并提交'],['select','☐ a.txt'],['select','完成选择'],['editor','one reviewed file'],['confirm',true],
    ['confirm',true],['select','返回 Pi']])
  await runPiWorkbench(view.ui,request,{cwd:'/repo',runId:run.id,signal:new AbortController().signal})
  view.verify()
  const scope = {runId:run.id,routeIds:['A']}
  assert.deepEqual(records.filter(item => item.method === 'comparison.git.integration.preview').map(item => item.data),
    [scope,{...scope,merge},{...scope,merge}])
  assert.deepEqual(records.filter(item => item.method === 'comparison.git.commit.apply').map(item => item.data),
    [{runId:run.id,routeId:'A',fingerprint:'selected-file',paths:['a.txt'],message:'one reviewed file'}])
  assert.deepEqual(records.filter(item => item.method === 'comparison.git.integration.apply').map(item => item.data),
    [{...scope,merge,fingerprint:'new-release-preview'}])
  assert.match(view.screens.flat().join('\n'), /未提交改动.*repo-A/)
  run.integrations = [{id:'receipt',target:release,after:'release-merged',sources:[{routeId:source.id,label:source.title,worktree:{path:source.repoRoot}}]}]
  const cleanup = terminal([['select','清理已合入的工作树'],['select','release'],['confirm',false],
    ['select','清理已合入的工作树'],['select','release'],['confirm',true],['select','返回 Pi']])
  await runPiWorkbench(cleanup.ui,request,{cwd:'/repo',runId:run.id,signal:new AbortController().signal})
  cleanup.verify()
  assert.deepEqual(records.filter(item => item.method === 'comparison.git.integration.cleanup').map(item => item.data),
    [{runId:run.id,integrationId:'receipt'}])
})

test('Pi terminal changes the window worktree or its branch through the shared Git service', async () => {
  const source = {id:'A',sessionId:'session-A',title:'A',cwd:'/repo-A',repoRoot:'/repo-A',branch:'A',phase:'idle',dispatches:[]}
  const run = {id:'workbench',sourceCwd:'/repo',entry:'standalone',nativeWorkbench:true,phase:'ready',
    mergeTarget:{cwd:'/repo'},routes:[source]}
  const records = []
  const request = async (method,data) => {
    records.push({method,data})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.worktree.list': return {git:true,canCreate:true,projectWorktree:'/repo',worktrees:[
        {path:'/repo',branch:'main'}, {path:source.repoRoot,branch:source.branch}, {path:'/borrowed',branch:'borrowed',inUse:'B'},
      ],branches:['main',source.branch,'borrowed','next','reserved'],resumableBranches:['reserved']}
      case 'comparison.worktree.set':
        source.cwd = source.repoRoot = data.workspace.path ?? '/repo-new'
        source.branch = data.workspace.path ? 'borrowed' : 'new'
        return run
      case 'comparison.git.status':
        return {source:{...source},sessions:{[source.sessionId]:{branch:source.branch,changed:0}}}
      case 'comparison.worktree.branch':
        source.branch = data.branch
        return run
      case 'comparison.worktree.create': return {path:'/unbound',branch:'unbound'}
      default: throw new Error(method)
    }
  }
  const open = [['select','打开窗口'],['select','A ·'],['select','切换或新建工作树']]
  const view = terminal([...open,['select','切换工作目录'],['select','borrowed'],['confirm',true],
    ...open,['select','新建并切换工作树'],['confirm',true],
    ...open,['select','在当前目录切换分支'],['select','next'],['confirm',true],
    ['select','管理项目 Git 工作树'],['select','新建工作树'],['confirm',true],['select','返回 Pi']])
  await runPiWorkbench(view.ui,request,{cwd:'/repo',runId:run.id,signal:new AbortController().signal})
  view.verify()
  const scope = {runId:run.id,routeId:'A'}
  assert.deepEqual(records.filter(item => item.method === 'comparison.worktree.set').map(item => item.data),
    [{...scope,workspace:{mode:'existing',path:'/borrowed'}},{...scope,workspace:{mode:'create'}}])
  assert.deepEqual(records.filter(item => item.method === 'comparison.worktree.branch').map(item => item.data),
    [{...scope,branch:'next'}])
  assert.deepEqual(records.filter(item => item.method === 'comparison.worktree.create').map(item => item.data),
    [{runId:run.id,workspace:{mode:'create'}}])
})

test('native handoff reviews the frozen reply, files and target before updating the original Pi conversation', async () => {
  const run = {id:'run', entry:'task', sourceCwd:'/target', sourceSessionId:'original', phase:'ready', routes:[
    {id:'candidate',title:'比较窗口',phase:'completed',dispatches:[],result:{id:'result',status:'completed',replies:['候选答复'],tests:[]}},
  ]}
  const calls = []
  const request = async (method,payload) => {
    calls.push({method,payload})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.task.adoption.preview': return {kind:'code',reply:'候选答复',targetSessionId:'original',targetCwd:'/target',
        application:{files:['a.txt'],patch:'+ from-candidate'},canApply:true,fingerprint:'fixed'}
      case 'comparison.task.adoption.confirm': return {confirmed:true}
      default: throw new Error(method)
    }
  }
  const view = terminal([['select','将结果带回'],['select','比较窗口'],['confirm',false],
    ['select','将结果带回'],['select','比较窗口'],['confirm',true],['select','返回 Pi']])
  await runPiWorkbench(view.ui,request,{cwd:'/target',runId:'run',signal:new AbortController().signal})
  view.verify()
  assert.match(view.screens[0].flat().join(''), /候选答复[\s\S]*a\.txt[\s\S]*from-candidate/)
  assert.deepEqual(calls.filter(c => c.method === 'comparison.task.adoption.confirm').map(c => c.payload),
    [{runId:'run',routeId:'candidate',resultId:'result',fingerprint:'fixed'}])
})

test('native integration receipt binds a new target session, requests a confirmed test and displays actual exit evidence', async () => {
  const receipt = {id:'receipt',sources:[{label:'A',commit:'a'},{label:'B',commit:'b'}],before:'old',after:'combined',
    target:{cwd:'/target',branch:'main',head:'combined'},targetChanged:false,
    verification:{status:'pending',command:'node --test',version:{head:'combined',contentFingerprint:'tree'}}}
  const run = {id:'run', sourceCwd:'/target', entry:'standalone', phase:'ready',routes:[], integrations:[receipt]}
  const calls = []
  const request = async (method,payload) => {
    calls.push({method,payload})
    switch (method) {
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'api/session/create': assert.equal(payload.cwd,'/target'); receipt.targetSessionId='verifier'; return {sessionId:'verifier'}
      case 'api/session/get': return {events:[],model:{provider:'test',model:'test'}}
      case 'api/session/changes': return {cwd:'/target',branch:'main'}
      case 'api/session/send':
        assert.equal(payload.sessionId,'verifier')
        assert.match(payload.text,/node --test$/)
        receipt.verification.status='failed'
        receipt.verification.evidence={provenance:{exitCode:1},output:'target suite failed'}
        return {accepted:true}
      default: throw new Error(method)
    }
  }
  const view=terminal([['select','合入回执与目标复测'],['select','A + B'],['confirm',true],['select','请求运行验收命令'],['confirm',true],
    ['select','合入回执与目标复测'],['select','A + B'],['select',undefined],['select','返回 Pi']])
  await runPiWorkbench(view.ui,request,{cwd:'/target',runId:'run',signal:new AbortController().signal})
  view.verify()
  assert.equal(calls.filter(c => c.method === 'api/session/create').length,1)
  assert.equal(calls.filter(c => c.method === 'api/session/send').length,1)
  assert.match(view.screens[1].flat().join(''),/复测失败[\s\S]*退出码 1[\s\S]*target suite failed/)
})

test('conflicted source gets a user-reviewed request and requires another merge preview', async () => {
  const run={id:'run',entry:'standalone',phase:'ready',sourceCwd:'/target',mergeTarget:{cwd:'/target'},
    routes:[{id:'source',title:'冲突窗口',sessionId:'candidate',cwd:'/source',phase:'idle',branch:'source',dispatches:[]}]}
  const calls=[]
  const sourceHead='a'.repeat(40), targetHead='b'.repeat(40)
  let prepared = false
  const request=async (method,payload) => {
    calls.push({method,payload})
    switch(method){
      case 'comparison.get': case 'api/browser/preferences': return run
      case 'comparison.git.integration.preview': return {canApply:false,fingerprint:'conflict',target:{cwd:'/target',head:targetHead,branch:'main'},
        steps:[{ref:'source',label:'冲突窗口',status:'conflict',files:['index.ts'],commit:sourceHead}]}
      case 'comparison.git.conflict.ready':
        assert.deepEqual(payload, {runId:'run',routeId:'source',sourceHead,targetHead})
        return {ready:prepared}
      case 'api/models': return [{provider:'local',model:'resolver'}]
      case 'comparison.layout.model.select': return
      case 'api/session/send': assert.equal(payload.sessionId,'candidate'); return {accepted:true}
      default: throw new Error(method)
    }
  }
  const start=[['select','合入所选窗口'],['select','☐ 冲突窗口'],['select','完成选择'],['select','冲突窗口']]
  const waiting=terminal([...start,['select','返回 Pi']])
  await runPiWorkbench(waiting.ui,request,{cwd:'/target',runId:'run',signal:new AbortController().signal})
  waiting.verify()
  assert.ok(!calls.some(c=>c.method === 'api/session/send'))
  prepared = true
  const view=terminal([...start,
    ['select','resolver'],['editor','核对这里的冲突'],['select','返回 Pi']])
  await runPiWorkbench(view.ui,request,{cwd:'/target',runId:'run',signal:new AbortController().signal})
  view.verify()
  assert.ok(!calls.some(c=>c.method === 'comparison.git.integration.apply'))
  assert.ok(calls.some(c=>c.method === 'api/session/send'))
})
