import { Notice, setIcon, type Scope } from 'obsidian'
import type PMPlugin from '#main'
import {
  type Project,
  type Task,
  type NonWorkingDays,
  type ViewFields,
  shownFields,
  type GanttGranularity,
  type TaskQuery,
  type FlatTask,
  addDays,
  displayName,
  findParentId,
  findTaskById,
  flattenTasks,
  applyTaskFilterPromote,
  makeTask,
  parsePlainDate,
  Temporal,
  today,
  t,
  tn
} from '@ganttra/core'
import { personColor, personKeyer, type ProjectScope } from '#store'
import {
  safeAsync,
  svgEl,
  rollupTaskSpan,
  type TimelineCfg,
  DAY_WIDTH,
  MIN_ZOOM,
  MAX_ZOOM,
  buildTimelineConfig,
  computeCriticalPath,
  dateToX,
  nonWorkingDay,
  resolveAdaptiveZoom,
  xToDate,
  HEADER_HEIGHT,
  ROW_HEIGHT,
  LABEL_WIDTH
} from '@ganttra/ui'
import { confirmDialog } from '#ui/ModalFactory'
import type { SubView } from '../SubView'
import { collapsedTaskIds, setAllCollapsed } from '../collapse'
import { makeDragState } from './GanttDragHandler'
import type { DragState } from './GanttDragHandler'
import { makeLinkState, cancelLink } from './GanttLinkHandler'
import type { LinkState } from './GanttLinkHandler'
import {
  renderTimelineHeader,
  renderGridLines,
  renderTodayLine,
  renderTaskBar,
  renderDependencyArrows,
  renderMilestoneLabels,
  drawPhaseBands,
  drawProjectRollupBar
} from './GanttRenderer'
import type { RendererContext } from './GanttRenderer'
import { clearActiveDraggedTaskId, getActiveDraggedTaskId, renderTaskLabel } from './TaskLabelRenderer'
import {
  type GanttGroupBy,
  type GanttScrollPosition,
  type GanttSortBy,
  captureScrollPosition,
  computeImpactChain,
  countAssigneeOverlaps,
  resolveScrollLeft,
  sortTasksTree
} from './ganttPlanning'

export type { GanttScrollPosition }
export { captureScrollPosition, resolveScrollLeft }

type VisualRow =
  | {
      kind: 'group'
      key: string
      label: string
      color: string
      count: number
      overlapCount?: number
      project?: Project
    }
  | { kind: 'task'; task: Task; depth: number; project: Project }

export class GanttView implements SubView {
  private scrollEl!: HTMLElement
  private svgEl!: SVGSVGElement
  private headerSvgEl!: SVGSVGElement
  private leftBodyEl!: HTMLElement
  private quickAddInput: HTMLInputElement | null = null
  private bulkBarEl: HTMLElement | null = null
  private flatTasks: FlatTask[] = []
  private visualRows: VisualRow[] = []
  private rowIndexMap: Map<string, number> = new Map()
  private collapsedGroups: Set<string> = new Set()
  private groupBy: GanttGroupBy = 'none'
  private sortBy: GanttSortBy = 'manual'
  /** Read from settings once per render pass. */
  private collapsedIds: ReadonlySet<string> = new Set()
  private cfg!: TimelineCfg
  private drag: DragState = makeDragState()
  private link: LinkState = makeLinkState()
  private labelWidth: number = LABEL_WIDTH
  private selectedTaskId: string | null = null
  private selectedTaskIds: Set<string> = new Set()
  private lastSelectedTaskId: string | null = null
  private showBaseline = false
  private criticalPath = false
  private criticalIds: ReadonlySet<string> = new Set()
  private impactSeedId: string | null = null
  private impactIds: ReadonlySet<string> = new Set()
  private minimapWrapEl: HTMLElement | null = null
  private syncMinimapLensFn: (() => void) | null = null

  getGroupBy(): GanttGroupBy {
    return this.groupBy
  }
  setGroupBy(groupBy: GanttGroupBy): void {
    if (this.groupBy === groupBy) return
    this.groupBy = groupBy
    this.collapsedGroups.clear()
    this.refresh()
  }
  getSortBy(): GanttSortBy {
    return this.sortBy
  }
  setSortBy(sortBy: GanttSortBy): void {
    if (this.sortBy === sortBy) return
    this.sortBy = sortBy
    this.refresh()
  }
  getTimelineDateRange(): { start: Temporal.PlainDate; end: Temporal.PlainDate } | null {
    if (!this.cfg) return null
    return { start: this.cfg.startDate, end: this.cfg.endDate }
  }
  scrollToDate(iso: string): void {
    if (!this.scrollEl || !this.cfg) return
    const date = parsePlainDate(iso)
    if (!date) return
    const x = dateToX(this.cfg, date)
    this.scrollEl.scrollTo({ left: Math.max(0, x - this.scrollEl.clientWidth * 0.35), behavior: 'smooth' })
  }

  getLabelWidth(): number {
    return this.labelWidth
  }
  setLabelWidth(w: number): void {
    this.labelWidth = w
  }
  getShowBaseline(): boolean {
    return this.showBaseline
  }
  setShowBaseline(enabled: boolean): void {
    if (this.showBaseline === enabled) return
    this.showBaseline = enabled
    this.refresh()
  }
  setCriticalPath(enabled: boolean): void {
    if (this.criticalPath === enabled) return
    this.criticalPath = enabled
    this.refresh()
  }
  setSelectedTaskId(id: string | null): void {
    this.selectedTaskId = id
    if (this.leftBodyEl) {
      this.leftBodyEl.querySelectorAll('.pm-gantt-label-row').forEach((row) => {
        row.classList.toggle('pm-gantt-label-row--selected', (row as HTMLElement).dataset.taskId === id)
      })
    }
    if (this.svgEl) {
      this.svgEl.querySelectorAll<SVGGElement>('.pm-gantt-bar-group').forEach((group) => {
        group.classList.toggle('pm-gantt-bar-group--selected', group.dataset.taskId === id)
      })
    }
  }
  private setHoveredTaskId(id: string | null, altKey = false): void {
    if (this.leftBodyEl) {
      this.leftBodyEl.querySelectorAll<HTMLElement>('.pm-gantt-label-row').forEach((row) => {
        row.classList.toggle('pm-gantt-label-row--hover', id !== null && row.dataset.taskId === id)
      })
    }
    if (this.svgEl) {
      this.svgEl.querySelectorAll<SVGGElement>('.pm-gantt-bar-group').forEach((group) => {
        group.classList.toggle('pm-gantt-bar-group--hover', id !== null && group.dataset.taskId === id)
      })
      this.svgEl.querySelectorAll<SVGPolygonElement>('.pm-gantt-milestone').forEach((m) => {
        m.classList.toggle('pm-gantt-milestone--hover', id !== null && m.dataset.taskId === id)
      })
      this.svgEl.querySelectorAll<SVGPathElement>('.pm-gantt-arrow').forEach((arrow) => {
        const fromId = arrow.getAttribute('data-from-id')
        const toId = arrow.getAttribute('data-to-id')
        arrow.classList.toggle('pm-gantt-arrow--hover', id !== null && (fromId === id || toId === id))
      })
    }
    if (!this.impactSeedId) {
      if (id && altKey) {
        this.applyImpactClasses(computeImpactChain(this.scope.tasks(), id).all)
      } else {
        this.applyImpactClasses(new Set())
      }
    }
  }

