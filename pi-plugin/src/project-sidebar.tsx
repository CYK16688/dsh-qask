import React, { useMemo, useRef, useState } from 'react'
import type { ComparisonProject, WorkbenchArchiveFilter, WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'
import { WORKBENCHES_CHANGED_EVENT } from '../../workbench-ui/src/workbench-groups.js'

export type PiSessionRow = { id: string; cwd: string; title?: string; archived?: boolean }

type SidebarProject = ComparisonProject & { groups: WorkbenchGroup[]; sessions: PiSessionRow[]; canStart: boolean }

function directoryName(path: string) { return path.split(/[/\\]/).filter(Boolean).at(-1) ?? path }
export function sessionTitle(session: PiSessionRow) { return session.title || directoryName(session.cwd) }
export function refreshWorkbenchLists() { window.dispatchEvent(new Event(WORKBENCHES_CHANGED_EVENT)) }

function organizeProjects(projects: ComparisonProject[], groups: WorkbenchGroup[], sessions: PiSessionRow[]) {
  const byPath = new Map<string, SidebarProject>()
  function ensureProject(path: string, name = directoryName(path), canStart = false): SidebarProject {
    const known = byPath.get(path)
    if (known) return known
    const project = { path, name, groups: [], sessions: [], canStart }
    byPath.set(path, project)
    return project
  }
  const groupedSessions = new Set<string>()
  for (const project of projects) ensureProject(project.path, project.name, true)
  for (const group of groups) {
    const project = byPath.get(group.workspaceId ?? '') ?? ensureProject(group.sourceCwd)
    project.groups.push(group)
    for (const member of group.members) {
      if (member.createdByWorkbench && !member.showSeparately && !member.unavailable &&
        Boolean(member.archived) === Boolean(group.archivedAt)) groupedSessions.add(member.sessionId)
    }
  }
  for (const session of sessions) {
    if (!groupedSessions.has(session.id)) ensureProject(session.cwd).sessions.push(session)
  }
  return [...byPath.values()].sort((left, right) => left.name.localeCompare(right.name) || left.path.localeCompare(right.path))
}

export function PiProjectSidebar({
  groups, projects, sessions, currentGroup, currentSession, error, status, archiving,
  onNew, onOpenGroup, onOpenSession, onToggleArchive, onDissolve, onDelete, onRetry,
}: {
  groups: WorkbenchGroup[]
  projects: ComparisonProject[]
  sessions: PiSessionRow[]
  currentGroup?: string
  currentSession?: string
  error: string
  status: string
  archiving: boolean
  onNew(cwd?: string): void
  onOpenGroup(group: WorkbenchGroup): void
  onOpenSession(id: string): void
  onToggleArchive(group: WorkbenchGroup): void
  onDissolve(group: WorkbenchGroup): void
  onDelete(group: WorkbenchGroup): void
  onRetry?(): void
}) {
  const [archiveFilter, setArchiveFilter] = useState<WorkbenchArchiveFilter>('active')
  const archiveSelect = useRef<HTMLSelectElement>(null)
  const sidebarProjects = useMemo(() => organizeProjects(projects, groups, sessions), [projects, groups, sessions])
  function matchesFilter(archived: boolean) {
    return archiveFilter === 'all' || archived === (archiveFilter === 'archived')
  }
  const visibleProjects = sidebarProjects.flatMap(project => {
    const groups = project.groups.filter(group => matchesFilter(Boolean(group.archivedAt)))
    const sessions = project.sessions.filter(session => matchesFilter(Boolean(session.archived)))
    return groups.length || sessions.length || (project.canStart && archiveFilter !== 'archived')
      ? [{ ...project, groups, sessions }] : []
  })
  return <aside aria-label="工作台和会话">
    <button onClick={() => onNew()}>新建工作台</button>
    <select ref={archiveSelect} aria-label="归档状态" value={archiveFilter}
      onChange={event => setArchiveFilter(event.currentTarget.value as WorkbenchArchiveFilter)}>
      <option value="active">未归档</option>
      <option value="archived">已归档</option>
      <option value="all">全部</option>
    </select>
    {error && <p role="alert">{error}</p>}
    {onRetry && <button type="button" onClick={onRetry}>重试</button>}
    {status && <p role="status">{status}</p>}
    {archiveFilter === 'archived' && !visibleProjects.length && !error && <p>暂无归档</p>}
    {visibleProjects.map(project => <details className="pi-sidebar-project" key={project.path}
      open={project.groups.some(group => group.id === currentGroup || group.members.some(member => member.sessionId === currentSession)) ||
        project.sessions.some(session => session.id === currentSession) || undefined}>
      <summary title={project.path}>{project.name}</summary>
      {project.canStart && archiveFilter !== 'archived' &&
        <button onClick={() => onNew(project.path)}>新建工作台</button>}
      {project.groups.map(group => <details className="pi-sidebar-group" key={group.id}
        open={group.id === currentGroup || group.members.some(member => member.sessionId === currentSession) || undefined}>
        <summary title={group.sourceCwd}>{group.title}{group.deletionPending ? ' · 待删除' : group.archivedAt && ' · 已归档'}</summary>
        <button disabled={group.deletionPending} aria-current={group.id === currentGroup || undefined}
          onClick={() => onOpenGroup(group)}>打开工作台</button>
        {group.members.map(member => <button key={member.sessionId} aria-current={member.sessionId === currentSession || undefined}
          disabled={!!(member.unavailable || group.deletionPending)}
          onClick={() => onOpenSession(member.sessionId)}>{member.title}{member.archived && ' · 已归档'}</button>)}
        <details className="pi-sidebar-more">
          <summary>更多</summary>
          <button disabled={archiving || group.deletionPending} onClick={() => {
            if (archiveFilter !== 'all') archiveSelect.current?.focus({ preventScroll: true })
            onToggleArchive(group)
          }}>
            {group.archivedAt ? '恢复工作台' : '归档工作台'}
          </button>
          <button disabled={group.deletionPending} onClick={() => onDissolve(group)}>解散组合</button>
          <button disabled={group.deletionPending} onClick={() => onDelete(group)}>删除组合会话</button>
        </details>
      </details>)}
      {project.sessions.map(session => <button key={session.id} title={session.cwd} aria-current={session.id === currentSession || undefined}
        onClick={() => onOpenSession(session.id)}>{sessionTitle(session)}{session.archived && ' · 已归档'}</button>)}
    </details>)}
  </aside>
}
