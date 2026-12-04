import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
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

test('Pi terminal selects commit paths and requires confirmation against the exact merge preview', async () => {
  const run = {id:'workbench', sourceCwd:'/repo', mode:'trial', entry:'standalone', phase:'ready',
    mergeTarget:{cwd:'/repo'}, routes:['A','B'].map(id => ({id, sessionId:id, title:id, cwd:'/repo-'+id,
      phase:'idle', branch:id, dispatches:[], allocatedWorktree:{linked:{ready:true}}}))}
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
