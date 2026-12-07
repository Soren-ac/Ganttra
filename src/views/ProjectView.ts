import { ItemView, Menu, Scope, WorkspaceLeaf, setIcon } from 'obsidian'
import type PMPlugin from '#main'
import { GANTTRA_ICON_ID } from '#ui/brandIcon'
import { addTabPageItems, refreshTabTitle } from '#ui/tab'
import {
  type FilterState,
  type GanttGranularity,
  type NonWorkingDays,
  type Project,
  type TaskQuery,
  type ViewFields,
  dueUrgency,
  findTaskById,
  flattenTasks,
  isTerminalStatus,
  makeDefaultFilter,
  makeDefaultGroup,
  makeDefaultSort,
  t
} from '@ganttra/core'
import { ProjectScope, resolveScopePaths, scopeKey, type ScopeSpec } from '#store'
import { renderGlyph, resolveAdaptiveZoom, safeAsync } from '@ganttra/ui'
import { openImportModal, openProjectCreate } from '#ui/ModalFactory'
import type { ExportViewState } from '../export/snapshot'
import { exportViewAsHtml } from '../export/exportView'
import { setAllCollapsed } from './collapse'
import { GanttView } from './gantt/GanttView'
import { TaskInspectorDrawer } from './gantt/TaskInspectorDrawer'
import { ProjectSettingsDrawer } from './gantt/ProjectSettingsDrawer'

export const PM_PROJECT_VIEW_TYPE = 'ganttra-project'

interface ProjectViewState {
  scope?: ScopeSpec
  filePath?: string
  focusTaskId?: string
  openProjectSettings?: boolean
  [key: string]: unknown
}

type QuickFilterMode = 'all' | 'active' | 'done'

const STUDIO_SCALES: GanttGranularity[] = ['day', 'week', 'month', 'quarter']

function specOf(state: ProjectViewState): ScopeSpec | null {
  if (state.scope) return state.scope
  if (state.filePath) return { kind: 'project', path: state.filePath }
  return null
}

function buildQuickFilter(mode: QuickFilterMode, statuses: { id: string; complete: boolean }[]): FilterState {
  const base = makeDefaultFilter()
  if (mode === 'all') return base
  const doneIds = statuses.filter((s) => s.complete).map((s) => s.id)
  if (!doneIds.length) return base
  return {
    ...base,
    conditions: [{ field: 'status', op: mode === 'active' ? 'none' : 'any', value: doneIds }]
  }
}

export class ProjectView extends ItemView {
  plugin: PMPlugin
  projectScope: ProjectScope | null = null
  private spec: ScopeSpec | null = null
  private query: TaskQuery = { filter: makeDefaultFilter(), text: '' }
  private quickMode: QuickFilterMode = 'all'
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
  private dockZoomValEl: HTMLButtonElement | null = null
  private dockScaleBtns = new Map<GanttGranularity, HTMLButtonElement>()
  private persistTimer: number | null = null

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

