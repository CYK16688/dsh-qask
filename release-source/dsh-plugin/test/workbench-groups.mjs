import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkbenchGroupList } from '../lib/workbench-groups.js'

const React = {
  createElement(type, props, ...children) { return { type, props: props ?? {}, children } },
  useState(initial) { const value = typeof initial === 'function' ? initial() : initial; return [value, () => {}] },
}

function walk(node, visit) {
  if (node == null || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach((item) => walk(item, visit)); return }
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function renderGroups(groups, onForget, options = {}) {
  const GroupList = createWorkbenchGroupList(React)
  return GroupList({
    groups, currentId: undefined, loading: false, disabled: false, error: undefined,
    onOpenGroup() {}, onOpenSession() {}, onRename: async () => {}, onNew() {}, onForget, ...options,
  })
}

function deleteButtons(tree) {
  const found = []
  walk(tree, (node) => {
    if (node.type === 'button' && typeof node.props['aria-label'] === 'string' &&
        node.props['aria-label'].startsWith('删除 ')) found.push(node.props)
  })
  return found
}

const group = (overrides) => ({
  id: 'g1', entry: 'standalone', sourceSessionId: 's1', sourceCwd: '/p', createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z', phase: 'ready', title: '工作台一', members: [], ...overrides,
})

test('only settled workbench groups offer a delete button', () => {
  assert.equal(deleteButtons(renderGroups([group({ phase: 'ready' })], () => {})).length, 1)
  assert.equal(deleteButtons(renderGroups([group({ dismissedAt: '2025-01-02T00:00:00Z' })], () => {})).length, 1)
  assert.equal(deleteButtons(renderGroups([group({ phase: 'running' })], () => {})).length, 0)
  assert.equal(deleteButtons(renderGroups([group({ canForget: false })], () => {})).length, 0)
  assert.equal(deleteButtons(renderGroups([group({ selectedRouteId: 'a' })], () => {})).length, 0)
  assert.equal(deleteButtons(renderGroups([group({ phase: 'ready' })], undefined)).length, 0)
})

test('the delete button invokes onForget with its group', () => {
  const seen = []
  const tree = renderGroups([group({ id: 'g9', phase: 'cancelled', title: '要删的' })], (g) => seen.push(g))
  const [button] = deleteButtons(tree)
  assert.ok(button)
  button.onClick()
  assert.deepEqual(seen.map((g) => g.id), ['g9'])
})

test('the group row uses the host group menu by pointer or keyboard and keeps quick archive and restore', async () => {
  const archived = group({archivedAt: '2025-01-02T00:00:00Z'})
  const opened = []
  const archives = []
  const tree = renderGroups([archived], () => assert.fail('old delete action should not run'), {
    onOpenGroupMenu(selected, point, actions) { opened.push({selected, point, actions}); return true },
    async onSetArchived(selected, value) { archives.push({selected, value}) },
  })
  assert.equal(deleteButtons(tree).length, 0)
  let row, title, more, restore
  walk(tree, node => {
    if (node.props.className === 'dsh-workbench-groups__row') row = node.props
    if (node.props.title === archived.title) title = node.props
    if (node.props['aria-label'] === '组合会话操作 ' + archived.title) more = node.props
    if (node.props['aria-label'] === '恢复 ' + archived.title) restore = node.props
  })
  assert.equal(more['aria-haspopup'], 'menu')
  let handled = 0
  const event = {
    currentTarget: {getBoundingClientRect: () => ({left: 3, bottom: 19})},
    preventDefault() { handled++ }, stopPropagation() {},
  }
  row.onContextMenu({...event, clientX: 7, clientY: 12})
  title.onKeyDown({...event, key: 'F10', shiftKey: true})
  more.onClick({...event, clientX: 0, clientY: 0})
  assert.equal(handled, 3)
  assert.deepEqual(opened.map(({selected, point}) => ({selected, point})), [
    {selected: archived, point: {x: 7, y: 12}}, {selected: archived, point: {x: 3, y: 19}},
    {selected: archived, point: {x: 3, y: 19}},
  ])
  assert.equal(typeof opened[0].actions.rename, 'function')
  await opened[0].actions.setArchived(false)
  assert.deepEqual(archives, [{selected: archived, value: false}])
  assert.equal(typeof restore.onClick, 'function')
})

test('without a host menu the explicit dissolve action replaces the old delete icon when supported', () => {
  const selected = group({})
  const dissolved = []
  const tree = renderGroups([selected], () => assert.fail('old delete action should not run'), {
    onDissolve(value) { dissolved.push(value) },
  })
  assert.equal(deleteButtons(tree).length, 0)
  walk(tree, node => {
    if (node.props['aria-label'] === '解散组合，保留会话 ' + selected.title) node.props.onClick()
  })
  assert.deepEqual(dissolved, [selected])
})
