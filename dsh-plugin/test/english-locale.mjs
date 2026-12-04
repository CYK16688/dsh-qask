import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadClient } from './client-smoke.mjs'

test('the DSH bundle follows the active locale for startup and diagnostics and preserves user text', async () => {
  let active = 'en'
  const subscriptions = new Set()
  const locale = {
    getSnapshot: () => ({ active }),
    subscribe(listener) {
      subscriptions.add(listener)
      return () => subscriptions.delete(listener)
    },
  }
  const diagnostic = '找不到窗口。'
  const errorReply = JSON.stringify({ ok: false, error: { code: 'not-found', message: diagnostic } })
  const userContent = { title: '请外援', question: diagnostic, replies: ['请在顶部选择项目', diagnostic], path: '/项目/窗口' }
  const contentReply = JSON.stringify({ ok: true, value: { ...userContent, notice: diagnostic } })

  const componentHooks = new Map()
  let hooks
  let cursor
  let pendingEffects
  let needsRender = false
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const hook = hooks[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [hook.value, (next) => {
        const value = typeof next === 'function' ? next(hook.value) : next
        if (Object.is(value, hook.value)) return
        hook.value = value
        needsRender = true
      }]
    },
    useRef(initial) { return hooks[cursor++] ??= { current: initial } },
    useEffect(effect, dependencies) {
      const index = cursor++
      const previous = hooks[index]
      if (previous?.dependencies.length === dependencies.length &&
          dependencies.every((value, key) => Object.is(value, previous.dependencies[key]))) return
      const component = hooks
      pendingEffects.push(() => {
        previous?.cleanup?.()
        component[index] = { dependencies, cleanup: effect() }
      })
    },
  }

  const { panelId, panels, sidebarLabel, parseReply } = await loadClient(React, {
    AbortController,
    dshDesktop: {browser: {acquire() {}, release() {}, onOpenRequested() {}}},
    document: { documentElement: { lang: 'zh-CN' } },
    async fetch(url) {
      const method = url.split('/').at(-1)
      let value
      switch (method) {
        case 'comparison.standalone.prepare':
          value = { source: { sessionId: '', cwd: '' }, settings: {}, workspaceRequired: true, nativeWorkbench: true }
          break
        case 'comparison.list': value = { runs: [] }; break
        case 'comparison.workbenches': value = []; break
        case 'comparison.projects': value = [{ path: userContent.path, name: userContent.title }]; break
        default: assert.fail(`Unexpected startup request ${method}`)
      }
      return { status: 200, text: async () => JSON.stringify({ ok: true, value }) }
    },
  }, {}, { get: (key) => key === 'locale' ? locale : undefined, effect() {} }, { sidebarLabel: 'Qask' })

  function renderComponent(component, props) {
    hooks = componentHooks.get(component) ?? []
    componentHooks.set(component, hooks)
    cursor = 0
    return component(props)
  }

  function render(panel = panelId) {
    needsRender = false
    pendingEffects = []
    const workbench = renderComponent(panels.get(panel), {})
    const view = renderComponent(workbench.type, workbench.props)
    pendingEffects.forEach(effect => effect())
    return view
  }

  function visibleNodes(node) {
    if (Array.isArray(node)) return node.flatMap(visibleNodes)
    if (!node?.type || node.props?.hidden) return []
    return [node, ...node.children.flatMap(visibleNodes)]
  }

  function visibleStrings(tree) {
    return visibleNodes(tree).flatMap(({ props, children }) => [props?.['aria-label'], props?.title, ...children]
      .filter(value => typeof value === 'string'))
  }

  try {
    render()
    await new Promise(setImmediate)
    const english = render()
    const displayed = visibleStrings(english)
    assert.equal(english.props['aria-label'], 'Qask Workbench')
    assert.ok(displayed.includes('Qask'))
    assert.ok(displayed.includes('Choose a project above'))
    assert.ok(displayed.includes('Settings'))
    assert.doesNotMatch(displayed.join('\n'), /请外援|请在顶部选择项目|准备窗口|设置/)
    assert.equal(subscriptions.size, 1)
    assert.deepEqual(structuredClone(parseReply(errorReply, 404)), {
      ok: false, error: { code: 'not-found', message: 'Window not found.' },
    })
    const modelReply = JSON.stringify({ ok: false, error: {
      code: 'model-unavailable', message: '当前模型不支持此推理强度，请重新选择推理强度或模型。',
    } })
    assert.equal(parseReply(modelReply, 400).error.message,
      'This model does not support the selected reasoning effort. Choose another effort level or model.')
    assert.deepEqual(structuredClone(parseReply(contentReply, 200)), {
      ok: true, value: { ...userContent, notice: 'Window not found.' },
    })
    const mergedNotice = parseReply(JSON.stringify({ok: true, value: {
      notice: 'Git 已合入，暂时无法确认对话接续。请核对合入回执。',
    }}), 200).value.notice
    assert.equal(mergedNotice, 'Changes were merged. Could not confirm whether the conversation resumed. Check the merge record.')
    const userTitles = ['窗口 1', '主线', '原主线', '自定义 · 恢复', '2 窗口工作台']
    const generated = structuredClone(parseReply(JSON.stringify({ ok: true, value: {
      title: '2 窗口工作台', generatedTitle: true,
      mainline: { title: '原主线', generatedTitle: true },
      windows: [
        { title: '窗口 1', generatedTitle: true },
        { title: '窗口 1 · 恢复', generatedTitle: { suffix: 'restored', base: true } },
        { title: '主线 · 恢复', generatedTitle: { suffix: 'restored' } },
        { title: '窗口 1 · 旧工作树', generatedTitle: { suffix: 'old-worktree' } },
      ],
      custom: userTitles.map(title => ({ title })),
      note: '主线上下文尚未保存，请重新核对。其他窗口已保留。',
    } }), 200)).value
    assert.equal(generated.title, '2-window workbench')
    assert.equal(generated.mainline.title, 'Original mainline')
    assert.deepEqual(generated.windows.map(({title}) => title),
      ['Window 1', 'Window 1 · Restore', '主线 · Restore', '窗口 1 old worktree'])
    assert.deepEqual(generated.custom.map(({title}) => title), userTitles,
      'custom and legacy titles without title provenance stay unchanged')
    for (const [activeRoute, expected] of [
      [{id: 'second', title: '窗口 2', generatedTitle: true}, 'Window 2'],
      [{id: 'second', title: '窗口 2'}, '窗口 2'],
    ]) {
      const progress = parseReply(JSON.stringify({ok: true, value: {readyCount: 1, total: 3, activeRoute}}), 200).value
      assert.equal(progress.activeRoute.title, expected)
    }
    assert.equal(generated.note, 'The mainline context has not yet been saved. Please recheck. Other windows are saved.')
    const project = visibleNodes(english).find(node => node.type === 'button' && node.props.className?.includes('dsh-comparison__project-trigger'))
    assert.ok(project)
    project.props.onClick()
    assert.ok(visibleStrings(render()).includes(userContent.title), 'a user project name identical to a UI label stays Chinese')
    project.props.onClick()
    render()

    const web = render('multipane-web')
    const webStrings = visibleStrings(web)
    assert.equal(web.props['aria-label'], 'Web chat workbench')
    assert.ok(webStrings.includes('Two panes layout'))
    assert.ok(webStrings.includes('Close web chat'))
    assert.deepEqual(visibleNodes(web).filter(node => node.props?.site).map(node => node.props.site.name), ['ChatGPT', 'Gemini'])
    visibleNodes(web).find(node => node.type === 'button' && node.children.includes('Settings')).props.onClick()
    const siteEditor = visibleNodes(render('multipane-web')).find(node => Array.isArray(node.props?.value) && node.props.onSave)
    assert.ok(visibleStrings(renderComponent(siteEditor.type, siteEditor.props)).includes('Add site'))
    assert.equal(subscriptions.size, 2)

    needsRender = false
    active = 'zh-CN'
    for (const notify of subscriptions) notify()
    assert.equal(needsRender, true, 'changing the host locale schedules the existing panel to re-render')
    const chinese = render()
    assert.equal(chinese.props['aria-label'], '请外援工作台')
    assert.equal(sidebarLabel(), '请外援')
    assert.ok(visibleStrings(chinese).includes('请在顶部选择项目'))
    assert.ok(visibleStrings(render('multipane-web')).includes('关闭网页对话'))
    assert.equal(parseReply(errorReply, 404).error.message, diagnostic)
  } finally {
    for (const component of componentHooks.values()) for (const hook of component) hook?.cleanup?.()
  }
  assert.equal(subscriptions.size, 0, 'the panel unsubscribes when it unmounts')
})