  setImpactFocus(taskId: string | null): void {
    this.impactSeedId = taskId
    this.impactIds = taskId ? computeImpactChain(this.scope.tasks(), taskId).all : new Set()
    this.applyImpactClasses(this.impactIds)
  }

  private applyImpactClasses(activeIds: ReadonlySet<string>): void {
    const active = activeIds.size > 0
    this.leftBodyEl?.toggleClass('pm-gantt--impact-mode', active)
    this.svgContainerEl?.toggleClass('pm-gantt--impact-mode', active)
    this.leftBodyEl?.querySelectorAll<HTMLElement>('.pm-gantt-label-row').forEach((row) => {
      const id = row.dataset.taskId ?? ''
      row.classList.toggle('pm-gantt-label-row--impact', active && activeIds.has(id))
    })
    this.svgEl?.querySelectorAll<SVGGElement>('.pm-gantt-bar-group').forEach((group) => {
      const id = group.dataset.taskId ?? ''
      group.classList.toggle('pm-gantt-bar-group--impact', active && activeIds.has(id))
    })
    this.svgEl?.querySelectorAll<SVGPolygonElement>('.pm-gantt-milestone').forEach((m) => {
      const id = m.dataset.taskId ?? ''
      m.classList.toggle('pm-gantt-milestone--impact', active && activeIds.has(id))
    })
    this.svgEl?.querySelectorAll<SVGPathElement>('.pm-gantt-arrow').forEach((arrow) => {
      const fromId = arrow.getAttribute('data-from-id') ?? ''
      const toId = arrow.getAttribute('data-to-id') ?? ''
      arrow.classList.toggle('pm-gantt-arrow--impact', active && activeIds.has(fromId) && activeIds.has(toId))
    })
  }
  scrollToTask(task: Task): void {
    if (!this.scrollEl || !this.cfg) return
    const rowIdx = this.rowIndexMap.get(task.id)
    if (rowIdx !== undefined) {
      const rowTop = HEADER_HEIGHT + rowIdx * ROW_HEIGHT
      const viewTop = this.scrollEl.scrollTop
      const viewBottom = viewTop + this.scrollEl.clientHeight - ROW_HEIGHT
      if (rowTop < viewTop + HEADER_HEIGHT || rowTop > viewBottom) {
        this.scrollEl.scrollTo({ top: Math.max(0, rowTop - this.scrollEl.clientHeight * 0.35), behavior: 'smooth' })
      }
    }
    const rollup = task.subtasks.length > 0 ? rollupTaskSpan(task) : null
    const targetDate =
      task.type === 'milestone'
        ? (parsePlainDate(task.due) ?? parsePlainDate(task.start))
        : (rollup?.start ?? parsePlainDate(task.start) ?? parsePlainDate(task.due))
    if (!targetDate) return
    const barX = dateToX(this.cfg, targetDate)
    const left = this.scrollEl.scrollLeft
    const right = left + this.scrollEl.clientWidth
    if (barX < left + 40 || barX > right - 80) {
      this.scrollEl.scrollTo({ left: Math.max(0, barX - this.scrollEl.clientWidth * 0.35), behavior: 'smooth' })
    }
  }
  focusQuickAdd(): void {
    this.quickAddInput?.focus()
  }

  setQuery(query: TaskQuery): void {
    this.query = query
    this.refresh()
  }

  setNonWorkingDays(nonWorkingDays: NonWorkingDays): void {
    this.nonWorkingDays = nonWorkingDays
    this.refresh()
  }

