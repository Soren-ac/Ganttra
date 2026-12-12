import { ItemView, Menu, Notice, Scope, WorkspaceLeaf, setIcon } from 'obsidian'
import type PMPlugin from '#main'
import { GANTTRA_ICON_ID } from '#ui/brandIcon'
import { addTabPageItems, refreshTabTitle } from '#ui/tab'
import {
  type FilterCondition,
  type FilterState,
  type GanttGranularity,
  type NonWorkingDays,
  type Project,
  type SavedView,
  type TaskQuery,
  type ViewFields,
  collectAllAssignees,
  collectAllTags,
  displayName,
  dueUrgency,
  findTaskById,
  flattenTasks,
  isTerminalStatus,
  makeDefaultFilter,
  makeDefaultGroup,
  makeDefaultSort,
  makeId,
  t,
  tn,
  today
} from '@ganttra/core'
import { ProjectScope, personKeyer, resolveScopePaths, scopeKey, type ScopeSpec } from '#store'
import { createSampleProject } from '../store/sampleProject'
import { promptAndShiftProject } from '../store/shiftProject'
import { promptCreateProjectFromTemplate, saveProjectAsTemplate } from '../store/templates'
import { renderGlyph, resolveAdaptiveZoom, safeAsync, svgEl } from '@ganttra/ui'
import { openImportModal, openProjectCreate, promptText } from '#ui/ModalFactory'
import type { ExportViewState } from '../export/snapshot'
import { exportScopeAsIcs } from '../export/exportIcs'
import { copyProgressMarkdown, copyWeeklyReportMarkdown } from '../export/exportMarkdown'
import { copyMermaidGantt, exportGanttAsSvg } from '../export/exportMermaidSvg'
import { exportGanttAsPng } from '../export/exportPng'
import { exportViewAsHtml } from '../export/exportView'
import { formatGanttraCodeBlock } from './ganttBlockOptions'
import { type GanttGroupBy, type GanttSortBy, computeHealthStats, findConflictPatches } from './gantt/ganttPlanning'
import { type GanttScrollPosition, GanttView } from './gantt/GanttView'
import { TaskInspectorDrawer } from './gantt/TaskInspectorDrawer'
import { ProjectSettingsDrawer } from './gantt/ProjectSettingsDrawer'
import { ProjectDocsDrawer } from './gantt/ProjectDocsDrawer'

export const PM_PROJECT_VIEW_TYPE = 'ganttra-project'

interface ProjectViewState {
  scope?: ScopeSpec
  filePath?: string
  focusTaskId?: string
  openProjectSettings?: boolean
  [key: string]: unknown
}

type QuickFilterMode = 'all' | 'active' | 'done'

interface StudioFacetFilter {
  overdue: boolean
  milestonesOnly: boolean
  priorities: string[]
  assignees: string[]
  tags: string[]
}

const STUDIO_SCALES: GanttGranularity[] = ['day', 'week', 'month', 'quarter']

function specOf(state: ProjectViewState): ScopeSpec | null {
  if (state.scope) return state.scope
  if (state.filePath) return { kind: 'project', path: state.filePath }
  return null
}

function emptyFacetFilter(): StudioFacetFilter {
  return { overdue: false, milestonesOnly: false, priorities: [], assignees: [], tags: [] }
}

function countFacetFilter(f: StudioFacetFilter): number {
  return (f.overdue ? 1 : 0) + (f.milestonesOnly ? 1 : 0) + f.priorities.length + f.assignees.length + f.tags.length
}

function buildQuickFilter(
  mode: QuickFilterMode,
  facets: StudioFacetFilter,
  statuses: { id: string; complete: boolean }[]
): FilterState {
  const base = makeDefaultFilter()
  const conditions: FilterCondition[] = []
  const doneIds = statuses.filter((s) => s.complete).map((s) => s.id)
  if (mode !== 'all' && doneIds.length) {
    conditions.push({ field: 'status', op: mode === 'active' ? 'none' : 'any', value: doneIds })
  }
  if (facets.overdue) {
    conditions.push({ field: 'due', op: 'bucket', value: 'overdue' })
  }
  if (facets.milestonesOnly) {
    conditions.push({ field: 'type', op: 'any', value: ['milestone'] })
  }
  if (facets.priorities.length) {
    conditions.push({ field: 'priority', op: 'any', value: facets.priorities })
  }
  if (facets.assignees.length) {
    conditions.push({ field: 'assignee', op: 'any', value: facets.assignees })
  }
  if (facets.tags.length) {
    conditions.push({ field: 'tag', op: 'any', value: facets.tags })
  }
  return { ...base, conditions }
}

export class ProjectView extends ItemView {
  plugin: PMPlugin
  projectScope: ProjectScope | null = null
  private spec: ScopeSpec | null = null
  private query: TaskQuery = { filter: makeDefaultFilter(), text: '' }
  private quickMode: QuickFilterMode = 'all'
  private facetFilter: StudioFacetFilter = emptyFacetFilter()
  private popoverCleanup: (() => void) | null = null
  private granularity: GanttGranularity
  private zoom = 100
  private criticalPath = false
  private fields: ViewFields = {}
  private nonWorkingDays: NonWorkingDays = {}
  private keyScope: Scope
  private loadedPaths: string[] = []

  private studioHeaderEl!: HTMLElement
  private studioBodyEl!: HTMLElement
  private ganttHostEl!: HTMLElement
  private dockEl!: HTMLElement
  private emptyEl!: HTMLElement
  private ganttView: GanttView | null = null
  private inspector: TaskInspectorDrawer | null = null
  private projectDrawer: ProjectSettingsDrawer | null = null
  private docsDrawer: ProjectDocsDrawer | null = null
  private showBaseline = false
  private groupBy: GanttGroupBy = 'none'
  private sortBy: GanttSortBy = 'manual'
  private dockUndoBtn: HTMLButtonElement | null = null
  private dockRedoBtn: HTMLButtonElement | null = null
  private dockZoomValEl: HTMLButtonElement | null = null
  private dockScaleBtns = new Map<GanttGranularity, HTMLButtonElement>()
  private persistTimer: number | null = null
  private reloadSeq = 0

  constructor(leaf: WorkspaceLeaf, plugin: PMPlugin) {
    super(leaf)
    this.plugin = plugin
    this.granularity = plugin.settings.ganttGranularity
    this.navigation = false
    this.keyScope = new Scope(this.app.scope)
    this.scope = this.keyScope
  }

  get project(): Project | null {
    return this.projectScope?.primary ?? null
  }

  getGanttView(): GanttView | null {
    return this.ganttView
  }

  getViewType(): string {
    return PM_PROJECT_VIEW_TYPE
  }

  getDisplayText(): string {
    return this.projectScope?.label() ?? t('common.project')
  }

  getIcon(): string {
    return GANTTRA_ICON_ID
  }

