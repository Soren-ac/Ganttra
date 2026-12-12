import {
  type PriorityConfig,
  type Project,
  type SchedulePatch,
  type StatusConfig,
  type Task,
  Temporal,
  computeSchedule,
  daysBetween,
  dependentsFromTasks,
  flattenTasks,
  isTerminalStatus,
  today
} from '@ganttra/core'
import { type TimelineCfg, dateToX, xToDate } from '@ganttra/ui'

export interface GanttScrollPosition {
  top: number
  anchorDate: Temporal.PlainDate
  offset: number
}

/** Capture scroll offsets relative to the anchor date's exact pixel edge. */
export function captureScrollPosition(cfg: TimelineCfg, scrollLeft: number, scrollTop: number): GanttScrollPosition {
  const anchorDate = xToDate(cfg, scrollLeft)
  const offset = dateToX(cfg, anchorDate) - scrollLeft
  return { top: scrollTop, anchorDate, offset }
}

/** Resolve horizontal scrollLeft from a captured scroll position on a possibly shifted TimelineCfg. */
export function resolveScrollLeft(cfg: TimelineCfg, pos: GanttScrollPosition): number {
  return Math.max(0, dateToX(cfg, pos.anchorDate) - pos.offset)
}

export type GanttGroupBy = 'none' | 'assignee' | 'status' | 'priority'
export type GanttSortBy = 'manual' | 'start' | 'due' | 'priority'

function priorityRankMap(priorities: PriorityConfig[]): Map<string, number> {
  const rank = new Map<string, number>()
  priorities.forEach((p, idx) => rank.set(p.id, idx))
  return rank
}

function compareIsoAsc(a: string, b: string): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  return a < b ? -1 : a > b ? 1 : 0
}

/** Recursively sorts sibling arrays at every level without mutating input objects. */
export function sortTasksTree(tasks: Task[], sortBy: GanttSortBy, priorities: PriorityConfig[]): Task[] {
  if (sortBy === 'manual') return tasks
  const rank = priorityRankMap(priorities)
  const sorted = [...tasks].sort((a, b) => {
    if (sortBy === 'start') {
      const cmp = compareIsoAsc(a.start || a.due, b.start || b.due)
      if (cmp !== 0) return cmp
      return compareIsoAsc(a.due || a.start, b.due || b.start)
    }
    if (sortBy === 'due') {
      const cmp = compareIsoAsc(a.due || a.start, b.due || b.start)
      if (cmp !== 0) return cmp
      return compareIsoAsc(a.start || a.due, b.start || b.due)
    }
    const ra = rank.get(a.priority) ?? 999
    const rb = rank.get(b.priority) ?? 999
    if (ra !== rb) return ra - rb
    return compareIsoAsc(a.start || a.due, b.start || b.due)
  })
  return sorted.map((task) =>
    task.subtasks.length ? { ...task, subtasks: sortTasksTree(task.subtasks, sortBy, priorities) } : task
  )
}

/** Counts active tasks inside a single assignee lane whose scheduled intervals overlap at least one peer. */
export function countAssigneeOverlaps(tasks: Task[], completeIds: ReadonlySet<string>): number {
  const spans: Array<{ start: string; due: string }> = []
  for (const task of tasks) {
    if (task.archived || completeIds.has(task.status)) continue
    const start = task.start || task.due
    const due = task.due || task.start
    if (!start || !due) continue
    spans.push(start <= due ? { start, due } : { start: due, due: start })
  }
  let overlapping = 0
  for (let i = 0; i < spans.length; i++) {
    const a = spans[i]
    for (let j = 0; j < spans.length; j++) {
      if (i === j) continue
      const b = spans[j]
      if (a.start <= b.due && b.start <= a.due) {
        overlapping += 1
        break
      }
    }
  }
  return overlapping
}