    return Promise.resolve()
  }

  onClose(): Promise<void> {
    if (this.persistTimer !== null) {
      window.clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.ganttView?.destroy()
    this.ganttView = null
    return Promise.resolve()
  }

  redraw(): void {
    this.projectScope?.invalidate()
    this.renderAll()
  }

  private syncDrawerClass(): void {
    const open = Boolean(this.inspector?.isOpen || this.projectDrawer?.isOpen)
    this.studioBodyEl.toggleClass('has-drawer', open)
  }

  private openTaskDrawer(project: Project, task: ReturnType<typeof findTaskById>): void {
    if (!task) return
    this.projectDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(task.id)
    this.inspector?.open(project, task)
    this.syncDrawerClass()
  }

  private openProjectSettingsDrawer(project: Project): void {
    this.inspector?.close(true)
    this.ganttView?.setSelectedTaskId(null)
    this.projectDrawer?.open(project)
    this.syncDrawerClass()
  }

  private closeAllDrawers(): void {
    this.inspector?.close(true)
    this.projectDrawer?.close(true)
    this.ganttView?.setSelectedTaskId(null)
    this.syncDrawerClass()
  }

  private async loadScope(): Promise<void> {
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
    this.renderAll()
  }

  private async reloadKeepingScroll(): Promise<void> {
    const pos = this.ganttView?.getScrollPosition()
    await this.loadScope()
    if (pos && this.ganttView) {
      this.ganttView.setPendingScroll(pos)
    }
  }

  private async refreshCurrent(): Promise<void> {
    if (!this.projectScope) return
    this.projectScope.invalidate()
    const accent = this.projectScope.primary?.color ?? 'var(--interactive-accent)'
    this.contentEl.style.setProperty('--pm-studio-accent', accent)
    this.renderHeader()
    this.renderDock()
    this.ganttView?.refresh()
    this.inspector?.sync(this.projectScope.primary)
    this.projectDrawer?.sync(this.projectScope.primary)
  }

  private renderEmpty(): void {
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
    const btn = this.emptyEl.createEl('button', {
      cls: 'mod-cta pm-studio-cta',
      text: t('studio.newProject'),
      attr: { type: 'button' }
    })
    btn.addEventListener('click', () => openProjectCreate(this.plugin))
  }

  private renderAll(): void {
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
    this.renderGantt()
  }

  /**
   * Single-row 48px Aurora Command Bar: Project Switcher Pills + Quick Filter + Search + Live KPI + Actions.
   */
  private renderHeader(): void {
    if (!this.projectScope) return
    const scope = this.projectScope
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

    // Right: Compact Filter Pills + Search + KPI Pill + Overflow Menu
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
        this.query = {
          filter: buildQuickFilter(mode, scope.config.statuses),
          text: this.query.text
        }
        this.renderHeader()
        this.ganttView?.refresh()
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
      this.ganttView?.refresh()
    })

    // Live KPI Pill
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

    const kpi = rightSide.createDiv('pm-studio-kpi')
    const barTrack = kpi.createDiv('pm-studio-kpi-bar')
    barTrack.createDiv('pm-studio-kpi-fill').style.setProperty('--pm-progress-scale', String(pct / 100))
    kpi.createSpan({ cls: 'pm-studio-kpi-pct', text: `${pct}%` })
    kpi.createSpan({ cls: 'pm-studio-kpi-meta', text: `${done}/${total}` })
    if (overdue > 0) {
      kpi.createSpan({ cls: 'pm-studio-kpi-alert', text: t('studio.kpiOverdue', { count: overdue }) })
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
          .setTitle(t('commands.exportViewHtml'))
          .setIcon('share')
          .onClick(
            safeAsync(async () => {
              await exportViewAsHtml(this.plugin, this)
            })
          )
      )
      menu.addItem((item) =>
        item
          .setTitle(t('gantt.collapseAll'))
          .setIcon('chevrons-down-up')
          .onClick(
            safeAsync(async () => {
              setAllCollapsed(this.plugin.settings, scope.projects, true)
              await this.plugin.saveSettings()
              this.ganttView?.refresh()
            })
          )
      )
      menu.addItem((item) =>
        item
          .setTitle(t('gantt.expandAll'))
          .setIcon('chevrons-up-down')
          .onClick(
            safeAsync(async () => {
              setAllCollapsed(this.plugin.settings, scope.projects, false)
              await this.plugin.saveSettings()
              this.ganttView?.refresh()
            })
          )
      )
      menu.showAtMouseEvent(e)
    })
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

    const todayBtn = this.dockEl.createEl('button', {
      cls: 'pm-studio-today-btn',
      attr: { type: 'button' }
    })
    todayBtn.createSpan('pm-studio-today-dot')
    todayBtn.createSpan({ text: t('studio.todayPill') })
    todayBtn.addEventListener('click', () => this.ganttView?.scrollToToday())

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

  /** Updates Dock scale pill and zoom % badge in-place so continuous wheel zoom never flickers. */
  private updateDockZoomState(): void {
    this.dockZoomValEl?.setText(`${this.zoom}%`)
    for (const [scale, btn] of this.dockScaleBtns) {
      btn.toggleClass('is-active', scale === this.granularity)
    }
  }

  private schedulePersistGanttView(): void {
    if (this.persistTimer !== null) window.clearTimeout(this.persistTimer)
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null
      this.persistGanttView()
    }, 300)
  }

  private renderGantt(): void {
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