  exportState(): ExportViewState {
    return {
      mode: 'gantt',
      filter: structuredClone(this.query.filter),
      sort: makeDefaultSort(),
      group: makeDefaultGroup(),
      fields: structuredClone(this.fields),
      ganttGranularity: this.granularity,
      nonWorkingDays: structuredClone(this.nonWorkingDays)
    }
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source)
    const primary = this.projectScope?.primary
    if (!primary) return
    addTabPageItems(menu, this.plugin, this.leaf, primary.filePath, ['edit', 'note'])
  }

  async setState(state: ProjectViewState, result: unknown): Promise<void> {
    const nextSpec = specOf(state)
    const prevKey = this.spec ? scopeKey(this.spec) : ''
    const nextKey = nextSpec ? scopeKey(nextSpec) : ''
    this.spec = nextSpec
    if (prevKey !== nextKey || !this.projectScope) {
      await this.loadScope()
    }
    this.applyRequestedDrawerState(state)
    await super.setState(state, result as import('obsidian').ViewStateResult)
  }

  private applyRequestedDrawerState(state: ProjectViewState): void {
    const primary = this.projectScope?.primary
    if (!primary) return
    if (state.openProjectSettings) {
      this.openProjectSettingsDrawer(primary)
      return
    }
    if (typeof state.focusTaskId === 'string' && state.focusTaskId) {
      const target = findTaskById(primary, state.focusTaskId)
      if (target) this.openTaskDrawer(primary, target)
    }
  }

  getState(): ProjectViewState {
    return this.spec ? { scope: this.spec } : {}
  }

  onOpen(): Promise<void> {
    this.containerEl.addClass('pm-view')
    this.contentEl.empty()
    this.contentEl.addClass('pm-root', 'pm-studio')

    this.studioHeaderEl = this.contentEl.createDiv('pm-studio-header pm-studio-header--compact')
    this.studioBodyEl = this.contentEl.createDiv('pm-studio-body')
    this.ganttHostEl = this.studioBodyEl.createDiv('pm-studio-canvas')
    this.dockEl = this.studioBodyEl.createDiv('pm-studio-dock')
    this.emptyEl = this.studioBodyEl.createDiv('pm-empty-state pm-hidden')

    this.inspector = new TaskInspectorDrawer(this.studioBodyEl, this.plugin, {
      onClose: () => {
        this.ganttView?.setSelectedTaskId(null)
        this.syncDrawerClass()
      },
      onRefresh: () => this.refreshCurrent()
    })

    this.projectDrawer = new ProjectSettingsDrawer(this.studioBodyEl, this.plugin, {
      onClose: () => {
        this.syncDrawerClass()
      },
      onRefresh: () => this.refreshCurrent(),
      onDeleted: async () => {
        this.syncDrawerClass()
        await this.plugin.router.openStudio(this.leaf)
      }
    })

    this.docsDrawer = new ProjectDocsDrawer(this.studioBodyEl, this.plugin, {
      onClose: () => {
        this.syncDrawerClass()
      },
      onSelectTask: (project, task) => {
        this.openTaskDrawer(project, task)
      }
    })

    this.register(
      this.plugin.store.onProjectChanged((path) => {
        if (!this.loadedPaths.includes(path)) return
        void this.reloadKeepingScroll()
      })
    )
    this.register(
      this.plugin.index.onChange(() => {
        if (!this.spec) return
        const resolved = resolveScopePaths(this.spec, this.plugin.index)
        if (JSON.stringify(resolved) !== JSON.stringify(this.loadedPaths)) {
          void this.reloadKeepingScroll()
        } else {
          this.renderHeader()
        }
      })
    )
    this.register(this.plugin.onUndoChange(() => this.updateDockUndoState()))

    return Promise.resolve()
  }

  onClose(): Promise<void> {
    this.closePopovers()
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.ganttView?.destroy()
    this.ganttView = null
    return Promise.resolve()
  }

  private closePopovers(): void {
    this.popoverCleanup?.()
    this.popoverCleanup = null
  }

  private rebuildFilter(): void {
    if (!this.projectScope) return
    this.query = {
      filter: buildQuickFilter(this.quickMode, this.facetFilter, this.projectScope.config.statuses),
      text: this.query.text
    }
  }

  redraw(): void {
    this.projectScope?.invalidate()
    this.renderAll()
  }

  private syncDrawerClass(): void {
    const open = Boolean(this.inspector?.isOpen || this.projectDrawer?.isOpen || this.docsDrawer?.isOpen)
    this.studioBodyEl.toggleClass('has-drawer', open)
  }

  private openTaskDrawer(project: Project, task: ReturnType<typeof findTaskById>): void {
    if (!task) return
    this.projectDrawer?.close(true)
    this.docsDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(task.id)
    this.ganttView?.scrollToTask(task)
    this.inspector?.open(project, task)
    this.syncDrawerClass()
  }

  private openProjectSettingsDrawer(project: Project): void {
    this.inspector?.close(true)
    this.docsDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(null)
    this.projectDrawer?.open(project)
    this.syncDrawerClass()
  }

  private toggleDocsDrawer(): void {
    if (!this.projectScope) return
    if (this.docsDrawer?.isOpen) {
      this.closeAllDrawers()
      return
    }
    this.inspector?.close(true)
    this.projectDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(null)
    this.docsDrawer?.open(this.projectScope)
    this.syncDrawerClass()
  }

  private closeAllDrawers(): void {
    this.inspector?.close(true)
    this.projectDrawer?.close(true)
    this.docsDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(null)
    this.syncDrawerClass()
  }

  async saveBaseline(): Promise<void> {
    if (!this.projectScope) return
    let count = 0
    for (const proj of this.projectScope.projects) {
      const scheduledIds = flattenTasks(proj.tasks)
        .filter((f) => Boolean(f.task.start || f.task.due))
        .map((f) => f.task.id)
      if (!scheduledIds.length) continue
      count += scheduledIds.length
      await this.plugin.store.updateTasks(proj, scheduledIds, (task) => ({
        baselineStart: task.start || task.due,
        baselineDue: task.due || task.start
      }))
    }
    this.showBaseline = true
    this.ganttView?.setShowBaseline(true)
    this.renderHeader()
    new Notice(tn('gantt.baselineSaved', count))
  }

  toggleBaseline(): void {
    this.showBaseline = !this.showBaseline
    this.ganttView?.setShowBaseline(this.showBaseline)
    this.renderHeader()
  }

  async clearBaseline(): Promise<void> {
    if (!this.projectScope) return
    for (const proj of this.projectScope.projects) {
      const ids = flattenTasks(proj.tasks)
        .filter((f) => Boolean(f.task.baselineStart || f.task.baselineDue))
        .map((f) => f.task.id)
      if (!ids.length) continue
      await this.plugin.store.updateTasks(proj, ids, {
        baselineStart: undefined,
        baselineDue: undefined
      })
    }
    this.showBaseline = false
    this.ganttView?.setShowBaseline(false)
    this.renderHeader()
    new Notice(t('gantt.baselineCleared'))
  }

  async resolveScheduleConflicts(): Promise<void> {
    if (!this.projectScope) return
    const items = findConflictPatches(this.projectScope.projects, (proj) => this.plugin.store.configFor(proj).statuses)
    const totalCount = items.reduce((sum, x) => sum + x.patches.length, 0)
    if (totalCount === 0) {
      new Notice(t('gantt.conflictsNone'))
      return
    }
    const prevByProject = new Map<Project, Map<string, { start: string; due: string }>>()
    for (const { project, patches } of items) {
      const prevMap = new Map<string, { start: string; due: string }>()
      const patchById = new Map<string, { start: string; due: string }>()
      for (const p of patches) {
        const cur = findTaskById(project, p.taskId)
        if (cur) prevMap.set(p.taskId, { start: cur.start, due: cur.due })
        patchById.set(p.taskId, { start: p.start, due: p.due })
      }
      prevByProject.set(project, prevMap)
      await this.plugin.store.updateTasks(
        project,
        patches.map((p) => p.taskId),
        (cur) => patchById.get(cur.id) ?? null
      )
    }
    this.plugin.pushUndo({
      label: t('commands.resolveConflicts'),
      undo: async () => {
        for (const [proj, prevMap] of prevByProject) {
          await this.plugin.store.updateTasks(proj, [...prevMap.keys()], (cur) => prevMap.get(cur.id) ?? null)
        }
        await this.refreshCurrent()
      },
      redo: async () => {
        for (const { project, patches } of items) {
          const patchById = new Map(patches.map((p) => [p.taskId, { start: p.start, due: p.due }]))
          await this.plugin.store.updateTasks(
            project,
            patches.map((p) => p.taskId),
            (cur) => patchById.get(cur.id) ?? null
          )
        }
        await this.refreshCurrent()
      }
    })
    new Notice(tn('gantt.conflictsResolved', totalCount))
    await this.refreshCurrent()
  }

  async copyCurrentCodeBlock(): Promise<void> {
    if (!this.projectScope) return
    const filterMode = this.facetFilter.overdue ? 'overdue' : this.quickMode
    const projectVal = this.projectScope.isMulti ? 'all' : (this.projectScope.primary?.title ?? 'all')
    const md = formatGanttraCodeBlock({
      project: projectVal,
      scale: this.granularity,
      filter: filterMode
    })
    await navigator.clipboard.writeText(md)
    new Notice(t('codeblock.copied'))
  }

  async shiftCurrentProject(): Promise<void> {
    const primary = this.projectScope?.primary
    if (!primary) return
    await promptAndShiftProject(this.plugin, primary, () => this.refreshCurrent())
  }

  private async loadScope(pendingScroll?: GanttScrollPosition): Promise<void> {
    if (!this.spec) {
      const refs = this.plugin.index.projectRefs()
      this.spec = refs.length ? { kind: 'project', path: refs[0].path } : { kind: 'vault' }
    }
    const paths = resolveScopePaths(this.spec, this.plugin.index)
    this.loadedPaths = paths
    const projects: Project[] = []
    for (const path of paths) {
      const loaded = await this.plugin.store.loadProjectByPath(path)
      if (loaded) projects.push(loaded)
    }
    if (!projects.length) {
      this.projectScope = null
      this.renderEmpty()
      return
    }

    this.projectScope = new ProjectScope(this.spec, projects, this.plugin.store)
    const saved = this.plugin.settings.projectFilters[this.projectScope.key]
    this.granularity = saved?.ganttGranularity ?? this.plugin.settings.ganttGranularity
    this.fields = saved?.fields ? structuredClone(saved.fields) : structuredClone(this.plugin.settings.defaultFields)
    this.nonWorkingDays = saved?.nonWorkingDays ? structuredClone(saved.nonWorkingDays) : {}
    this.quickMode = 'all'
    this.query = { filter: makeDefaultFilter(), text: '' }

    refreshTabTitle(this.leaf)
    this.renderAll(pendingScroll)
  }

  private syncOpenDrawers(): void {
    if (!this.projectScope) return
    const inspectorProject =
      (this.inspector?.currentTaskId ? this.projectScope.projectOf(this.inspector.currentTaskId) : null) ??
      this.projectScope.primary
    this.inspector?.sync(inspectorProject)
    this.projectDrawer?.sync(this.projectScope.primary)
    this.docsDrawer?.sync(this.projectScope)
  }

  private async reloadKeepingScroll(): Promise<void> {
    const seq = ++this.reloadSeq
    const pos = this.ganttView?.getScrollPosition()
    if (!this.spec || !this.projectScope || !this.ganttView) {
      await this.loadScope(pos)
      return
    }
    const paths = resolveScopePaths(this.spec, this.plugin.index)
    const samePaths = paths.length === this.loadedPaths.length && paths.every((p, i) => p === this.loadedPaths[i])
    if (!samePaths) {
      await this.loadScope(pos)
      return
    }
    const projects: Project[] = []
    for (const path of paths) {
      const loaded = await this.plugin.store.loadProjectByPath(path)
      if (seq !== this.reloadSeq) return
      if (loaded) projects.push(loaded)
    }
    if (!projects.length) {
      this.projectScope = null
      this.renderEmpty()
      return
    }
    this.projectScope = new ProjectScope(this.spec, projects, this.plugin.store)
    this.rebuildFilter()
    const accent = this.projectScope.primary?.color ?? 'var(--interactive-accent)'
    this.contentEl.style.setProperty('--pm-studio-accent', accent)
    refreshTabTitle(this.leaf)
    this.renderHeader()
    this.renderDock()
    this.ganttView.updateScope(this.projectScope, this.query)
    this.syncOpenDrawers()
  }

  private async refreshCurrent(): Promise<void> {
    if (!this.projectScope) return
    this.projectScope.invalidate()
    const accent = this.projectScope.primary?.color ?? 'var(--interactive-accent)'
    this.contentEl.style.setProperty('--pm-studio-accent', accent)
    this.renderHeader()
    this.renderDock()
    this.ganttView?.refresh()
    this.syncOpenDrawers()
  }

  private renderEmpty(): void {
    this.closePopovers()
    this.studioHeaderEl.empty()
    this.ganttHostEl.empty()
    this.dockEl.empty()
    this.dockEl.addClass('pm-hidden')
    this.emptyEl.empty()
    this.emptyEl.removeClass('pm-hidden')
    const iconBox = this.emptyEl.createDiv('pm-empty-icon')
    setIcon(iconBox, GANTTRA_ICON_ID)
    this.emptyEl.createEl('h2', { text: t('studio.emptyTitle'), cls: 'pm-studio-empty-title' })
    this.emptyEl.createEl('p', { text: t('studio.emptyDesc'), cls: 'pm-studio-empty-desc' })
    const actions = this.emptyEl.createDiv('pm-empty-actions')
    const btn = actions.createEl('button', {
      cls: 'mod-cta pm-studio-cta',
      text: t('studio.newProject'),
      attr: { type: 'button' }
    })
    btn.addEventListener('click', () => openProjectCreate(this.plugin))

    const sampleBtn = actions.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--outline pm-studio-sample-cta',
      text: t('studio.createSampleProject'),
      attr: { type: 'button' }
    })
    sampleBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const project = await createSampleProject(this.plugin)
        await this.plugin.router.openScope({ kind: 'project', path: project.filePath }, this.leaf)
      })
    )
  }

  private renderAll(pendingScroll?: GanttScrollPosition): void {
    if (!this.projectScope) {
      this.renderEmpty()
      return
    }
    this.emptyEl.addClass('pm-hidden')
    this.dockEl.removeClass('pm-hidden')
    const accent = this.projectScope.primary?.color ?? 'var(--interactive-accent)'
    this.contentEl.style.setProperty('--pm-studio-accent', accent)
    this.renderHeader()
    this.renderDock()
    this.renderGantt(pendingScroll)
  }

  /**
   * Single-row 48px Aurora Command Bar: Project Switcher Pills + Quick Filter + Search + Filter Popover + Live KPI + Actions.
   */
  private renderHeader(): void {
    if (!this.projectScope) return
    const scope = this.projectScope
    this.closePopovers()
    this.studioHeaderEl.empty()

    const bar = this.studioHeaderEl.createDiv('pm-studio-cmdbar')

    // Left: 1-click Project Switcher Pills
    const pillsWrap = bar.createDiv('pm-studio-projects')
    const allBtn = pillsWrap.createEl('button', {
      cls: `pm-studio-proj-pill ${this.spec?.kind === 'vault' ? 'is-active' : ''}`,
      attr: { type: 'button' }
    })
    setIcon(allBtn.createSpan('pm-studio-proj-icon'), 'layers')
    allBtn.createSpan({ text: t('studio.allProjects') })
    allBtn.addEventListener(
      'click',
      safeAsync(() => this.plugin.router.openScope({ kind: 'vault' }, this.leaf))
    )

    for (const ref of this.plugin.index.projectRefs()) {
      const active = this.spec?.kind === 'project' && this.spec.path === ref.path
      const btn = pillsWrap.createEl('button', {
        cls: `pm-studio-proj-pill ${active ? 'is-active' : ''}`,
        attr: { type: 'button' }
      })
      btn.style.setProperty('--pm-pill-color', ref.color)
      const glyph = btn.createSpan('pm-studio-proj-glyph')
      renderGlyph(glyph, { icon: ref.icon, color: ref.color })
      btn.createSpan({ cls: 'pm-studio-proj-name', text: ref.title })
      btn.addEventListener(
        'click',
        safeAsync(() => this.plugin.router.openScope({ kind: 'project', path: ref.path }, this.leaf))
      )
    }

    const newProjBtn = pillsWrap.createEl('button', {
      cls: 'pm-studio-proj-add pm-studio-proj-add--icon',
      attr: { type: 'button', title: t('studio.newProject'), 'aria-label': t('studio.newProject') }
    })
    setIcon(newProjBtn.createSpan('pm-studio-proj-icon'), 'plus')
    newProjBtn.addEventListener('click', () => openProjectCreate(this.plugin))

    // Right: Compact Filter Pills + Facet Filter + Search + KPI Pill + Overflow Menu
    const rightSide = bar.createDiv('pm-studio-ctrl-group')

    const filterSeg = rightSide.createDiv('pm-studio-seg')
    for (const mode of ['all', 'active', 'done'] as const) {
      const labelKey =
        mode === 'all' ? 'studio.filterAll' : mode === 'active' ? 'studio.filterActive' : 'studio.filterDone'
      const pill = filterSeg.createEl('button', {
        cls: `pm-studio-seg-btn ${this.quickMode === mode ? 'is-active' : ''}`,
        text: t(labelKey),
        attr: { type: 'button' }
      })
      pill.addEventListener('click', () => {
        this.quickMode = mode
        this.rebuildFilter()
        this.renderHeader()
        this.ganttView?.setQuery(this.query)
      })
    }

    // Facet Filter button + popover
    const facetCount = countFacetFilter(this.facetFilter)
    const filterAnchor = rightSide.createDiv('pm-studio-filter-anchor')
    const filterBtn = filterAnchor.createEl('button', {
      cls: `pm-studio-filter-btn ${facetCount > 0 ? 'is-active' : ''}`,
      attr: { type: 'button', title: t('studio.filterBtn') }
    })
    setIcon(filterBtn.createSpan('pm-studio-filter-icon'), 'filter')
    filterBtn.createSpan({ text: t('studio.filterBtn') })
    if (facetCount > 0) {
      filterBtn.createSpan({ cls: 'pm-studio-filter-badge', text: String(facetCount) })
    }
    filterBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleFilterPopover(filterAnchor, scope)
    })

    const arrangeActive = this.groupBy !== 'none' || this.sortBy !== 'manual'
    const arrangeAnchor = rightSide.createDiv('pm-studio-filter-anchor')
    const arrangeBtn = arrangeAnchor.createEl('button', {
      cls: `pm-studio-filter-btn ${arrangeActive ? 'is-active' : ''}`,
      attr: { type: 'button', title: t('gantt.viewArrange') }
    })
    setIcon(arrangeBtn.createSpan('pm-studio-filter-icon'), 'sliders-horizontal')
    arrangeBtn.createSpan({ text: t('gantt.viewArrange') })
    arrangeBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleArrangePopover(arrangeAnchor)
    })

    const primaryScope = scope.primary
    if (primaryScope) {
      const viewsAnchor = rightSide.createDiv('pm-studio-filter-anchor')
      const viewCount = primaryScope.savedViews.length
      const viewsBtn = viewsAnchor.createEl('button', {
        cls: 'pm-studio-filter-btn',
        attr: { type: 'button', title: t('gantt.savedViews') }
      })
      setIcon(viewsBtn.createSpan('pm-studio-filter-icon'), 'bookmark')
      viewsBtn.createSpan({ text: t('gantt.savedViews') })
      if (viewCount > 0) {
        viewsBtn.createSpan({
          cls: 'pm-studio-filter-badge pm-studio-filter-badge--subtle',
          text: String(viewCount)
        })
      }
      viewsBtn.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation()
        this.toggleSavedViewsPopover(viewsAnchor, primaryScope)
      })
    }

    const searchWrap = rightSide.createDiv('pm-studio-search')
    setIcon(searchWrap.createSpan('pm-studio-search-icon'), 'search')
    const searchInput = searchWrap.createEl('input', {
      type: 'text',
      cls: 'pm-studio-search-input',
      placeholder: t('studio.searchPlaceholder'),
      value: this.query.text
    })
    searchInput.addEventListener('input', () => {
      this.query.text = searchInput.value
      this.ganttView?.setQuery(this.query)
    })

    // Live KPI Pill (clickable Overdue quick filter)
    const flat = flattenTasks(scope.tasks()).filter((f) => !f.task.archived)
    const total = flat.length
    let done = 0
    let overdue = 0
    for (const { task } of flat) {
      const cfg = scope.configOf(task.id)
      if (isTerminalStatus(task.status, cfg.statuses)) done++
      else if (dueUrgency(task, cfg.statuses) === 'overdue') overdue++
    }
    const pct = total ? Math.round((done / total) * 100) : 0

    const kpi = rightSide.createDiv('pm-studio-kpi pm-studio-filter-anchor')
    const kpiTrigger = kpi.createEl('button', {
      cls: 'pm-studio-kpi-trigger',
      attr: { type: 'button', title: t('health.title') }
    })
    const barTrack = kpiTrigger.createDiv('pm-studio-kpi-bar')
    barTrack.createDiv('pm-studio-kpi-fill').style.setProperty('--pm-progress-scale', String(pct / 100))
    kpiTrigger.createSpan({ cls: 'pm-studio-kpi-pct', text: `${pct}%` })
    kpiTrigger.createSpan({ cls: 'pm-studio-kpi-meta', text: `${done}/${total}` })
    kpiTrigger.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleHealthPopover(kpi, scope)
    })
    if (overdue > 0) {
      const overdueBtn = kpi.createEl('button', {
        cls: `pm-studio-kpi-alert ${this.facetFilter.overdue ? 'is-active' : ''}`,
        text: t('studio.kpiOverdue', { count: overdue }),
        attr: { type: 'button', title: t('studio.filterOverdue') }
      })
      overdueBtn.addEventListener('click', () => {
        this.facetFilter.overdue = !this.facetFilter.overdue
        this.rebuildFilter()
        this.renderHeader()
        this.ganttView?.setQuery(this.query)
      })
    }

    const conflictItems = findConflictPatches(scope.projects, (proj) => this.plugin.store.configFor(proj).statuses)
    const conflictCount = conflictItems.reduce((sum, x) => sum + x.patches.length, 0)
    if (conflictCount > 0) {
      const conflictBtn = kpi.createEl('button', {
        cls: 'pm-studio-conflict-pill',
        text: tn('gantt.conflictsPill', conflictCount),
        attr: { type: 'button', title: t('gantt.conflictsFixTip') }
      })
      conflictBtn.addEventListener(
        'click',
        safeAsync(() => this.resolveScheduleConflicts())
      )
    }

    const docsBtn = rightSide.createEl('button', {
      cls: `pm-studio-filter-btn pm-studio-docs-btn ${this.docsDrawer?.isOpen ? 'is-active' : ''}`,
      attr: { type: 'button', title: t('studio.docsHubTitle') }
    })
    setIcon(docsBtn.createSpan('pm-studio-filter-icon'), 'files')
    docsBtn.createSpan({ text: t('studio.docsHubBtn') })
    docsBtn.addEventListener('click', () => {
      this.toggleDocsDrawer()
      this.renderHeader()
    })

    if (this.showBaseline) {
      const basePill = rightSide.createEl('button', {
        cls: 'pm-studio-filter-btn is-active',
        text: t('studio.baselineActive'),
        attr: { type: 'button', title: t('gantt.baselineShow') }
      })
      basePill.addEventListener('click', () => this.toggleBaseline())
    }

    const moreBtn = rightSide.createEl('button', {
      cls: 'clickable-icon pm-studio-more-btn',
      attr: { type: 'button', 'aria-label': t('studio.moreActions') }
    })
    setIcon(moreBtn, 'more-horizontal')
    moreBtn.addEventListener('click', (e: MouseEvent) => {
      const primary = scope.primary
      const menu = new Menu()
      if (primary) {
        menu.addItem((item) =>
          item
            .setTitle(t('studio.projectSettings'))
            .setIcon('settings')
            .onClick(() => this.openProjectSettingsDrawer(primary))
        )
        menu.addItem((item) =>
          item
            .setTitle(t('commands.importNotes'))
            .setIcon('file-input')
            .onClick(() =>
              openImportModal(this.plugin, primary, async () => {
                await this.refreshCurrent()
              })
            )
        )
        menu.addItem((item) =>
          item
            .setTitle(t('project.openAsNote'))
            .setIcon('file-text')
            .onClick(safeAsync(() => this.plugin.openAsMarkdown(primary.filePath, this.leaf)))
        )
        menu.addSeparator()
      }
      menu.addItem((item) =>
        item
          .setTitle(t('timeline.hideWeekends'))
          .setIcon(this.nonWorkingDays.weekends ? 'check' : 'calendar-off')
          .onClick(() => {
            this.nonWorkingDays = { ...this.nonWorkingDays, weekends: !this.nonWorkingDays.weekends }
            this.schedulePersistGanttView()
            this.ganttView?.setNonWorkingDays(this.nonWorkingDays)
          })
      )
      menu.addSeparator()
      menu.addItem((item) =>
        item
          .setTitle(t('commands.saveBaseline'))
          .setIcon('bookmark')
          .onClick(safeAsync(() => this.saveBaseline()))
      )
      menu.addItem((item) =>
        item
          .setTitle(t('gantt.baselineShow'))
          .setIcon(this.showBaseline ? 'check' : 'git-compare-arrows')
          .onClick(() => this.toggleBaseline())
      )
      menu.addItem((item) =>
        item
          .setTitle(t('commands.clearBaseline'))
          .setIcon('eraser')
          .onClick(safeAsync(() => this.clearBaseline()))
      )
      menu.addSeparator()
      menu.addItem((item) =>
        item
          .setTitle(t('commands.exportIcs'))
          .setIcon('calendar')
          .onClick(
            safeAsync(async () => {
              await exportScopeAsIcs(this.plugin, scope)
            })
          )
      )
      if (primary) {
        menu.addItem((item) =>
          item
            .setTitle(t('commands.shiftProject'))
            .setIcon('calendar-range')
            .onClick(safeAsync(() => this.shiftCurrentProject()))
        )
        menu.addItem((item) =>
          item
            .setTitle(t('commands.exportViewPng'))
            .setIcon('image')
            .onClick(
              safeAsync(async () => {
                await exportGanttAsPng(this.plugin, this)
              })
            )
        )
        menu.addItem((item) =>
          item
            .setTitle(t('commands.exportViewSvg'))
            .setIcon('file-code-2')
            .onClick(
              safeAsync(async () => {
                await exportGanttAsSvg(this.plugin, this)
              })
            )
        )
        menu.addItem((item) =>
          item
            .setTitle(t('commands.exportViewHtml'))
            .setIcon('share')
            .onClick(
              safeAsync(async () => {
                await exportViewAsHtml(this.plugin, this)
              })
            )
        )
      }
      menu.addItem((item) =>
        item
          .setTitle(t('commands.copyMermaid'))
          .setIcon('git-fork')
          .onClick(
            safeAsync(async () => {
              await copyMermaidGantt(scope)
            })
          )
      )
      menu.addItem((item) =>
        item
          .setTitle(t('commands.copyProgressMarkdown'))
          .setIcon('clipboard-copy')
          .onClick(
            safeAsync(async () => {
              await copyProgressMarkdown(scope)
            })
          )
      )
      menu.addItem((item) =>
        item
          .setTitle(t('commands.copyWeeklyReport'))
          .setIcon('file-spreadsheet')
          .onClick(
            safeAsync(async () => {
              await copyWeeklyReportMarkdown(scope)
            })
          )
      )
      menu.addItem((item) =>
        item
          .setTitle(t('commands.copyCodeBlock'))
          .setIcon('code')
          .onClick(safeAsync(() => this.copyCurrentCodeBlock()))
      )
      menu.addItem((item) =>
        item
          .setTitle(t('commands.resolveConflicts'))
          .setIcon('wand-2')
          .onClick(safeAsync(() => this.resolveScheduleConflicts()))
      )
      menu.addSeparator()
      if (primary) {
        menu.addItem((item) =>
          item
            .setTitle(t('commands.saveAsTemplate'))
            .setIcon('layout-template')
            .onClick(
              safeAsync(async () => {
                await saveProjectAsTemplate(this.plugin, primary)
              })
            )
        )
      }
      menu.addItem((item) =>
        item
          .setTitle(t('commands.createFromTemplate'))
          .setIcon('folder-plus')
          .onClick(
            safeAsync(async () => {
              const project = await promptCreateProjectFromTemplate(this.plugin)
              if (project) await this.plugin.router.openScope({ kind: 'project', path: project.filePath }, this.leaf)
            })
          )
      )
      menu.addSeparator()
      menu.addItem((item) =>
        item
          .setTitle(t('commands.createSampleProject'))
          .setIcon('sparkles')
          .onClick(
            safeAsync(async () => {
              const project = await createSampleProject(this.plugin)
              await this.plugin.router.openScope({ kind: 'project', path: project.filePath }, this.leaf)
            })
          )
      )
      menu.showAtMouseEvent(e)
    })
  }

  private toggleFilterPopover(anchorEl: HTMLElement, scope: ProjectScope): void {
    const existing = anchorEl.querySelector('.pm-studio-filter-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = anchorEl.createDiv('pm-studio-filter-pop')
    const syncTrigger = () => {
      const count = countFacetFilter(this.facetFilter)
      const btn = anchorEl.querySelector<HTMLButtonElement>('.pm-studio-filter-btn')
      if (!btn) return
      btn.toggleClass('is-active', count > 0)
      let badge = btn.querySelector<HTMLElement>('.pm-studio-filter-badge')
      if (count > 0) {
        if (!badge) badge = btn.createSpan('pm-studio-filter-badge')
        badge.setText(String(count))
      } else {
        badge?.remove()
      }
    }

    const renderPopContent = () => {
      const scrollTop = pop.scrollTop
      pop.empty()

      const applyChange = () => {
        this.rebuildFilter()
        this.ganttView?.setQuery(this.query)
        syncTrigger()
        renderPopContent()
      }

      const header = pop.createDiv('pm-studio-pop-head')
      header.createSpan({ cls: 'pm-inspector-label', text: t('studio.filterBtn') })
      if (countFacetFilter(this.facetFilter) > 0) {
        const clearBtn = header.createEl('button', {
          cls: 'pm-inspector-mini-toggle',
          text: t('studio.filterClear'),
          attr: { type: 'button' }
        })
        clearBtn.addEventListener('click', () => {
          this.facetFilter = emptyFacetFilter()
          applyChange()
        })
      }

      // Quick toggles: Overdue & Milestones
      const toggleGroup = pop.createDiv('pm-studio-filter-pills')
      const overdueBtn = toggleGroup.createEl('button', {
        cls: `pm-inspector-preset-btn ${this.facetFilter.overdue ? 'is-active' : ''}`,
        text: t('studio.filterOverdue'),
        attr: { type: 'button' }
      })
      overdueBtn.addEventListener('click', () => {
        this.facetFilter.overdue = !this.facetFilter.overdue
        applyChange()
      })
      const milestoneBtn = toggleGroup.createEl('button', {
        cls: `pm-inspector-preset-btn ${this.facetFilter.milestonesOnly ? 'is-active' : ''}`,
        text: t('studio.filterMilestones'),
        attr: { type: 'button' }
      })
      milestoneBtn.addEventListener('click', () => {
        this.facetFilter.milestonesOnly = !this.facetFilter.milestonesOnly
        applyChange()
      })

      // Priority pills
      const priGroup = pop.createDiv('pm-studio-filter-group')
      priGroup.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorPriority') })
      const priPills = priGroup.createDiv('pm-studio-filter-pills')
      for (const p of scope.config.priorities) {
        const active = this.facetFilter.priorities.includes(p.id)
        const btn = priPills.createEl('button', {
          cls: `pm-inspector-pill ${active ? 'is-active' : ''}`,
          attr: { type: 'button' }
        })
        btn.style.setProperty('--pm-pill-color', p.color)
        btn.createSpan('pm-inspector-pill-dot')
        btn.createSpan({ text: p.label })
        btn.addEventListener('click', () => {
          this.facetFilter.priorities = active
            ? this.facetFilter.priorities.filter((id) => id !== p.id)
            : [...this.facetFilter.priorities, p.id]
          applyChange()
        })
      }

      // Assignee pills
      const assignees = collectAllAssignees(scope.tasks(), [], personKeyer(this.plugin.app))
      if (assignees.length) {
        const whoGroup = pop.createDiv('pm-studio-filter-group')
        whoGroup.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorAssignees') })
        const whoPills = whoGroup.createDiv('pm-studio-filter-pills')
        for (const person of assignees.slice(0, 12)) {
          const active = this.facetFilter.assignees.includes(person)
          const btn = whoPills.createEl('button', {
            cls: `pm-inspector-preset-btn ${active ? 'is-active' : ''}`,
            text: displayName(person),
            attr: { type: 'button' }
          })
          btn.addEventListener('click', () => {
            this.facetFilter.assignees = active
              ? this.facetFilter.assignees.filter((x) => x !== person)
              : [...this.facetFilter.assignees, person]
            applyChange()
          })
        }
      }

      // Tag pills
      const tags = collectAllTags(scope.tasks())
      if (tags.length) {
        const tagGroup = pop.createDiv('pm-studio-filter-group')
        tagGroup.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorTags') })
        const tagPills = tagGroup.createDiv('pm-studio-filter-pills')
        for (const tag of tags.slice(0, 14)) {
          const active = this.facetFilter.tags.includes(tag)
          const btn = tagPills.createEl('button', {
            cls: `pm-inspector-preset-btn ${active ? 'is-active' : ''}`,
            text: `#${tag}`,
            attr: { type: 'button' }
          })
          btn.addEventListener('click', () => {
            this.facetFilter.tags = active
              ? this.facetFilter.tags.filter((x) => x !== tag)
              : [...this.facetFilter.tags, tag]
            applyChange()
          })
        }
      }

      pop.scrollTop = scrollTop
    }

    renderPopContent()

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !anchorEl.contains(ev.target)) {
        this.closePopovers()
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  private toggleArrangePopover(anchorEl: HTMLElement): void {
    const existing = anchorEl.querySelector('.pm-studio-arrange-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = anchorEl.createDiv('pm-studio-filter-pop pm-studio-arrange-pop')
    const gGroup = pop.createDiv('pm-studio-filter-group')
    gGroup.createDiv({ cls: 'pm-inspector-label', text: t('gantt.groupBy') })
    const gPills = gGroup.createDiv('pm-studio-filter-pills')
    const groupOpts: Array<[GanttGroupBy, string]> = [
      ['none', t('gantt.groupNone')],
      ['assignee', t('gantt.groupAssignee')],
      ['status', t('gantt.groupStatus')],
      ['priority', t('gantt.groupPriority')]
    ]
    for (const [val, label] of groupOpts) {
      const btn = gPills.createEl('button', {
        cls: `pm-inspector-preset-btn ${this.groupBy === val ? 'is-active' : ''}`,
        text: label,
        attr: { type: 'button' }
      })
      btn.addEventListener('click', () => {
        this.groupBy = val
        this.closePopovers()
        this.renderHeader()
        this.ganttView?.setGroupBy(val)
      })
    }

    const sGroup = pop.createDiv('pm-studio-filter-group')
    sGroup.createDiv({ cls: 'pm-inspector-label', text: t('gantt.sortBy') })
    const sPills = sGroup.createDiv('pm-studio-filter-pills')
    const sortOpts: Array<[GanttSortBy, string]> = [
      ['manual', t('gantt.sortManual')],
      ['start', t('gantt.sortStart')],
      ['due', t('gantt.sortDue')],
      ['priority', t('gantt.sortPriority')]
    ]
    for (const [val, label] of sortOpts) {
      const btn = sPills.createEl('button', {
        cls: `pm-inspector-preset-btn ${this.sortBy === val ? 'is-active' : ''}`,
        text: label,
        attr: { type: 'button' }
      })
      btn.addEventListener('click', () => {
        this.sortBy = val
        this.closePopovers()
        this.renderHeader()
        this.ganttView?.setSortBy(val)
      })
    }

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !anchorEl.contains(ev.target)) {
        this.closePopovers()
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  private toggleJumpDatePopover(): void {
    const existing = this.studioBodyEl.querySelector('.pm-studio-jump-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = this.studioBodyEl.createDiv('pm-studio-jump-pop')
    pop.createDiv({ cls: 'pm-inspector-label', text: t('gantt.jumpToDate') })

    const range = this.ganttView?.getTimelineDateRange()
    if (range) {
      const monthsWrap = pop.createDiv('pm-studio-month-chips')
      let cursor = range.start.with({ day: 1 })
      let guard = 0
      while (cursor.year * 12 + cursor.month <= range.end.year * 12 + range.end.month && guard < 12) {
        const targetIso = cursor.toString()
        const chip = monthsWrap.createEl('button', {
          cls: 'pm-inspector-preset-btn',
          text: `${cursor.year}-${String(cursor.month).padStart(2, '0')}`,
          attr: { type: 'button' }
        })
        chip.addEventListener('click', () => {
          this.ganttView?.scrollToDate(targetIso)
          this.closePopovers()
        })
        cursor = cursor.add({ months: 1 })
        guard += 1
      }
    }

    const dateInput = pop.createEl('input', {
      type: 'date',
      cls: 'pm-inspector-date',
      value: today().toString()
    })
    dateInput.addEventListener('change', () => {
      if (!dateInput.value) return
      this.ganttView?.scrollToDate(dateInput.value)
      this.closePopovers()
    })

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !pop.contains(ev.target) && !this.dockEl.contains(ev.target)) {
        this.closePopovers()
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  private updateDockUndoState(): void {
    const topUndo = this.plugin.undoStack.at(-1)
    const topRedo = this.plugin.redoStack.at(-1)
    if (this.dockUndoBtn) {
      this.dockUndoBtn.disabled = !topUndo
      this.dockUndoBtn.title = topUndo?.label ? `${t('studio.undoTip')}: ${topUndo.label}` : t('studio.undoTip')
    }
    if (this.dockRedoBtn) {
      this.dockRedoBtn.disabled = !topRedo
      this.dockRedoBtn.title = topRedo?.label ? `${t('studio.redoTip')}: ${topRedo.label}` : t('studio.redoTip')
    }
  }

  /**
   * Floating Frosted Glass Timeline Dock at bottom-right:
   * Critical Path | Scale (日/周/月/季) | Today | Zoom.
   */
  private renderDock(): void {
    if (!this.projectScope) return
    this.dockEl.empty()
    this.dockScaleBtns.clear()

    const cpathBtn = this.dockEl.createEl('button', {
      cls: `pm-studio-dock-btn ${this.criticalPath ? 'is-active' : ''}`,
      attr: { type: 'button' }
    })
    setIcon(cpathBtn.createSpan('pm-studio-dock-icon'), 'flame')
    cpathBtn.createSpan({ text: t('studio.criticalPath') })
    cpathBtn.addEventListener('click', () => {
      this.criticalPath = !this.criticalPath
      this.renderDock()
      this.ganttView?.setCriticalPath(this.criticalPath)
    })

    this.dockEl.createDiv('pm-studio-dock-sep')

    const scaleSeg = this.dockEl.createDiv('pm-studio-seg')
    for (const scale of STUDIO_SCALES) {
      const btn = scaleSeg.createEl('button', {
        cls: `pm-studio-seg-btn ${this.granularity === scale ? 'is-active' : ''}`,
        text: t(`granularity.${scale}`),
        attr: { type: 'button' }
      })
      this.dockScaleBtns.set(scale, btn)
      btn.addEventListener('click', () => {
        if (this.granularity === scale && this.zoom === 100) return
        this.granularity = scale
        this.zoom = 100
        this.updateDockZoomState()
        this.schedulePersistGanttView()
        if (this.ganttView) this.ganttView.setZoom(100, undefined, scale)
        else this.renderGantt()
      })
    }

    this.dockEl.createDiv('pm-studio-dock-sep')

    const undoBtn = this.dockEl.createEl('button', {
      cls: 'clickable-icon pm-studio-dock-icon-btn pm-studio-dock-undo',
      attr: { type: 'button', 'aria-label': t('studio.undoTip') }
    })
    setIcon(undoBtn, 'undo-2')
    undoBtn.addEventListener('click', () => {
      void this.plugin.undoLastAction()
    })
    this.dockUndoBtn = undoBtn

    const redoBtn = this.dockEl.createEl('button', {
      cls: 'clickable-icon pm-studio-dock-icon-btn pm-studio-dock-undo',
      attr: { type: 'button', 'aria-label': t('studio.redoTip') }
    })
    setIcon(redoBtn, 'redo-2')
    redoBtn.addEventListener('click', () => {
      void this.plugin.redoLastAction()
    })
    this.dockRedoBtn = redoBtn
    this.updateDockUndoState()

    this.dockEl.createDiv('pm-studio-dock-sep')

    const todayBtn = this.dockEl.createEl('button', {
      cls: 'pm-studio-today-btn',
      attr: { type: 'button' }
    })
    todayBtn.createSpan('pm-studio-today-dot')
    todayBtn.createSpan({ text: t('studio.todayPill') })
    todayBtn.addEventListener('click', () => this.ganttView?.scrollToToday())

    const jumpBtn = this.dockEl.createEl('button', {
      cls: 'clickable-icon pm-studio-dock-icon-btn',
      attr: { type: 'button', title: t('gantt.jumpToDate'), 'aria-label': t('gantt.jumpToDate') }
    })
    setIcon(jumpBtn, 'calendar-search')
    jumpBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleJumpDatePopover()
    })

    const fitBtn = this.dockEl.createEl('button', {
      cls: 'clickable-icon pm-studio-dock-icon-btn',
      attr: {
        type: 'button',
        title: `${t('gantt.fitToProject')} — ${t('gantt.fitToProjectTip')}`,
        'aria-label': t('gantt.fitToProject')
      }
    })
    setIcon(fitBtn, 'maximize-2')
    fitBtn.addEventListener('click', () => {
      const fitted = this.ganttView?.fitToProject()
      if (!fitted) return
      const granChanged = fitted.granularity !== this.granularity
      this.granularity = fitted.granularity
      this.zoom = fitted.zoom
      this.updateDockZoomState()
      if (granChanged) this.schedulePersistGanttView()
    })

    const zoomWrap = this.dockEl.createDiv('pm-studio-zoom')
    const zoomOut = zoomWrap.createEl('button', {
      cls: 'clickable-icon pm-studio-zoom-btn',
      attr: { type: 'button', 'aria-label': t('timeline.zoomOut') }
    })
    setIcon(zoomOut, 'minus')
    const zoomVal = zoomWrap.createEl('button', {
      cls: 'pm-studio-zoom-val',
      text: `${this.zoom}%`,
      attr: { type: 'button', title: t('timeline.resetZoom') }
    })
    this.dockZoomValEl = zoomVal
    const zoomIn = zoomWrap.createEl('button', {
      cls: 'clickable-icon pm-studio-zoom-btn',
      attr: { type: 'button', 'aria-label': t('timeline.zoomIn') }
    })
    setIcon(zoomIn, 'plus')

    const helpBtn = this.dockEl.createEl('button', {
      cls: 'clickable-icon pm-studio-dock-icon-btn',
      attr: { type: 'button', title: t('gantt.shortcutsTitle'), 'aria-label': t('gantt.shortcutsTitle') }
    })
    setIcon(helpBtn, 'help-circle')
    helpBtn.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      this.toggleShortcutsPopover()
    })

    const applyAdaptive = (factor: number | null) => {
      const next =
        factor === null
          ? { granularity: this.granularity, zoom: 100 }
          : resolveAdaptiveZoom(this.granularity, this.zoom, factor)
      if (next.zoom === this.zoom && next.granularity === this.granularity) return
      const granChanged = next.granularity !== this.granularity
      this.granularity = next.granularity
      this.zoom = next.zoom
      this.updateDockZoomState()
      if (granChanged) this.schedulePersistGanttView()
      this.ganttView?.setZoom(this.zoom, undefined, this.granularity)
    }
    zoomOut.addEventListener('click', () => applyAdaptive(0.78))
    zoomIn.addEventListener('click', () => applyAdaptive(1.28))
    zoomVal.addEventListener('click', () => applyAdaptive(null))
  }

  private toggleShortcutsPopover(): void {
    const existing = this.studioBodyEl.querySelector('.pm-studio-shortcuts-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = this.studioBodyEl.createDiv('pm-studio-shortcuts-pop')
    pop.createDiv({ cls: 'pm-inspector-label', text: t('gantt.shortcutsTitle') })
    const rows: [string, string][] = [
      ['Space + Drag', t('gantt.shortcutPan')],
      ['Ctrl / Cmd + Wheel', t('gantt.shortcutZoom')],
      [t('gantt.shortcutNest'), t('gantt.shortcutNestDesc')],
      [t('gantt.shortcutKeyboard'), t('gantt.shortcutKeyboardDesc')],
      [t('gantt.shortcutBulk'), t('gantt.shortcutBulkDesc')],
      ['N', t('gantt.shortcutNew')],
      ['T', t('gantt.shortcutToday')],
      ['Cmd / Ctrl + Z', t('gantt.shortcutUndo')]
    ]
    for (const [keyText, desc] of rows) {
      const row = pop.createDiv('pm-shortcut-row')
      row.createEl('kbd', { cls: 'pm-kbd', text: keyText })
      row.createSpan({ cls: 'pm-shortcut-desc', text: desc })
    }

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !pop.contains(ev.target) && !this.dockEl.contains(ev.target)) {
        this.closePopovers()
      }
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  /** Updates Dock scale pill and zoom % badge in-place so continuous wheel zoom never flickers. */
  private updateDockZoomState(): void {
    this.dockZoomValEl?.setText(`${this.zoom}%`)
    for (const [scale, btn] of this.dockScaleBtns) {
      btn.toggleClass('is-active', scale === this.granularity)
    }
  }

  private applySavedView(sv: SavedView): void {
    this.quickMode = 'all'
    this.facetFilter = { overdue: false, milestonesOnly: false, priorities: [], assignees: [], tags: [] }
    for (const cond of sv.filter.conditions) {
      if (cond.field === 'status' && cond.op === 'none') this.quickMode = 'active'
      else if (cond.field === 'status' && cond.op === 'any') this.quickMode = 'done'
      else if (cond.field === 'due' && cond.op === 'bucket' && cond.value === 'overdue') this.facetFilter.overdue = true
      else if (cond.field === 'type' && cond.op === 'any') this.facetFilter.milestonesOnly = true
      else if (cond.field === 'priority' && Array.isArray(cond.value)) {
        this.facetFilter.priorities = cond.value.filter((v): v is string => typeof v === 'string')
      } else if (cond.field === 'assignee' && Array.isArray(cond.value)) {
        this.facetFilter.assignees = cond.value.filter((v): v is string => typeof v === 'string')
      } else if (cond.field === 'tag' && Array.isArray(cond.value)) {
        this.facetFilter.tags = cond.value.filter((v): v is string => typeof v === 'string')
      }
    }
    this.rebuildFilter()

    const gField = sv.group?.field
    if (gField === 'none' || gField === 'assignee' || gField === 'status' || gField === 'priority') {
      this.groupBy = gField
    }
    const widthSort = Object.keys(sv.fields?.gantt?.widths ?? {})[0]
    if (widthSort === 'manual' || widthSort === 'start' || widthSort === 'due' || widthSort === 'priority') {
      this.sortBy = widthSort
    }
    if (sv.ganttGranularity) this.granularity = sv.ganttGranularity
    if (sv.nonWorkingDays) this.nonWorkingDays = { ...sv.nonWorkingDays }

    this.closePopovers()
    this.renderAll()
  }

  private toggleSavedViewsPopover(anchorEl: HTMLElement, primary: Project): void {
    const existing = anchorEl.querySelector('.pm-studio-views-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = anchorEl.createDiv('pm-studio-filter-pop pm-studio-views-pop')
    pop.createDiv({ cls: 'pm-inspector-label', text: t('gantt.savedViews') })

    if (!primary.savedViews.length) {
      pop.createDiv({ cls: 'pm-inspector-docs-empty', text: t('gantt.savedViewEmpty') })
    } else {
      const list = pop.createDiv('pm-saved-view-list')
      for (const sv of primary.savedViews) {
        const row = list.createDiv('pm-saved-view-row')
        const pickBtn = row.createEl('button', {
          cls: 'pm-saved-view-pick',
          text: sv.name,
          attr: { type: 'button' }
        })
        pickBtn.addEventListener('click', () => this.applySavedView(sv))
        const delBtn = row.createEl('button', {
          cls: 'pm-inspector-tag-rm',
          text: '×',
          attr: { type: 'button', title: t('gantt.savedViewDelete'), 'aria-label': t('gantt.savedViewDelete') }
        })
        delBtn.addEventListener(
          'click',
          safeAsync(async (e: MouseEvent) => {
            e.stopPropagation()
            const next = primary.savedViews.filter((x) => x.id !== sv.id)
            await this.plugin.store.updateProject(primary, { savedViews: next })
            this.closePopovers()
            this.renderHeader()
          })
        )
      }
    }

    const saveBtn = pop.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--outline pm-saved-view-save',
      text: `+ ${t('gantt.savedViewSave')}`,
      attr: { type: 'button' }
    })
    saveBtn.addEventListener(
      'click',
      safeAsync(async () => {
        this.closePopovers()
        const name = await promptText(this.plugin.app, t('gantt.savedViewNamePrompt'), '', '')
        if (!name) return
        const nextView: SavedView = {
          id: makeId(),
          name,
          filter: structuredClone(this.query.filter),
          sort: makeDefaultSort(),
          group: { field: this.groupBy },
          fields: { gantt: { visible: this.fields.gantt?.visible ?? [], widths: { [this.sortBy]: 1 } } },
          ganttGranularity: this.granularity,
          nonWorkingDays: structuredClone(this.nonWorkingDays)
        }
        await this.plugin.store.updateProject(primary, { savedViews: [...primary.savedViews, nextView] })
        new Notice(t('gantt.savedViewSaved', { name }))
        this.renderHeader()
      })
    )

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !anchorEl.contains(ev.target)) this.closePopovers()
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  private toggleHealthPopover(anchorEl: HTMLElement, scope: ProjectScope): void {
    const existing = anchorEl.querySelector('.pm-studio-health-pop')
    if (existing) {
      this.closePopovers()
      return
    }
    this.closePopovers()

    const pop = anchorEl.createDiv('pm-studio-filter-pop pm-studio-health-pop')
    pop.createDiv({ cls: 'pm-inspector-label', text: t('health.title') })

    const stats = computeHealthStats(scope.tasks(), scope.config.statuses)
    pop.createDiv({ cls: 'pm-health-sub', text: t('health.statusDist') })

    const bar = pop.createDiv('pm-health-bar')
    for (const st of stats.statusCounts) {
      if (!st.count || !stats.total) continue
      const seg = bar.createDiv('pm-health-bar-seg')
      seg.style.setProperty('--pm-health-w', `${(st.count / stats.total) * 100}%`)
      seg.style.setProperty('--pm-health-c', st.color)
      seg.setAttribute('title', `${st.label}: ${st.count}`)
    }
    const legend = pop.createDiv('pm-health-legend')
    for (const st of stats.statusCounts) {
      if (!st.count) continue
      const item = legend.createSpan('pm-health-legend-item')
      item.createSpan('pm-inspector-pill-dot').style.setProperty('--pm-pill-color', st.color)
      item.createSpan({ text: `${st.label} ${st.count}` })
    }

    pop.createDiv({ cls: 'pm-health-sub', text: t('health.baselineTitle') })
    if (stats.baselineTotal === 0) {
      pop.createDiv({ cls: 'pm-inspector-docs-empty', text: t('health.noBaseline') })
    } else {
      const varRow = pop.createDiv('pm-health-variance')
      varRow.createSpan({ cls: 'pm-health-badge is-ahead', text: `${t('health.ahead')} ${stats.ahead}` })
      varRow.createSpan({ cls: 'pm-health-badge is-ok', text: `${t('health.onTime')} ${stats.onTime}` })
      varRow.createSpan({ cls: 'pm-health-badge is-slip', text: `${t('health.slipped')} ${stats.slipped}` })
      if (stats.slipped > 0) {
        varRow.createSpan({ cls: 'pm-health-avg-slip', text: t('health.avgSlip', { days: stats.avgSlipDays }) })
      }
    }

    const total14d = stats.dailyCompleted14d.reduce((a, b) => a + b, 0)
    const trendHead = pop.createDiv('pm-inspector-sec-head')
    trendHead.createDiv({ cls: 'pm-health-sub', text: t('health.trend14d') })
    trendHead.createSpan({ cls: 'pm-inspector-count', text: t('health.completed14d', { count: total14d }) })
    const maxDaily = Math.max(1, ...stats.dailyCompleted14d)
    const sparkSvg = svgEl('svg', { width: 220, height: 38, viewBox: '0 0 220 38', class: 'pm-health-sparkline' })
    sparkSvg.appendChild(svgEl('line', { x1: 4, y1: 32, x2: 216, y2: 32, class: 'pm-health-spark-axis' }))
    const coords = stats.dailyCompleted14d.map((val, i) => [
      Math.round((i / 13) * 212) + 4,
      Math.round(32 - (val / maxDaily) * 25)
    ])
    const pts = coords.map(([x, y]) => `${x},${y}`).join(' ')
    const areaPts = `4,32 ${pts} 216,32`
    sparkSvg.appendChild(svgEl('polygon', { points: areaPts, class: 'pm-health-spark-area' }))
    sparkSvg.appendChild(svgEl('polyline', { points: pts, fill: 'none', class: 'pm-health-spark-line' }))
    const last = coords[coords.length - 1]
    if (last) {
      sparkSvg.appendChild(svgEl('circle', { cx: last[0], cy: last[1], r: 2.5, class: 'pm-health-spark-dot' }))
    }
    pop.appendChild(sparkSvg)

    const onDown = (ev: MouseEvent) => {
      if (ev.target instanceof Node && !anchorEl.contains(ev.target)) this.closePopovers()
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation()
        this.closePopovers()
      }
    }
    activeDocument.addEventListener('mousedown', onDown)
    activeDocument.addEventListener('keydown', onKey)
    this.popoverCleanup = () => {
      pop.remove()
      activeDocument.removeEventListener('mousedown', onDown)
      activeDocument.removeEventListener('keydown', onKey)
    }
  }

  private schedulePersistGanttView(): void {
    if (this.persistTimer !== null) window.clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null
      this.persistGanttView()
    }, 300)
  }

  private renderGantt(pendingScroll?: GanttScrollPosition): void {
    if (!this.projectScope) return
    const prevWidth = this.ganttView?.getLabelWidth()
    this.ganttView?.destroy()
    this.ganttHostEl.empty()

    const gantt = new GanttView(
      this.ganttHostEl,
      this.projectScope,
      this.plugin,
      () => this.refreshCurrent(),
      this.query,
      this.granularity,
      this.keyScope,
      this.fields,
      this.zoom,
      this.nonWorkingDays,
      (z, g) => {
        const granChanged = g !== this.granularity
        this.zoom = z
        this.granularity = g
        this.updateDockZoomState()
        if (granChanged) this.schedulePersistGanttView()
      },
      (project, task) => {
        this.openTaskDrawer(project, task)
      },
      () => {
        this.closeAllDrawers()
      }
    )
    if (prevWidth) gantt.setLabelWidth(prevWidth)
    gantt.setCriticalPath(this.criticalPath)
    gantt.setShowBaseline(this.showBaseline)
    gantt.setGroupBy(this.groupBy)
    gantt.setSortBy(this.sortBy)
    if (pendingScroll) gantt.setPendingScroll(pendingScroll)
    this.ganttView = gantt
    gantt.render()
  }

  private persistGanttView(): void {
    if (!this.projectScope) return
    this.plugin.settings.projectFilters[this.projectScope.key] = {
      filter: makeDefaultFilter(),
      activeSavedViewId: null,
      sort: makeDefaultSort(),
      group: makeDefaultGroup(),
      fields: structuredClone(this.fields),
      ganttGranularity: this.granularity,
      nonWorkingDays: structuredClone(this.nonWorkingDays)
    }
    void this.plugin.saveSettings()
  }
}