/** Computes dependency-cascade patches across one or more projects so all conflicted successors move past prerequisites. */
export function findConflictPatches(
  projects: Project[],
  statusesOf: (project: Project) => StatusConfig[]
): Array<{ project: Project; patches: SchedulePatch[] }> {
  const allFlatByProject = new Map<Project, Task[]>()
  for (const p of projects) {
    allFlatByProject.set(
      p,
      flattenTasks(p.tasks).map((f) => f.task)
    )
  }

  const out: Array<{ project: Project; patches: SchedulePatch[] }> = []
  for (const project of projects) {
    const externals: Task[] = []
    for (const [other, list] of allFlatByProject) {
      if (other !== project) externals.push(...list)
    }
    const result = computeSchedule(project.tasks, undefined, statusesOf(project), false, externals)
    if (result.patches.length > 0) {
      out.push({ project, patches: result.patches })
    }
  }
  return out
}

export function isTaskOverdueOrBlocked(task: Task, statuses: StatusConfig[], todayIso: string): boolean {
  if (task.archived || isTerminalStatus(task.status, statuses)) return false
  if (task.status === 'blocked') return true
  return Boolean(task.due && task.due < todayIso)
}

export interface ImpactChainResult {
  upstream: Set<string>
  downstream: Set<string>
  all: Set<string>
}

/** Computes transitive upstream prerequisites and downstream dependents around `seedId`. */
export function computeImpactChain(tasks: Task[], seedId: string): ImpactChainResult {
  const flat = flattenTasks(tasks).map((f) => f.task)
  const depsByTask = new Map<string, string[]>()
  for (const t of flat) depsByTask.set(t.id, t.dependencies ?? [])
  const dependents = dependentsFromTasks(tasks)

  const upstream = new Set<string>()
  const upQueue = [...(depsByTask.get(seedId) ?? [])]
  while (upQueue.length > 0) {
    const id = upQueue.shift()
    if (!id || id === seedId || upstream.has(id)) continue
    upstream.add(id)
    for (const prev of depsByTask.get(id) ?? []) upQueue.push(prev)
  }

  const downstream = new Set<string>()
  const downQueue = [...(dependents.get(seedId) ?? [])]
  while (downQueue.length > 0) {
    const id = downQueue.shift()
    if (!id || id === seedId || downstream.has(id)) continue
    downstream.add(id)
    for (const next of dependents.get(id) ?? []) downQueue.push(next)
  }

  const all = new Set<string>([seedId, ...upstream, ...downstream])
  return { upstream, downstream, all }
}

export interface HealthStats {
  total: number
  statusCounts: Array<{ id: string; label: string; color: string; count: number }>
  baselineTotal: number
  ahead: number
  onTime: number
  slipped: number
  avgSlipDays: number
  dailyCompleted14d: number[]
}

/** Aggregates status counts, baseline slippage metrics, and 14-day daily completions. */
export function computeHealthStats(
  tasks: Task[],
  statuses: StatusConfig[],
  anchor: Temporal.PlainDate = today()
): HealthStats {
  const active = flattenTasks(tasks)
    .map((f) => f.task)
    .filter((t) => !t.archived)

  const counts = new Map<string, number>()
  let baselineTotal = 0
  let ahead = 0
  let onTime = 0
  let slipped = 0
  let slipDaysSum = 0

  const daySlots = new Map<string, number>()
  const startDay = anchor.subtract({ days: 13 })
  for (let i = 0; i < 14; i++) {
    daySlots.set(startDay.add({ days: i }).toString(), i)
  }
  const dailyCompleted14d = Array.from({ length: 14 }, () => 0)

  for (const task of active) {
    counts.set(task.status, (counts.get(task.status) ?? 0) + 1)

    if (task.baselineDue && task.due) {
      baselineTotal += 1
      const diff = daysBetween(task.baselineDue, task.due)
      if (diff > 0) {
        slipped += 1
        slipDaysSum += diff
      } else if (diff < 0) {
        ahead += 1
      } else {
        onTime += 1
      }
    }

    if (task.completed) {
      const slot = daySlots.get(task.completed)
      if (slot !== undefined) dailyCompleted14d[slot] += 1
    }
  }

  const statusCounts = statuses.map((s) => ({
    id: s.id,
    label: s.label,
    color: s.color,
    count: counts.get(s.id) ?? 0
  }))

  return {
    total: active.length,
    statusCounts,
    baselineTotal,
    ahead,
    onTime,
    slipped,
    avgSlipDays: slipped > 0 ? Math.round((slipDaysSum / slipped) * 10) / 10 : 0,
    dailyCompleted14d
  }
}