  fitToProject(): { granularity: GanttGranularity; zoom: number } | null {
    if (!this.scrollEl) return null
    const visible = this.getVisibleTasks()
    const flat = flattenTasks(visible).map((f) => f.task)
    const dates: Temporal.PlainDate[] = []
    for (const item of flat) {
      const s = parsePlainDate(item.start)
      const d = parsePlainDate(item.due)
      if (s) dates.push(s)
      if (d) dates.push(d)
    }
    if (!dates.length) {
      this.scrollToToday()
      return null
    }
    let minD = dates[0]
    let maxD = dates[0]
    for (const d of dates) {
      if (Temporal.PlainDate.compare(d, minD) < 0) minD = d
      if (Temporal.PlainDate.compare(d, maxD) > 0) maxD = d
    }
    const spanDays = Math.max(1, minD.until(maxD, { largestUnit: 'days' }).days + 1)
    const availW = Math.max(300, this.scrollEl.clientWidth - 72)
    const idealDayW = availW / Math.max(spanDays + 2, 1)

    const scales: GanttGranularity[] = ['day', 'week', 'month', 'quarter']
    let bestGran: GanttGranularity = 'week'
    let bestDiff = Infinity
    for (const s of scales) {
      const diff = Math.abs(DAY_WIDTH[s] - idealDayW)
      if (diff < bestDiff) {
        bestDiff = diff
        bestGran = s
      }
    }
    const rawZoom = Math.round((idealDayW / DAY_WIDTH[bestGran]) * 100)
    const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawZoom))

    this.granularity = bestGran
    this.zoom = clampedZoom
    this.cfg = buildTimelineConfig(visible, this.granularity, {
      zoom: this.zoom,
      isHidden: nonWorkingDay(this.nonWorkingDays, this.plugin.settings.holidays),
      minWidth: Math.max(400, this.container.clientWidth - this.labelWidth)
    })
    this.redrawTimelineSvg(visible)
    this.scrollEl.scrollLeft = Math.max(0, dateToX(this.cfg, minD) - 24)
    return { granularity: this.granularity, zoom: this.zoom }
  }

  private cleanupFns: (() => void)[] = []
  private shellCleanupFns: (() => void)[] = []
  private headerStickyEl: HTMLElement | null = null
  private svgContainerEl: HTMLElement | null = null
  private leftHeaderEl: HTMLElement | null = null
  private leftRowsEl: HTMLElement | null = null
  private syncSpacerFn: (() => void) | null = null
  private pendingScroll: GanttScrollPosition | null = null
  private zoomFrame: number | null = null
  private pendingZoomFactor = 1
  private pendingZoomClientX: number | undefined = undefined

  constructor(
    private container: HTMLElement,
    private scope: ProjectScope,
    private plugin: PMPlugin,
    private onRefresh: () => Promise<void>,
    private query: TaskQuery,
    private granularity: GanttGranularity,
    private keyScope: Scope,
    private fields: ViewFields,
    private zoom: number,
    private nonWorkingDays: NonWorkingDays,
    private onZoom: (zoom: number, granularity: GanttGranularity) => void,
    private onSelectTask: (project: Project, task: Task) => void,
    private onCloseInspector: () => void
  ) {}

  setZoom(zoom: number, clientX?: number, granularity?: GanttGranularity): void {
    if (!this.scrollEl || !this.headerStickyEl || !this.svgContainerEl) return
    const rect = this.scrollEl.getBoundingClientRect()
    const offset = clientX === undefined ? this.scrollEl.clientWidth / 2 : clientX - rect.left
    const prevAnchorX = this.scrollEl.scrollLeft + offset
    const dayFloat = prevAnchorX / Math.max(0.01, this.cfg.dayWidth)
    const wholeDay = Math.floor(dayFloat)
    const frac = dayFloat - wholeDay
    const anchorDate = xToDate(this.cfg, wholeDay * this.cfg.dayWidth)
    const prevTop = this.scrollEl.scrollTop

    if (granularity) this.granularity = granularity
    this.zoom = zoom

    const activeTasks = this.getVisibleTasks()
    this.cfg = buildTimelineConfig(activeTasks, this.granularity, {
      zoom: this.zoom,
      isHidden: nonWorkingDay(this.nonWorkingDays, this.plugin.settings.holidays),
      minWidth: Math.max(400, this.container.clientWidth - this.labelWidth)
    })

    this.redrawTimelineSvg(activeTasks)

    const nextAnchorX = dateToX(this.cfg, anchorDate) + frac * this.cfg.dayWidth
    this.scrollEl.scrollLeft = Math.max(0, nextAnchorX - offset)
    this.scrollEl.scrollTop = prevTop
    this.syncSpacerFn?.()
  }

  private handleZoomWheel(e: WheelEvent): void {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    this.pendingZoomFactor *= Math.exp(-e.deltaY / 280)
    this.pendingZoomClientX = e.clientX
    if (this.zoomFrame !== null) return
    this.zoomFrame = window.requestAnimationFrame(() => {
      this.zoomFrame = null
      const factor = this.pendingZoomFactor
      const clientX = this.pendingZoomClientX
      this.pendingZoomFactor = 1
      const next = resolveAdaptiveZoom(this.granularity, this.zoom, factor)
      if (next.zoom === this.zoom && next.granularity === this.granularity) return
      this.setZoom(next.zoom, clientX, next.granularity)
      this.onZoom(next.zoom, next.granularity)
    })
  }

  private clearTimelineCleanup(): void {
    for (const fn of this.cleanupFns) fn()
    this.cleanupFns = []
  }

  private clearShellCleanup(): void {
    for (const fn of this.shellCleanupFns) fn()
    this.shellCleanupFns = []
  }

  destroy(): void {
    if (this.zoomFrame !== null) window.cancelAnimationFrame(this.zoomFrame)
    this.clearTimelineCleanup()
    this.clearShellCleanup()
    this.headerStickyEl = null
    this.svgContainerEl = null
    this.leftHeaderEl = null
    this.leftRowsEl = null
    this.minimapWrapEl = null
    this.syncMinimapLensFn = null
    this.syncSpacerFn = null
  }

  getScrollPosition(): GanttScrollPosition {
    if (!this.scrollEl || !this.cfg) {
      return { top: 0, anchorDate: today(), offset: 0 }
    }
    return captureScrollPosition(this.cfg, this.scrollEl.scrollLeft, this.scrollEl.scrollTop)
  }

  setPendingScroll(pos: GanttScrollPosition): void {
    this.pendingScroll = pos
  }

  updateScope(scope: ProjectScope, query?: TaskQuery): void {
    this.scope = scope
    if (query) this.query = query
    this.refresh()
  }

  refresh(): void {
    if (this.scrollEl && this.leftBodyEl && this.leftRowsEl && this.headerStickyEl && this.svgContainerEl && this.cfg) {
      const prevScrollLeft = this.scrollEl.scrollLeft
      const prevScrollTop = this.scrollEl.scrollTop
      const prevStartDate = this.cfg.startDate
      const prevDayWidth = this.cfg.dayWidth
      const pos = this.getScrollPosition()

      const activeTasks = this.getVisibleTasks()
      this.criticalIds = this.criticalPath ? computeCriticalPath(activeTasks) : new Set()
      this.collapsedIds = collapsedTaskIds(this.plugin.settings, this.scope.projects)
      this.buildVisualRows(activeTasks)
      const visibleIdSet = new Set(this.flatTasks.map((f) => f.task.id))
      for (const id of this.selectedTaskIds) {
        if (!visibleIdSet.has(id)) this.selectedTaskIds.delete(id)
      }
      this.cfg = buildTimelineConfig(activeTasks, this.granularity, {
        zoom: this.zoom,
        isHidden: nonWorkingDay(this.nonWorkingDays, this.plugin.settings.holidays),
        minWidth: Math.max(400, this.container.clientWidth - this.labelWidth)
      })

      this.renderLeftHeader(activeTasks)
      this.leftRowsEl.empty()
      this.renderLeftLabels(this.leftRowsEl, activeTasks)
      this.redrawTimelineSvg(activeTasks)
      this.renderBulkActionBar()

      const nextScrollLeft =
        this.cfg.startDate.equals(prevStartDate) && this.cfg.dayWidth === prevDayWidth
          ? prevScrollLeft
          : resolveScrollLeft(this.cfg, pos)
      this.scrollEl.scrollLeft = Math.max(0, nextScrollLeft)
      this.scrollEl.scrollTop = prevScrollTop
      this.leftBodyEl.scrollTop = this.scrollEl.scrollTop
      this.syncSpacerFn?.()
      this.syncMinimapLensFn?.()
      return
    }
    if (this.scrollEl && this.cfg) {
      this.pendingScroll = this.getScrollPosition()
    }
    this.render()
  }

  render(): void {
    this.clearTimelineCleanup()
    this.clearShellCleanup()
    cancelLink(this.link)
    this.container.empty()
    this.container.addClass('pm-gantt-view')
    this.bulkBarEl = null

    const activeTasks = this.getVisibleTasks()
    this.criticalIds = this.criticalPath ? computeCriticalPath(activeTasks) : new Set()
    this.collapsedIds = collapsedTaskIds(this.plugin.settings, this.scope.projects)
    this.buildVisualRows(activeTasks)
    // Prune multi-selection entries that are no longer visible or deleted
    const visibleIdSet = new Set(this.flatTasks.map((f) => f.task.id))
    for (const id of this.selectedTaskIds) {
      if (!visibleIdSet.has(id)) this.selectedTaskIds.delete(id)
    }
    this.cfg = buildTimelineConfig(activeTasks, this.granularity, {
      zoom: this.zoom,
      isHidden: nonWorkingDay(this.nonWorkingDays, this.plugin.settings.holidays),
      minWidth: Math.max(400, this.container.clientWidth - this.labelWidth)
    })

    this.renderGantt(activeTasks)
    this.renderBulkActionBar()
  }

  private buildVisualRows(activeTasks: Task[]): void {
    const rows: VisualRow[] = []
    const flat: FlatTask[] = []
    const indexMap = new Map<string, number>()
    const priorities = this.scope.config.priorities
    const sortedRoot = sortTasksTree(activeTasks, this.sortBy, priorities)

    const walk = (tasks: Task[], project: Project, depth: number, parentId: string | null) => {
      for (const task of tasks) {
        const idx = rows.length
        rows.push({ kind: 'task', task, depth, project })
        flat.push({ task, depth, visible: true, parentId })
        indexMap.set(task.id, idx)
        if (!this.collapsedIds.has(task.id) && task.subtasks.length) {
          walk(task.subtasks, project, depth + 1, task.id)
        }
      }
    }

    if (this.groupBy !== 'none') {
      const flatPool = flattenTasks(sortedRoot).map((f) => f.task)
      const pushLane = (key: string, label: string, color: string, laneTasks: Task[], overlapCount?: number) => {
        if (!laneTasks.length) return
        rows.push({ kind: 'group', key, label, color, count: laneTasks.length, overlapCount })
        if (this.collapsedGroups.has(key)) return
        for (const task of laneTasks) {
          const proj = this.scope.projectOf(task.id) ?? this.scope.primary ?? this.scope.projects[0]
          if (!proj) continue
          const idx = rows.length
          rows.push({ kind: 'task', task, depth: 0, project: proj })
          flat.push({ task, depth: 0, visible: true, parentId: null })
          if (!indexMap.has(task.id)) indexMap.set(task.id, idx)
        }
      }

      if (this.groupBy === 'assignee') {
        const keyer = personKeyer(this.plugin.app)
        const buckets = new Map<string, { label: string; raw: string; tasks: Task[] }>()
        const unassigned: Task[] = []
        for (const task of flatPool) {
          if (!task.assignees.length) {
            unassigned.push(task)
            continue
          }
          for (const raw of task.assignees) {
            const k = keyer(raw)
            let bucket = buckets.get(k)
            if (!bucket) {
              bucket = { label: displayName(raw), raw, tasks: [] }
              buckets.set(k, bucket)
            }
            if (!bucket.tasks.some((t0) => t0.id === task.id)) bucket.tasks.push(task)
          }
        }
        const completeIds = new Set(this.scope.config.statuses.filter((s) => s.complete).map((s) => s.id))
        const sortedKeys = [...buckets.keys()].sort((a, b) =>
          (buckets.get(a)?.label ?? a).localeCompare(buckets.get(b)?.label ?? b)
        )
        for (const k of sortedKeys) {
          const b = buckets.get(k)
          if (!b) continue
          const firstProjPath = this.scope.projectOf(b.tasks[0].id)?.filePath ?? ''
          const color = personColor(this.plugin.app, b.raw, firstProjPath) ?? 'var(--interactive-accent)'
          const overlaps = countAssigneeOverlaps(b.tasks, completeIds)
          pushLane(`assignee:${k}`, b.label, color, b.tasks, overlaps > 0 ? overlaps : undefined)
        }
        pushLane('assignee:__none__', t('gantt.groupUnassigned'), 'var(--text-muted)', unassigned)
      } else if (this.groupBy === 'status') {
        const statuses = this.scope.config.statuses
        const byStatus = new Map<string, Task[]>()
        for (const task of flatPool) {
          const list = byStatus.get(task.status) ?? []
          list.push(task)
          byStatus.set(task.status, list)
        }
        for (const st of statuses) {
          pushLane(`status:${st.id}`, st.label, st.color, byStatus.get(st.id) ?? [])
          byStatus.delete(st.id)
        }
        for (const [id, list] of byStatus) {
          pushLane(`status:${id}`, id, 'var(--interactive-accent)', list)
        }
      } else if (this.groupBy === 'priority') {
        const prios = this.scope.config.priorities
        const byPrio = new Map<string, Task[]>()
        for (const task of flatPool) {
          const list = byPrio.get(task.priority) ?? []
          list.push(task)
          byPrio.set(task.priority, list)
        }
        for (const pr of prios) {
          pushLane(`prio:${pr.id}`, pr.label, pr.color, byPrio.get(pr.id) ?? [])
          byPrio.delete(pr.id)
        }
        for (const [id, list] of byPrio) {
          pushLane(`prio:${id}`, id, 'var(--text-muted)', list)
        }
      }
    } else if (this.scope.isMulti) {
      const ctx = this.scope.filterContext(personKeyer(this.plugin.app))
      const hasFilter = this.query.filter.conditions.length > 0
      for (const project of this.scope.projects) {
        const filtered = sortTasksTree(applyTaskFilterPromote(project.tasks, this.query, ctx), this.sortBy, priorities)
        if (hasFilter && !filtered.length) continue
        const count = flattenTasks(filtered).length
        rows.push({
          kind: 'group',
          key: `proj:${project.filePath}`,
          label: project.title,
          color: project.color,
          count,
          project
        })
        if (!this.collapsedGroups.has(`proj:${project.filePath}`)) {
          walk(filtered, project, 0, null)
        }
      }
    } else if (this.scope.primary) {
      walk(sortedRoot, this.scope.primary, 0, null)
    }

    this.visualRows = rows
    this.flatTasks = flat
    this.rowIndexMap = indexMap
  }

  private renderGantt(activeTasks: Task[]): void {
    const wrapper = this.container.createDiv('pm-gantt-wrapper')

    const leftPanel = wrapper.createDiv('pm-gantt-left')
    leftPanel.style.width = `${this.labelWidth}px`
    leftPanel.style.minWidth = `${this.labelWidth}px`
    const leftHeader = leftPanel.createDiv('pm-gantt-left-header')
    leftHeader.style.height = `${HEADER_HEIGHT}px`
    this.leftHeaderEl = leftHeader
    this.renderLeftHeader(activeTasks)
    const leftBody = leftPanel.createDiv('pm-gantt-left-body')
    this.leftBodyEl = leftBody
    const leftRows = leftBody.createDiv('pm-gantt-left-rows')
    this.leftRowsEl = leftRows

    const resizeHandle = wrapper.createDiv('pm-gantt-resize-handle')
    let resizing = false
    let startX = 0
    let startWidth = 0
    resizeHandle.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault()
      resizing = true
      startX = e.clientX
      startWidth = this.labelWidth
      activeDocument.body.addClass('pm-resize-active')
    })
    const onMouseMove = (e: MouseEvent) => {
      if (!resizing) return
      const newWidth = Math.max(160, Math.min(600, startWidth + (e.clientX - startX)))
      this.labelWidth = newWidth
      leftPanel.style.width = `${newWidth}px`
      leftPanel.style.minWidth = `${newWidth}px`
    }
    const onMouseUp = () => {
      if (!resizing) return
      resizing = false
      activeDocument.body.removeClass('pm-resize-active')
    }
    activeDocument.addEventListener('mousemove', onMouseMove)
    activeDocument.addEventListener('mouseup', onMouseUp)
    this.shellCleanupFns.push(() => {
      activeDocument.removeEventListener('mousemove', onMouseMove)
      activeDocument.removeEventListener('mouseup', onMouseUp)
    })

    const rightPanel = wrapper.createDiv('pm-gantt-right')
    this.scrollEl = rightPanel
    rightPanel.addEventListener('wheel', (e) => this.handleZoomWheel(e), { passive: false })

    const headerSticky = rightPanel.createDiv('pm-gantt-header-sticky')
    this.headerStickyEl = headerSticky

    const svgContainer = rightPanel.createDiv('pm-gantt-svg-container')
    this.svgContainerEl = svgContainer

    const undo = () => {
      if (this.drag.isDragging) return
      void this.plugin.undoLastAction()
      return false
    }
    const redo = () => {
      if (this.drag.isDragging) return
      void this.plugin.redoLastAction()
      return false
    }
    const isTypingTarget = (): boolean => {
      const el = activeDocument.activeElement
      return (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      )
    }

    // Space + drag (and middle-mouse drag) canvas panning across the timeline
    let pointerInside = false
    let spaceHeld = false
    let panning = false
    let panStartX = 0
    let panStartY = 0
    let panScrollLeft = 0
    let panScrollTop = 0

    const onEnter = () => {
      pointerInside = true
    }
    const onLeave = () => {
      pointerInside = false
    }
    wrapper.addEventListener('mouseenter', onEnter)
    wrapper.addEventListener('mouseleave', onLeave)

    const isCanvasActive = (): boolean => {
      if (!this.container.isShown() || isTypingTarget()) return false
      if (pointerInside || this.container.contains(activeDocument.activeElement)) return true
      return Boolean(this.plugin.app.workspace.getMostRecentLeaf()?.view.containerEl.contains(this.container))
    }

    const endPan = () => {
      if (panning) {
        panning = false
        rightPanel.removeClass('pm-gantt-right--panning')
      }
    }
    const clearSpacePan = () => {
      if (spaceHeld) {
        spaceHeld = false
        rightPanel.removeClass('pm-gantt-right--pan-ready')
      }
      endPan()
    }

    const onPanKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey) return
      if (!isCanvasActive()) return
      e.preventDefault()
      if (!spaceHeld) {
        spaceHeld = true
        rightPanel.addClass('pm-gantt-right--pan-ready')
      }
    }
    const onPanKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') clearSpacePan()
    }
    const onPanMouseDown = (e: MouseEvent) => {
      const middleClick = e.button === 1
      const spaceClick = e.button === 0 && spaceHeld
      if (!middleClick && !spaceClick) return
      e.preventDefault()
      e.stopPropagation()
      panning = true
      panStartX = e.clientX
      panStartY = e.clientY
      panScrollLeft = rightPanel.scrollLeft
      panScrollTop = rightPanel.scrollTop
      rightPanel.addClass('pm-gantt-right--panning')
    }
    const onPanMouseMove = (e: MouseEvent) => {
      if (!panning) return
      rightPanel.scrollLeft = panScrollLeft - (e.clientX - panStartX)
      rightPanel.scrollTop = panScrollTop - (e.clientY - panStartY)
    }

    activeWindow.addEventListener('keydown', onPanKeyDown)
    activeWindow.addEventListener('keyup', onPanKeyUp)
    activeWindow.addEventListener('blur', clearSpacePan)
    activeWindow.addEventListener('mousemove', onPanMouseMove)
    activeWindow.addEventListener('mouseup', endPan)
    rightPanel.addEventListener('mousedown', onPanMouseDown, { capture: true })

    this.shellCleanupFns.push(() => {
      wrapper.removeEventListener('mouseenter', onEnter)
      wrapper.removeEventListener('mouseleave', onLeave)
      activeWindow.removeEventListener('keydown', onPanKeyDown)
      activeWindow.removeEventListener('keyup', onPanKeyUp)
      activeWindow.removeEventListener('blur', clearSpacePan)
      activeWindow.removeEventListener('mousemove', onPanMouseMove)
      activeWindow.removeEventListener('mouseup', endPan)
      rightPanel.removeEventListener('mousedown', onPanMouseDown, { capture: true })
    })
    const moveSelection = (delta: number): boolean => {
      if (isTypingTarget() || !this.flatTasks.length) return true
      const curIdx = this.selectedTaskId ? this.flatTasks.findIndex((f) => f.task.id === this.selectedTaskId) : -1
      const nextIdx =
        curIdx === -1
          ? delta > 0
            ? 0
            : this.flatTasks.length - 1
          : Math.max(0, Math.min(this.flatTasks.length - 1, curIdx + delta))
      const next = this.flatTasks[nextIdx]
      if (!next) return false
      const proj = this.scope.projectOf(next.task.id)
      if (!proj) return false
      this.onSelectTask(proj, next.task)
      this.scrollToTask(next.task)
      return false
    }
    const indentSelection = (outdent: boolean): boolean => {
      if (isTypingTarget() || !this.selectedTaskId) return true
      const project = this.scope.projectOf(this.selectedTaskId)
      const task = this.scope.taskById(this.selectedTaskId)
      if (!project || !task) return true
      const taskId = task.id
      const oldParentId = findParentId(project, taskId)
      if (outdent) {
        if (!oldParentId) return false
        const grandParentId = findParentId(project, oldParentId)
        void safeAsync(async () => {
          await this.plugin.store.moveTask(project, taskId, grandParentId)
          this.plugin.pushUndo({
            label: task.title,
            undo: async () => {
              await this.plugin.store.moveTask(project, taskId, oldParentId)
              await this.onRefresh()
            },
            redo: async () => {
              await this.plugin.store.moveTask(project, taskId, grandParentId)
              await this.onRefresh()
            }
          })
          await this.onRefresh()
        })()
        return false
      }
      const siblings = oldParentId ? (findTaskById(project, oldParentId)?.subtasks ?? []) : project.tasks
      const idx = siblings.findIndex((s) => s.id === taskId)
      if (idx <= 0) return false
      const newParent = siblings[idx - 1]
      void safeAsync(async () => {
        const collapsed = this.plugin.settings.collapsedTasks[project.filePath] ?? []
        if (collapsed.includes(newParent.id)) {
          this.plugin.settings.collapsedTasks[project.filePath] = collapsed.filter((id) => id !== newParent.id)
          await this.plugin.saveSettings()
        }
        await this.plugin.store.moveTask(project, taskId, newParent.id)
        this.plugin.pushUndo({
          label: task.title,
          undo: async () => {
            await this.plugin.store.moveTask(project, taskId, oldParentId)
            await this.onRefresh()
          },
          redo: async () => {
            await this.plugin.store.moveTask(project, taskId, newParent.id)
            await this.onRefresh()
          }
        })
        await this.onRefresh()
      })()
      return false
    }

    const minimapHost = wrapper.createDiv('pm-gantt-minimap-host')
    minimapHost.style.setProperty('--pm-left-w', `${this.labelWidth}px`)
    this.minimapWrapEl = minimapHost
    this.renderMinimap()

    const keyHandlers = [
      this.keyScope.register([], 'Escape', () => {
        if (this.link.active) {
          cancelLink(this.link)
        } else if (this.impactSeedId) {
          this.setImpactFocus(null)
        } else if (this.selectedTaskIds.size > 0) {
          this.clearMultiSelect()
        } else {
          this.onCloseInspector()
        }
      }),
      this.keyScope.register([], 'ArrowDown', () => moveSelection(1)),
      this.keyScope.register([], 'ArrowUp', () => moveSelection(-1)),
      this.keyScope.register([], 'Tab', () => indentSelection(false)),
      this.keyScope.register(['Shift'], 'Tab', () => indentSelection(true)),
      this.keyScope.register([], 'Enter', () => {
        if (isTypingTarget() || !this.selectedTaskId) return true
        const project = this.scope.projectOf(this.selectedTaskId)
        const task = this.scope.taskById(this.selectedTaskId)
        if (!project || !task) return true
        this.onSelectTask(project, task)
        this.scrollToTask(task)
        return false
      }),
      this.keyScope.register([], 'n', () => {
        if (isTypingTarget()) return true
        this.focusQuickAdd()
        return false
      }),
      this.keyScope.register([], 't', () => {
        if (isTypingTarget()) return true
        this.scrollToToday()
        return false
      }),
      this.keyScope.register(['Mod'], 'z', undo),
      this.keyScope.register(['Mod', 'Shift'], 'z', redo),
      this.keyScope.register(['Mod'], 'y', redo)
    ]
    this.shellCleanupFns.push(() => {
      for (const handler of keyHandlers) this.keyScope.unregister(handler)
    })

    this.renderLeftLabels(leftRows, activeTasks)
    this.redrawTimelineSvg(activeTasks)

    const onLeftWheel = (e: WheelEvent) => {
      rightPanel.scrollTop += e.deltaY
      rightPanel.scrollLeft += e.deltaX
      e.preventDefault()
    }
    leftPanel.addEventListener('wheel', onLeftWheel, { passive: false })
    this.shellCleanupFns.push(() => leftPanel.removeEventListener('wheel', onLeftWheel))

    // Always-ready inline quick-add input (works in both single-project and All-projects scope)
    const addRow = leftBody.createDiv('pm-gantt-label-row pm-gantt-quick-add-row')
    addRow.style.height = `${ROW_HEIGHT}px`

    // Allow dropping a dragged subtask onto the quick-add row or header to promote it to root level
    const attachPromoteDrop = (targetEl: HTMLElement) => {
      targetEl.addEventListener('dragover', (e: DragEvent) => {
        const draggedId = getActiveDraggedTaskId()
        if (!draggedId) return
        const owner = this.scope.projectOf(draggedId)
        if (!owner || !findParentId(owner, draggedId)) return
        e.preventDefault()
        targetEl.addClass('pm-gantt-drop-root-active')
      })
      targetEl.addEventListener('dragleave', () => {
        targetEl.removeClass('pm-gantt-drop-root-active')
      })
      targetEl.addEventListener(
        'drop',
        safeAsync(async (e: DragEvent) => {
          targetEl.removeClass('pm-gantt-drop-root-active')
          const draggedId = e.dataTransfer?.getData('text/plain') || getActiveDraggedTaskId()
          clearActiveDraggedTaskId()
          if (!draggedId) return
          const owner = this.scope.projectOf(draggedId)
          if (!owner || !findParentId(owner, draggedId)) return
          e.preventDefault()
          const draggedTask = findTaskById(owner, draggedId)
          await this.plugin.store.moveTask(owner, draggedId, null)
          if (draggedTask) new Notice(t('gantt.movedToRoot', { task: draggedTask.title }))
          await this.onRefresh()
        })
      )
    }
    attachPromoteDrop(addRow)
    attachPromoteDrop(leftHeader)
    const plusIcon = addRow.createSpan('pm-gantt-quick-add-icon')
    setIcon(plusIcon, 'plus')

    let projSelect: HTMLSelectElement | null = null
    if (this.scope.isMulti && this.scope.projects.length) {
      projSelect = addRow.createEl('select', { cls: 'pm-gantt-quick-add-proj' })
      for (const proj of this.scope.projects) {
        projSelect.createEl('option', { value: proj.filePath, text: proj.title })
      }
    }

    const input = addRow.createEl('input', {
      type: 'text',
      cls: 'pm-gantt-quick-add-input',
      placeholder: t('studio.addTaskPlaceholder')
    })
    this.quickAddInput = input
    input.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const title = input.value.trim()
        const targetProject =
          (projSelect ? this.scope.projects.find((p) => p.filePath === projSelect.value) : null) ??
          this.scope.primary ??
          this.scope.projects[0] ??
          null
        if (!title || !targetProject) return
        input.value = ''
        const start = today().toString()
        const due = addDays(start, 2)
        const task = makeTask({
          title,
          start,
          due
        })
        await this.plugin.store.insertTask(targetProject, task, null)
        await this.onRefresh()
      })
    )

    const leftSpacer = leftBody.createDiv()
    leftSpacer.addClass('pm-no-shrink')
    const syncSpacer = () => {
      const hScrollbarH = rightPanel.offsetHeight - rightPanel.clientHeight
      leftSpacer.style.height = `${hScrollbarH}px`
    }
    this.syncSpacerFn = syncSpacer

    rightPanel.addEventListener('scroll', () => {
      syncSpacer()
      leftBody.scrollTop = rightPanel.scrollTop
      this.syncMinimapLensFn?.()
    })

    syncSpacer()
    if (this.pendingScroll) {
      this.scrollEl.scrollTop = this.pendingScroll.top
      this.scrollEl.scrollLeft = resolveScrollLeft(this.cfg, this.pendingScroll)
      leftBody.scrollTop = this.scrollEl.scrollTop
      this.syncMinimapLensFn?.()
      this.pendingScroll = null
    } else {
      this.scrollToToday()
    }
  }

  private renderLeftHeader(activeTasks: Task[]): void {
    const leftHeader = this.leftHeaderEl
    if (!leftHeader) return
    leftHeader.empty()
    leftHeader.createSpan({ text: t('columns.task'), cls: 'pm-gantt-left-header-label' })
    const parentTasks = flattenTasks(activeTasks).filter((f) => f.task.subtasks.length > 0)
    if (parentTasks.length) {
      const allCollapsed = parentTasks.every((f) => this.collapsedIds.has(f.task.id))
      const collapseBtn = leftHeader.createEl('button', {
        cls: 'clickable-icon pm-gantt-collapse-all-btn',
        attr: {
          type: 'button',
          title: t('studio.expandCollapseAll'),
          'aria-label': t('studio.expandCollapseAll')
        }
      })
      setIcon(collapseBtn, allCollapsed ? 'chevrons-up-down' : 'chevrons-down-up')
      collapseBtn.addEventListener(
        'click',
        safeAsync(async () => {
          setAllCollapsed(this.plugin.settings, this.scope.projects, !allCollapsed)
          await this.plugin.saveSettings()
          this.refresh()
        })
      )
    }
  }

  private renderLeftLabels(leftBody: HTMLElement, _activeTasks: Task[]): void {
    const labelCtx = {
      plugin: this.plugin,
      scope: this.scope,
      statuses: this.scope.config.statuses,
      priorities: this.scope.config.priorities,
      priorityIcons: this.scope.config.priorityIcons,
      collapsedIds: this.collapsedIds,
      hasHierarchy: this.flatTasks.some((f) => f.depth > 0 || f.task.subtasks.length > 0),
      selectedTaskId: this.selectedTaskId,
      selectedTaskIds: this.selectedTaskIds,
      impactIds: this.impactIds,
      onSelectTask: this.onSelectTask,
      onToggleMultiSelect: (project: Project, task: Task, shiftKey: boolean) =>
        this.toggleMultiSelect(project, task, shiftKey),
      onHoverTask: (id: string | null, altKey = false) => this.setHoveredTaskId(id, altKey),
      onFocusImpact: (id: string | null) => this.setImpactFocus(id),
      onRefresh: this.onRefresh
    }
    this.visualRows.forEach((row, rowIndex) => {
      if (row.kind === 'group') {
        const header = leftBody.createDiv('pm-gantt-group-header')
        header.style.height = `${ROW_HEIGHT}px`
        header.style.setProperty('--pm-group-color', row.color)
        const collapsed = this.collapsedGroups.has(row.key)
        const chev = header.createSpan('pm-gantt-group-chev')
        setIcon(chev, collapsed ? 'chevron-right' : 'chevron-down')
        header.createSpan('pm-gantt-group-dot')
        header.createSpan({ text: row.label, cls: 'pm-gantt-group-title' })
        if (row.overlapCount && row.overlapCount > 0) {
          header.createSpan({ text: tn('gantt.overlapBadge', row.overlapCount), cls: 'pm-gantt-group-overlap' })
        }
        header.createSpan({ text: tn('gantt.groupTasksCount', row.count), cls: 'pm-gantt-group-count' })
        header.addEventListener('click', () => {
          if (collapsed) this.collapsedGroups.delete(row.key)
          else this.collapsedGroups.add(row.key)
          this.refresh()
        })
        return
      }
      renderTaskLabel(leftBody, row.task, row.depth, rowIndex, labelCtx)
    })
  }

  private redrawTimelineSvg(_activeTasks: Task[]): void {
    if (!this.headerStickyEl || !this.svgContainerEl) return
    this.clearTimelineCleanup()
    cancelLink(this.link)

    const totalRows = this.visualRows.length
    const svgHeight = HEADER_HEIGHT + (totalRows + 1) * ROW_HEIGHT

    const nextHeaderSvg = svgEl('svg', {
      width: this.cfg.totalWidth,
      height: HEADER_HEIGHT,
      class: 'pm-gantt-header-svg'
    })
    const nextSvg = svgEl('svg', {
      width: this.cfg.totalWidth,
      height: svgHeight,
      class: 'pm-gantt-svg'
    })

    this.headerSvgEl = nextHeaderSvg
    this.svgEl = nextSvg

    const ctx = this.makeRendererContext()
    renderTimelineHeader(ctx)
    const phases = this.scope.projects.flatMap((p) => p.phases ?? [])
    drawPhaseBands(ctx, phases, svgHeight)
    renderGridLines(ctx, totalRows)
    renderTodayLine(ctx, svgHeight)

    const barsGroup = svgEl('g', { class: 'pm-gantt-bars' })
    nextSvg.appendChild(barsGroup)
    this.visualRows.forEach((row, rowIndex) => {
      if (row.kind === 'group') {
        barsGroup.appendChild(
          svgEl('rect', {
            x: 0,
            y: HEADER_HEIGHT + rowIndex * ROW_HEIGHT,
            width: this.cfg.totalWidth,
            height: ROW_HEIGHT,
            class: 'pm-gantt-group-band'
          })
        )
        if (row.project) {
          drawProjectRollupBar(barsGroup, ctx, row.project, this.plugin.store.configFor(row.project).statuses, rowIndex)
        }
        return
      }
      renderTaskBar(barsGroup, row.task, rowIndex, row.depth, ctx)
    })

    renderDependencyArrows(ctx)
    renderMilestoneLabels(ctx)

    this.headerStickyEl.style.width = `${this.cfg.totalWidth}px`
    this.headerStickyEl.style.height = `${HEADER_HEIGHT}px`
    this.headerStickyEl.replaceChildren(nextHeaderSvg)

    this.svgContainerEl.toggleClass('pm-gantt--critical-mode', this.criticalPath)
    this.svgContainerEl.style.width = `${this.cfg.totalWidth}px`
    this.svgContainerEl.style.marginTop = `-${HEADER_HEIGHT}px`
    this.svgContainerEl.replaceChildren(nextSvg)
    this.applyImpactClasses(this.impactIds)
    this.renderMinimap()
  }

  private renderMinimap(): void {
    if (!this.minimapWrapEl || !this.cfg || !this.scrollEl) return
    this.minimapWrapEl.empty()
    const totalW = Math.max(1, this.cfg.totalWidth)
    const miniW = 200
    const miniH = 38
    const scaleX = miniW / totalW

    const card = this.minimapWrapEl.createDiv({
      cls: 'pm-gantt-minimap',
      attr: { title: t('gantt.minimapTitle') }
    })
    const miniSvg = svgEl('svg', { width: miniW, height: miniH, class: 'pm-gantt-minimap-svg' })
    card.appendChild(miniSvg)

    const taskRows = this.visualRows.filter((r): r is Extract<VisualRow, { kind: 'task' }> => r.kind === 'task')
    const rowH = Math.max(2, Math.min(4, (miniH - 6) / Math.max(1, taskRows.length)))
    taskRows.forEach((row, idx) => {
      const s = parsePlainDate(row.task.start) ?? parsePlainDate(row.task.due)
      const d = parsePlainDate(row.task.due) ?? s
      if (!s || !d) return
      const x = Math.max(0, dateToX(this.cfg, s) * scaleX)
      const w = Math.max(3, (dateToX(this.cfg, d.add({ days: 1 })) - dateToX(this.cfg, s)) * scaleX)
      const y = 3 + (idx * (miniH - 6)) / Math.max(1, taskRows.length)
      miniSvg.appendChild(
        svgEl('rect', {
          x,
          y,
          width: w,
          height: rowH,
          rx: 1,
          fill: row.project.color || 'var(--interactive-accent)',
          opacity: 0.65
        })
      )
    })

    const lens = svgEl('rect', {
      x: 0,
      y: 1,
      width: 24,
      height: miniH - 2,
      rx: 3,
      class: 'pm-gantt-minimap-lens'
    })
    miniSvg.appendChild(lens)

    const syncLens = () => {
      const viewW = Math.max(40, this.scrollEl.clientWidth)
      const lw = Math.max(14, Math.min(miniW, viewW * scaleX))
      const lx = Math.max(0, Math.min(miniW - lw, this.scrollEl.scrollLeft * scaleX))
      lens.setAttribute('x', String(lx))
      lens.setAttribute('width', String(lw))
    }
    this.syncMinimapLensFn = syncLens
    syncLens()

    const scrub = (clientX: number) => {
      const rect = miniSvg.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)))
      this.scrollEl.scrollLeft = Math.max(0, ratio * totalW - this.scrollEl.clientWidth / 2)
      syncLens()
    }
    miniSvg.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      scrub(e.clientX)
      const onMove = (ev: MouseEvent) => scrub(ev.clientX)
      const onUp = () => {
        activeDocument.removeEventListener('mousemove', onMove)
        activeDocument.removeEventListener('mouseup', onUp)
      }
      activeDocument.addEventListener('mousemove', onMove)
      activeDocument.addEventListener('mouseup', onUp)
    })
  }

  private toggleMultiSelect(_project: Project, task: Task, shiftKey: boolean): void {
    if (shiftKey && this.lastSelectedTaskId) {
      const a = this.flatTasks.findIndex((f) => f.task.id === this.lastSelectedTaskId)
      const b = this.flatTasks.findIndex((f) => f.task.id === task.id)
      if (a !== -1 && b !== -1) {
        const [lo, hi] = a <= b ? [a, b] : [b, a]
        for (let i = lo; i <= hi; i++) this.selectedTaskIds.add(this.flatTasks[i].task.id)
      }
    } else if (this.selectedTaskIds.has(task.id)) {
      this.selectedTaskIds.delete(task.id)
    } else {
      this.selectedTaskIds.add(task.id)
      this.lastSelectedTaskId = task.id
    }
    this.syncMultiSelectRows()
    this.renderBulkActionBar()
  }

  private clearMultiSelect(): void {
    if (!this.selectedTaskIds.size) return
    this.selectedTaskIds.clear()
    this.syncMultiSelectRows()
    this.renderBulkActionBar()
  }

  private syncMultiSelectRows(): void {
    if (!this.leftBodyEl) return
    this.leftBodyEl.querySelectorAll<HTMLElement>('.pm-gantt-label-row').forEach((row) => {
      const id = row.dataset.taskId
      row.classList.toggle('pm-gantt-label-row--multi', Boolean(id && this.selectedTaskIds.has(id)))
    })
  }

  private renderBulkActionBar(): void {
    this.bulkBarEl?.remove()
    this.bulkBarEl = null
    if (!this.selectedTaskIds.size) return

    const ids = [...this.selectedTaskIds]
    const bar = this.container.createDiv('pm-studio-bulk-bar')
    this.bulkBarEl = bar
    bar.createSpan({ text: tn('gantt.bulkSelected', ids.length), cls: 'pm-studio-bulk-count' })

    const groupByProject = () => {
      const map = new Map<Project, string[]>()
      for (const id of ids) {
        const proj = this.scope.projectOf(id)
        if (!proj) continue
        const list = map.get(proj) ?? []
        list.push(id)
        map.set(proj, list)
      }
      return map
    }

    const shiftDays = (days: number) =>
      safeAsync(async () => {
        const grouped = groupByProject()
        const prevDates = new Map<string, { project: Project; start: string; due: string }>()
        for (const [proj, taskIds] of grouped) {
          for (const id of taskIds) {
            const task = findTaskById(proj, id)
            if (task) prevDates.set(id, { project: proj, start: task.start, due: task.due })
          }
          await this.plugin.store.updateTasks(proj, taskIds, (task) => ({
            ...(task.start ? { start: addDays(task.start, days) } : {}),
            ...(task.due ? { due: addDays(task.due, days) } : {})
          }))
        }
        this.plugin.pushUndo({
          label: tn('gantt.bulkSelected', ids.length),
          undo: async () => {
            for (const [id, prev] of prevDates) {
              await this.plugin.store.updateTask(prev.project, id, { start: prev.start, due: prev.due })
            }
            await this.onRefresh()
          },
          redo: async () => {
            for (const [proj, taskIds] of grouped) {
              await this.plugin.store.updateTasks(proj, taskIds, (task) => ({
                ...(task.start ? { start: addDays(task.start, days) } : {}),
                ...(task.due ? { due: addDays(task.due, days) } : {})
              }))
            }
            await this.onRefresh()
          }
        })
        new Notice(tn('gantt.bulkUpdated', ids.length))
        await this.onRefresh()
      })

    for (const [labelKey, days] of [
      ['gantt.bulkShift1d', 1],
      ['gantt.bulkShift3d', 3],
      ['gantt.bulkShift1w', 7]
    ] as const) {
      const btn = bar.createEl('button', {
        text: t(labelKey),
        cls: 'pm-studio-bulk-btn',
        attr: { type: 'button' }
      })
      btn.addEventListener('click', shiftDays(days))
    }

    const doneBtn = bar.createEl('button', {
      text: t('gantt.bulkDone'),
      cls: 'pm-studio-bulk-btn pm-studio-bulk-btn--primary',
      attr: { type: 'button' }
    })
    doneBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const grouped = groupByProject()
        const prevStates = new Map<string, { project: Project; status: string; progress: number }>()
        for (const [proj, taskIds] of grouped) {
          for (const id of taskIds) {
            const task = findTaskById(proj, id)
            if (!task) continue
            prevStates.set(id, { project: proj, status: task.status, progress: task.progress })
            const doneStatus = this.scope.configOf(id).statuses.find((s) => s.complete)?.id ?? 'done'
            await this.plugin.store.updateTask(proj, id, { status: doneStatus, progress: 100 })
          }
        }
        this.plugin.pushUndo({
          label: `${t('gantt.bulkDone')} (${ids.length})`,
          undo: async () => {
            for (const [id, prev] of prevStates) {
              await this.plugin.store.updateTask(prev.project, id, { status: prev.status, progress: prev.progress })
            }
            await this.onRefresh()
          },
          redo: async () => {
            for (const [id, prev] of prevStates) {
              const doneStatus = this.scope.configOf(id).statuses.find((s) => s.complete)?.id ?? 'done'
              await this.plugin.store.updateTask(prev.project, id, { status: doneStatus, progress: 100 })
            }
            await this.onRefresh()
          }
        })
        new Notice(tn('gantt.bulkUpdated', ids.length))
        this.clearMultiSelect()
        await this.onRefresh()
      })
    )

    const delBtn = bar.createEl('button', {
      text: t('gantt.bulkDelete'),
      cls: 'pm-studio-bulk-btn pm-studio-bulk-btn--danger',
      attr: { type: 'button' }
    })
    delBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const ok = await confirmDialog(this.plugin.app, tn('dialog.confirmBulkDelete', ids.length))
        if (!ok) return
        const grouped = groupByProject()
        for (const [proj, taskIds] of grouped) {
          await this.plugin.store.deleteTasks(proj, taskIds)
        }
        this.selectedTaskIds.clear()
        await this.onRefresh()
      })
    )

    const clearBtn = bar.createEl('button', {
      cls: 'clickable-icon pm-studio-bulk-clear',
      attr: { type: 'button', title: t('common.clear'), 'aria-label': t('common.clear') }
    })
    setIcon(clearBtn, 'x')
    clearBtn.addEventListener('click', () => this.clearMultiSelect())
  }

  private makeRendererContext(): RendererContext {
    return {
      svgEl: this.svgEl,
      headerSvgEl: this.headerSvgEl,
      cfg: this.cfg,
      weekLabel: this.plugin.settings.ganttWeekLabel,
      plugin: this.plugin,
      scope: this.scope,
      statuses: this.scope.config.statuses,
      labelFields: shownFields(this.fields, 'gantt', this.scope.fieldCatalog()).filter((id) => id !== 'title'),
      labelSource: {
        statuses: this.scope.config.statuses,
        priorities: this.scope.config.priorities,
        customFields: this.scope.customFields()
      },
      flatTasks: this.flatTasks,
      criticalIds: this.criticalIds,
      impactIds: this.impactIds,
      selectedTaskId: this.selectedTaskId,
      showBaseline: this.showBaseline,
      rowIndexMap: this.rowIndexMap,
      totalVisualRows: this.visualRows.length,
      drag: this.drag,
      link: this.link,
      onSelectTask: this.onSelectTask,
      onSelectAndScrollTask: (project: Project, task: Task) => {
        this.onSelectTask(project, task)
        this.scrollToTask(task)
      },
      onHoverTask: (id: string | null, altKey = false) => this.setHoveredTaskId(id, altKey),
      onFocusImpact: (id: string | null) => this.setImpactFocus(id),
      onRefresh: this.onRefresh,
      cleanupFns: this.cleanupFns
    }
  }

  private getVisibleTasks(): Task[] {
    return applyTaskFilterPromote(
      this.scope.tasks(),
      this.query,
      this.scope.filterContext(personKeyer(this.plugin.app))
    )
  }

  scrollToToday(): void {
    if (!this.scrollEl) return
    const x = dateToX(this.cfg, today())
    const center = x - this.scrollEl.clientWidth / 2
    this.scrollEl.scrollLeft = Math.max(0, center)
  }
}
