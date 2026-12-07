import { setIcon, type Scope } from 'obsidian'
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
  flattenTasks,
  applyTaskFilterPromote,
  makeTask,
  Temporal,
  today,
  t
} from '@ganttra/core'
import { personKeyer, type ProjectScope } from '#store'
import {
  safeAsync,
  svgEl,
  type TimelineCfg,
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
import type { SubView } from '../SubView'
import { collapsedTaskIds } from '../collapse'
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
  renderMilestoneLabels
} from './GanttRenderer'
import type { RendererContext } from './GanttRenderer'
import { renderTaskLabel } from './TaskLabelRenderer'

export class GanttView implements SubView {
  private scrollEl!: HTMLElement
  private svgEl!: SVGSVGElement
  private headerSvgEl!: SVGSVGElement
  private leftBodyEl!: HTMLElement
  private quickAddInput: HTMLInputElement | null = null
  private flatTasks: FlatTask[] = []
  /** Read from settings once per render pass. */
  private collapsedIds: ReadonlySet<string> = new Set()
  private cfg!: TimelineCfg
  private drag: DragState = makeDragState()
  private link: LinkState = makeLinkState()
  private labelWidth: number = LABEL_WIDTH
  private selectedTaskId: string | null = null
  private criticalPath = false
  private criticalIds: ReadonlySet<string> = new Set()

  getLabelWidth(): number {
    return this.labelWidth
  }
  setLabelWidth(w: number): void {
    this.labelWidth = w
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
  focusQuickAdd(): void {
    this.quickAddInput?.focus()
  }

  private cleanupFns: (() => void)[] = []
  private shellCleanupFns: (() => void)[] = []
  private headerStickyEl: HTMLElement | null = null
  private svgContainerEl: HTMLElement | null = null
  private syncSpacerFn: (() => void) | null = null
  private pendingScroll: { top: number; anchorDate: Temporal.PlainDate; offset?: number } | null = null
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
    this.syncSpacerFn = null
  }

  getScrollPosition(): { top: number; anchorDate: Temporal.PlainDate } {
    const top = this.scrollEl?.scrollTop ?? 0
    const anchorDate = this.scrollEl ? xToDate(this.cfg, this.scrollEl.scrollLeft) : today()
    return { top, anchorDate }
  }

  setPendingScroll(pos: { top: number; anchorDate: Temporal.PlainDate }): void {
    this.pendingScroll = pos
  }

  refresh(): void {
    this.pendingScroll = this.getScrollPosition()
    this.render()
  }

  render(): void {
    this.clearTimelineCleanup()
    this.clearShellCleanup()
    cancelLink(this.link)
    this.container.empty()
    this.container.addClass('pm-gantt-view')

    const activeTasks = this.getVisibleTasks()
    this.criticalIds = this.criticalPath ? computeCriticalPath(activeTasks) : new Set()
    this.collapsedIds = collapsedTaskIds(this.plugin.settings, this.scope.projects)
    this.flatTasks = flattenTasks(activeTasks, this.collapsedIds).filter((f) => f.visible || f.depth === 0)
    this.cfg = buildTimelineConfig(activeTasks, this.granularity, {
      zoom: this.zoom,
      isHidden: nonWorkingDay(this.nonWorkingDays, this.plugin.settings.holidays),
      minWidth: Math.max(400, this.container.clientWidth - this.labelWidth)
    })

    this.renderGantt(activeTasks)
  }

  private renderGantt(activeTasks: Task[]): void {
    const wrapper = this.container.createDiv('pm-gantt-wrapper')

    const leftPanel = wrapper.createDiv('pm-gantt-left')
    leftPanel.style.width = `${this.labelWidth}px`
    leftPanel.style.minWidth = `${this.labelWidth}px`
    const leftHeader = leftPanel.createDiv('pm-gantt-left-header')
    leftHeader.style.height = `${HEADER_HEIGHT}px`
    leftHeader.createSpan({ text: t('columns.task'), cls: 'pm-gantt-left-header-label' })
    const leftBody = leftPanel.createDiv('pm-gantt-left-body')
    this.leftBodyEl = leftBody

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
    const keyHandlers = [
      this.keyScope.register([], 'Escape', () => {
        if (this.link.active) cancelLink(this.link)
        else this.onCloseInspector()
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

    this.renderLeftLabels(leftBody, activeTasks)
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
    })

    syncSpacer()
    if (this.pendingScroll) {
      this.scrollEl.scrollTop = this.pendingScroll.top
      const { anchorDate, offset = 0 } = this.pendingScroll
      this.scrollEl.scrollLeft = Math.max(0, dateToX(this.cfg, anchorDate) - offset)
      this.pendingScroll = null
    } else {
      this.scrollToToday()
    }
  }

  private renderLeftLabels(leftBody: HTMLElement, activeTasks: Task[]): void {
    const labelCtx = {
      plugin: this.plugin,
      scope: this.scope,
      statuses: this.scope.config.statuses,
      collapsedIds: this.collapsedIds,
      hasHierarchy: this.flatTasks.some((f) => f.depth > 0 || f.task.subtasks.length > 0),
      selectedTaskId: this.selectedTaskId,
      onSelectTask: this.onSelectTask,
      onRefresh: this.onRefresh
    }
    let rowIndex = 0
    const walk = (tasks: Task[], depth: number) => {
      for (const task of tasks) {
        renderTaskLabel(leftBody, task, depth, rowIndex, labelCtx)
        rowIndex++
        if (!this.collapsedIds.has(task.id) && task.subtasks.length) {
          walk(task.subtasks, depth + 1)
        }
      }
    }
    walk(activeTasks, 0)
  }

  private redrawTimelineSvg(activeTasks: Task[]): void {
    if (!this.headerStickyEl || !this.svgContainerEl) return
    this.clearTimelineCleanup()
    cancelLink(this.link)

    const totalRows = this.flatTasks.filter((f) => f.visible || f.depth === 0).length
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
    renderGridLines(ctx, totalRows)
    renderTodayLine(ctx, svgHeight)

    const barsGroup = svgEl('g', { class: 'pm-gantt-bars' })
    nextSvg.appendChild(barsGroup)
    let rowIndex = 0
    const walkBars = (tasks: Task[], depth: number) => {
      for (const task of tasks) {
        renderTaskBar(barsGroup, task, rowIndex, depth, ctx)
        rowIndex++
        if (!this.collapsedIds.has(task.id) && task.subtasks.length) {
          walkBars(task.subtasks, depth + 1)
        }
      }
    }
    walkBars(activeTasks, 0)

    renderDependencyArrows(ctx)
    renderMilestoneLabels(ctx)

    this.headerStickyEl.style.width = `${this.cfg.totalWidth}px`
    this.headerStickyEl.style.height = `${HEADER_HEIGHT}px`
    this.headerStickyEl.replaceChildren(nextHeaderSvg)

    this.svgContainerEl.toggleClass('pm-gantt--critical-mode', this.criticalPath)
    this.svgContainerEl.style.width = `${this.cfg.totalWidth}px`
    this.svgContainerEl.style.marginTop = `-${HEADER_HEIGHT}px`
    this.svgContainerEl.replaceChildren(nextSvg)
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
      selectedTaskId: this.selectedTaskId,
      drag: this.drag,
      link: this.link,
      onSelectTask: this.onSelectTask,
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
