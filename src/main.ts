import { MarkdownView, Notice, Platform, Plugin, WorkspaceLeaf, type ViewState } from 'obsidian'
import {
  DEFAULT_PALETTE_COLOR,
  DEFAULT_SETTINGS,
  addDays,
  defaultPriorities,
  defaultStatuses,
  makeDefaultGroup,
  makeTask,
  hydrateFilter,
  hydrateSort,
  legacyBoardFields,
  type PMSettings,
  type Project,
  type Task,
  flattenTasks,
  localApiPortFor,
  readColor,
  setDateFormat,
  t,
  tn,
  today
} from '@ganttra/core'
import {
  ProjectStore,
  VaultIndex,
  fileToWikilink,
  resolveVaultLinkFile,
  type ProjectRef,
  type TaskSource
} from './store'
import { tokenMatches } from '@ganttra/api'
import { safeAsync } from '@ganttra/ui'
import { around } from 'monkey-around'
import { installObsidianPlatform } from './platform'
import { PMSettingTab } from './settings'
import { GANTTRA_ICON_ID, registerGanttraIcon } from '#ui/brandIcon'
import { ProjectView, PM_PROJECT_VIEW_TYPE } from './views/ProjectView'
import { PMViewRouter } from './views/PMViewRouter'
import { openProjectCreate, openProjectPicker, openTaskPicker, openImportModal } from './ui/ModalFactory'
import { Notifier } from './components/Notifier'
import { AutoArchiver } from './components/AutoArchiver'
import { IdRepair } from './components/IdRepair'
import { migrateBoardCardConfig, migrateProjects, migrateProjectLayout, migrateTaskRefs } from './migration'
import { LocalApi } from './api/LocalApi'
import { exportScopeAsIcs } from './export/exportIcs'
import { copyMermaidGantt, exportGanttAsSvg } from './export/exportMermaidSvg'
import { copyProgressMarkdown, copyWeeklyReportMarkdown } from './export/exportMarkdown'
import { exportGanttAsPng } from './export/exportPng'
import { exportViewAsHtml } from './export/exportView'
import { importChecklistFromActiveNote } from './integrations/checklistImport'
import { createSampleProject } from './store/sampleProject'
import { promptAndShiftProject } from './store/shiftProject'
import { promptCreateProjectFromTemplate, saveProjectAsTemplate } from './store/templates'
import { renderGanttraCodeBlock } from './views/GanttCodeBlock'
import { LinkedNoteBanner } from './views/LinkedNoteBanner'
import { generateToken, LocalApiServer } from './api/LocalApiServer'

export interface UndoEntry {
  label?: string
  undo: () => Promise<void>
  redo: () => Promise<void>
}

export default class PMPlugin extends Plugin {
  settings: PMSettings = { ...DEFAULT_SETTINGS }
  store!: TaskSource
  index!: VaultIndex
  notifier!: Notifier
  autoArchiver!: AutoArchiver
  idRepair!: IdRepair
  router!: PMViewRouter
  localApi!: LocalApiServer
  linkedNoteBanner!: LinkedNoteBanner
  /** Leaves sent to the markdown editor for a note, which the swap leaves alone while they show it. */
  private markdownEscapes = new WeakMap<WorkspaceLeaf, string>()
  private viewRefreshScheduled = false
  undoStack: UndoEntry[] = []
  redoStack: UndoEntry[] = []
  private undoListeners = new Set<() => void>()

  onUndoChange(listener: () => void): () => void {
    this.undoListeners.add(listener)
    return () => this.undoListeners.delete(listener)
  }

  private emitUndoChange(): void {
    this.undoListeners.forEach((fn) => fn())
  }

  pushUndo(entry: UndoEntry): void {
    this.undoStack.push(entry)
    if (this.undoStack.length > 20) this.undoStack.shift()
    this.redoStack = []
    this.emitUndoChange()
  }

  async undoLastAction(): Promise<void> {
    const entry = this.undoStack.pop()
    if (!entry) {
      this.showNotice(t('studio.undoEmpty'))
      return
    }
    await entry.undo()
    this.redoStack.push(entry)
    this.emitUndoChange()
    this.showNotice(entry.label ? t('studio.undoDoneLabel', { label: entry.label }) : t('studio.undoDone'))
  }

  async redoLastAction(): Promise<void> {
    const entry = this.redoStack.pop()
    if (!entry) {
      this.showNotice(t('studio.redoEmpty'))
      return
    }
    await entry.redo()
    this.undoStack.push(entry)
    this.emitUndoChange()
    this.showNotice(entry.label ? t('studio.redoDoneLabel', { label: entry.label }) : t('studio.redoDone'))
  }

  async onload(): Promise<void> {
    installObsidianPlatform()
    await this.loadSettings()
    setDateFormat(this.settings.dateFormat)
    this.index = new VaultIndex(this.app, () => this.settings)
    // The first sweep can run against a half-filled metadata cache, so it runs again once
    // the index has caught up. Everything in it is safe to repeat.
    this.index.register(this, () => {
      void this.startupSweep()
    })
    this.store = new ProjectStore(this.app, () => this.settings, this.index)
    this.store.registerVaultSync(this)
    this.notifier = new Notifier(this)
    this.autoArchiver = new AutoArchiver(this)
    this.idRepair = new IdRepair(this)
    this.router = new PMViewRouter(this)
    this.linkedNoteBanner = new LinkedNoteBanner(this)
    const api = new LocalApi(this)
    this.register(api.attach())
    this.localApi = new LocalApiServer(
      {
        info: { name: 'Ganttra', version: this.manifest.version },
        authorize: (token) => (tokenMatches(token, this.settings.localApiToken) ? api : null)
      },
      () => this.settings.localApiPort
    )

    this.registerView(PM_PROJECT_VIEW_TYPE, (leaf) => new ProjectView(leaf, this))
    this.registerNoteSwap()

    this.app.workspace.onLayoutReady(
      safeAsync(async () => {
        this.index.build()
        await this.startupSweep()
        await this.syncLocalApi()
      })
    )

    registerGanttraIcon()
    this.addRibbonIcon(GANTTRA_ICON_ID, t('ribbon.openProjects'), async () => {
      await this.router.openStudio()
    })

    this.addCommand({
      id: 'open-projects',
      name: t('commands.openProjects'),
      callback: () => {
        void this.router.openStudio()
      }
    })

    this.addCommand({
      id: 'new-project',
      name: t('commands.newProject'),
      callback: () => {
        openProjectCreate(this)
      }
    })

    this.addCommand({
      id: 'new-task',
      name: t('commands.newTask'),
      callback: () => {
        this.pickProjectThenCreateTask(null)
      }
    })

    this.addCommand({
      id: 'undo-last-action',
      name: t('commands.undo'),
      callback: () => {
        void this.undoLastAction()
      }
    })

    this.addCommand({
      id: 'redo-last-action',
      name: t('commands.redo'),
      callback: () => {
        void this.redoLastAction()
      }
    })

    this.addCommand({
      id: 'open-all-projects',
      name: t('commands.openAllProjects'),
      callback: () => {
        void this.router.openScope({ kind: 'vault' })
      }
    })

    this.addCommand({
      id: 'rebuild-project-index',
      name: t('commands.rebuildIndex'),
      callback: () => {
        this.index.build()
        this.showNotice(tn('commands.rebuildIndexDone', this.index.projectRefs(true).length))
      }
    })

    this.addCommand({
      id: 'import-notes-as-tasks',
      name: t('commands.importNotes'),
      callback: () => {
        this.importNotes()
      }
    })

    this.addCommand({
      id: 'create-task-from-selection',
      name: t('commands.taskFromSelection'),
      editorCheckCallback: (checking, editor) => {
        const selection = editor.getSelection().trim()
        if (!selection) return false
        if (checking) return true
        this.createTaskFromText(selection)
        return true
      }
    })

    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        const selection = editor.getSelection().trim()
        if (!selection) return
        menu.addItem((item) =>
          item
            .setTitle(t('commands.taskFromSelection'))
            .setIcon('list-plus')
            .onClick(() => this.createTaskFromText(selection))
        )
      })
    )

    this.addCommand({
      id: 'export-view-html',
      name: t('commands.exportViewHtml'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope?.primary) return false
        if (checking) return true
        safeAsync(async () => {
          await exportViewAsHtml(this, view)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'export-view-png',
      name: t('commands.exportViewPng'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope?.primary) return false
        if (checking) return true
        safeAsync(async () => {
          await exportGanttAsPng(this, view)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'copy-progress-markdown',
      name: t('commands.copyProgressMarkdown'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(async () => {
          if (view.projectScope) await copyProgressMarkdown(view.projectScope)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'copy-weekly-report',
      name: t('commands.copyWeeklyReport'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(async () => {
          if (view.projectScope) await copyWeeklyReportMarkdown(view.projectScope)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'resolve-conflicts',
      name: t('commands.resolveConflicts'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(() => view.resolveScheduleConflicts())()
        return true
      }
    })

    this.addCommand({
      id: 'copy-code-block',
      name: t('commands.copyCodeBlock'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(() => view.copyCurrentCodeBlock())()
        return true
      }
    })

    this.addCommand({
      id: 'create-sample-project',
      name: t('commands.createSampleProject'),
      callback: () => {
        safeAsync(async () => {
          const project = await createSampleProject(this)
          await this.router.openProjectByPath(project.filePath)
        })()
      }
    })

    this.addCommand({
      id: 'save-baseline',
      name: t('commands.saveBaseline'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(() => view.saveBaseline())()
        return true
      }
    })

    this.addCommand({
      id: 'toggle-baseline',
      name: t('commands.toggleBaseline'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        view.toggleBaseline()
        return true
      }
    })

    this.addCommand({
      id: 'clear-baseline',
      name: t('commands.clearBaseline'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(() => view.clearBaseline())()
        return true
      }
    })

    this.addCommand({
      id: 'export-ics',
      name: t('commands.exportIcs'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(async () => {
          if (view.projectScope) await exportScopeAsIcs(this, view.projectScope)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'save-project-template',
      name: t('commands.saveAsTemplate'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        const primary = view?.projectScope?.primary
        if (!primary) return false
        if (checking) return true
        safeAsync(async () => {
          await saveProjectAsTemplate(this, primary)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'create-project-from-template',
      name: t('commands.createFromTemplate'),
      callback: () => {
        safeAsync(async () => {
          const project = await promptCreateProjectFromTemplate(this)
          if (project) await this.router.openProjectByPath(project.filePath)
        })()
      }
    })

    this.addCommand({
      id: 'link-active-note-to-task',
      name: t('commands.linkActiveNoteToTask'),
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile()
        if (!activeFile) {
          this.showNotice(t('studio.linkNoteNoActive'))
          return
        }
        this.pickProject((project) => {
          const flat = flattenTasks(project.tasks)
          if (!flat.length) {
            this.showNotice(t('picker.noTasks'))
            return
          }
          openTaskPicker(
            this,
            flat.map((f) => f.task),
            safeAsync(async (task) => {
              const sourcePath = task.filePath ?? project.filePath
              const rawDocs = task.docs ?? []
              const link = fileToWikilink(this.app, activeFile, sourcePath)
              const exists = rawDocs.some(
                (r) => r === link || resolveVaultLinkFile(this.app, r, sourcePath)?.path === activeFile.path
              )
              if (exists) {
                this.showNotice(t('studio.linkNoteDuplicate', { note: activeFile.basename, task: task.title }))
                return
              }
              await this.store.updateTask(project, task.id, { docs: [...rawDocs, link] })
              this.showNotice(t('studio.linkNoteSuccess', { note: activeFile.basename, task: task.title }))
            })
          )
        }, true)
      }
    })

    this.addCommand({
      id: 'export-view-svg',
      name: t('commands.exportViewSvg'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope?.primary) return false
        if (checking) return true
        safeAsync(async () => {
          await exportGanttAsSvg(this, view)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'copy-mermaid',
      name: t('commands.copyMermaid'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        if (!view?.projectScope) return false
        if (checking) return true
        safeAsync(async () => {
          if (view.projectScope) await copyMermaidGantt(view.projectScope)
        })()
        return true
      }
    })

    this.addCommand({
      id: 'shift-project',
      name: t('commands.shiftProject'),
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ProjectView)
        const primary = view?.projectScope?.primary
        if (!primary) return false
        if (checking) return true
        safeAsync(() => promptAndShiftProject(this, primary, async () => view.redraw()))()
        return true
      }
    })

    this.addCommand({
      id: 'import-checklist',
      name: t('commands.importChecklist'),
      callback: () => {
        const mdView = this.app.workspace.getActiveViewOfType(MarkdownView)
        const file = mdView?.file ?? this.app.workspace.getActiveFile()
        if (!file) {
          this.showNotice(t('studio.linkNoteNoActive'))
          return
        }
        this.pickProject((project) => {
          safeAsync(async () => {
            const selection = mdView?.editor?.getSelection()
            const content = selection?.trim() ? selection : await this.app.vault.cachedRead(file)
            await importChecklistFromActiveNote(this, project, file, content)
          })()
        }, true)
      }
    })

    this.registerMarkdownCodeBlockProcessor('ganttra', (source, el, ctx) => {
      renderGanttraCodeBlock(this, source, el, ctx)
    })

    this.addSettingTab(new PMSettingTab(this.app, this))
    this.linkedNoteBanner.register()
    this.notifier.start()
    this.autoArchiver.start()
    this.idRepair.start()
  }

  onunload(): void {
    this.linkedNoteBanner?.destroy()
    this.notifier.stop()
    void this.localApi.stop()
  }

  /** Brings the local API in line with the settings. Mobile has nothing to run. */
  async syncLocalApi(): Promise<void> {
    if (!Platform.isDesktopApp) return
    if (!this.settings.localApiEnabled) {
      await this.localApi.stop()
      return
    }
    try {
      await this.localApi.restart()
    } catch (err: unknown) {
      console.error('[PM] local API failed to start', err)
      new Notice(t('localApi.listenFailed', { port: this.settings.localApiPort }))
    }
  }

  /** Opens a note in Obsidian's own editor, in a new tab unless given a leaf, where the swap leaves it alone. */
  async openAsMarkdown(path: string, leaf?: WorkspaceLeaf): Promise<void> {
    const file = this.app.vault.getFileByPath(path)
    if (!file) return
    const target = leaf ?? this.app.workspace.getLeaf('tab')
    this.markdownEscapes.set(target, path)
    await target.openFile(file)
  }

  /** Opens project notes directly in Gantt Studio before a markdown view is built. */
  private registerNoteSwap(): void {
    const swapped = (leaf: WorkspaceLeaf, viewState: ViewState): ViewState => this.swappedViewState(leaf, viewState)
    this.register(
      around(WorkspaceLeaf.prototype, {
        setViewState: (next) =>
          function (this: WorkspaceLeaf, viewState: ViewState, eState?: unknown) {
            return next.call(this, swapped(this, viewState), eState)
          }
      })
    )
  }

  private swappedViewState(leaf: WorkspaceLeaf, viewState: ViewState): ViewState {
    const path = viewState.state?.file
    if (viewState.type !== 'markdown' || typeof path !== 'string') return viewState
    const escaped = this.markdownEscapes.get(leaf)
    if (escaped === path) return viewState
    if (escaped) this.markdownEscapes.delete(leaf)
    const file = this.app.vault.getFileByPath(path)
    const frontmatter = file ? this.app.metadataCache.getFileCache(file)?.frontmatter : undefined
    if (frontmatter?.['pm-project'] === true) return { ...viewState, ...this.router.projectLinkViewState(path) }
    return viewState
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<PMSettings> | null
    // Cloned: a shallow merge would hand the live settings the very arrays and objects
    // DEFAULT_SETTINGS holds, and the first edit would write into the defaults.
    this.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), saved ?? {})
    if (!saved?.statuses?.length) this.settings.statuses = defaultStatuses()
    if (!saved?.priorities?.length) this.settings.priorities = defaultPriorities()
    if (!this.settings.projectFilters) this.settings.projectFilters = {}
    if (!this.settings.scopeViews) this.settings.scopeViews = {}
    if (!this.settings.collapsedTasks) this.settings.collapsedTasks = {}
    if (!this.settings.collapsedProjects) this.settings.collapsedProjects = []
    if (!this.settings.excludedFolders) this.settings.excludedFolders = []

    let migrated = false
    // Filters were keyed by project path before a view could cover several projects.
    for (const key of Object.keys(this.settings.projectFilters)) {
      if (key.includes(':')) continue
      this.settings.projectFilters[`project:${key}`] = this.settings.projectFilters[key]
      Reflect.deleteProperty(this.settings.projectFilters, key)
      migrated = true
    }

    // Sort was held by the table alone and had one key, the timeline scale was one setting
    // for every view, a filter was a fixed set of facets before it became conditions, and
    // what a board card shows was two settings.
    const legacyBoard = (saved ?? {}) as { kanbanShowSubtasks?: boolean; kanbanShowDescriptionPreview?: boolean }
    const legacyBoardKeys = ['kanbanShowSubtasks', 'kanbanShowDescriptionPreview']
    if (legacyBoardKeys.some((key) => key in this.settings)) {
      this.settings.defaultFields = legacyBoardFields(
        !!legacyBoard.kanbanShowSubtasks,
        !!legacyBoard.kanbanShowDescriptionPreview
      )
      for (const key of legacyBoardKeys) Reflect.deleteProperty(this.settings, key)
      migrated = true
    }
    for (const entry of Object.values(this.settings.projectFilters)) {
      if (!Array.isArray(entry.filter.conditions)) {
        entry.filter = hydrateFilter(entry.filter)
        migrated = true
      }
      if (!Array.isArray(entry.sort)) {
        entry.sort = hydrateSort(entry as unknown as Record<string, unknown>)
        Reflect.deleteProperty(entry, 'sortKey')
        Reflect.deleteProperty(entry, 'sortDir')
        migrated = true
      }
      if (!entry.group) {
        entry.group = makeDefaultGroup()
        migrated = true
      }
      if (!entry.fields) {
        entry.fields = structuredClone(this.settings.defaultFields)
        migrated = true
      }
      if (!entry.ganttGranularity) {
        entry.ganttGranularity = this.settings.ganttGranularity
        migrated = true
      }
      if (!entry.nonWorkingDays) {
        entry.nonWorkingDays = {}
        migrated = true
      }
    }

    for (const view of Object.values(this.settings.scopeViews).flat()) {
      if (!Array.isArray(view.filter.conditions)) {
        view.filter = hydrateFilter(view.filter)
        migrated = true
      }
      if (!Array.isArray(view.sort)) {
        view.sort = hydrateSort(view as unknown as Record<string, unknown>)
        Reflect.deleteProperty(view, 'sortKey')
        Reflect.deleteProperty(view, 'sortDir')
        migrated = true
      }
    }

    for (const s of this.settings.statuses) {
      if (s.complete === undefined) {
        s.complete = s.id === 'done' || s.id === 'cancelled'
        migrated = true
      }
    }

    for (const entry of [...this.settings.statuses, ...this.settings.priorities]) {
      const color = readColor(entry.color) ?? DEFAULT_PALETTE_COLOR
      if (color === entry.color) continue
      entry.color = color
      migrated = true
    }

    // ganttHideDone was a global toggle, now expressed as a per-project status filter.
    const legacy = (saved ?? {}) as { ganttHideDone?: boolean }
    if (legacy.ganttHideDone === true) {
      const nonTerminal = this.settings.statuses.filter((s) => !s.complete).map((s) => s.id)
      for (const entry of Object.values(this.settings.projectFilters)) {
        if (!entry.filter.conditions.some((condition) => condition.field === 'status')) {
          entry.filter.conditions.push({ field: 'status', op: 'any', value: nonTerminal })
        }
      }
      migrated = true
    }

    if (saved?.localApiPort === undefined) {
      this.settings.localApiPort = localApiPortFor(this.app.vault.getName())
      migrated = true
    }

    if (!this.settings.localApiToken) {
      this.settings.localApiToken = generateToken()
      migrated = true
    }

    // A fresh install has no update to announce.
    if (!saved) {
      this.settings.lastSeenVersion = this.manifest.version
      migrated = true
    }

    if (migrated) await this.saveSettings()
  }

  /**
   * A scope key is `vault`, or a kind and a path. Only the path-bearing ones can go
   * stale, and a key that names no path at all is kept rather than guessed at.
   */
  private scopeKeyResolves(key: string): boolean {
    const separator = key.indexOf(':')
    if (separator === -1) return true
    return key
      .slice(separator + 1)
      .split('|')
      .every((path) => path === '' || this.app.vault.getAbstractFileByPath(path) !== null)
  }

  /** Flags the note; sub-projects follow it without a write of their own. */
  async setProjectArchived(path: string, archived: boolean): Promise<void> {
    const project = await this.store.loadProjectByPath(path)
    if (!project) return
    await this.store.updateProject(project, { archived: archived || undefined })
    this.showNotice(t(archived ? 'project.archived' : 'project.unarchived', { title: project.title }))
  }

  /** The startup work that reads the index: migration, pruning, and the first due and archive sweeps. */
  private async startupSweep(): Promise<void> {
    await migrateProjects(this)
    await migrateProjectLayout(this)
    await migrateTaskRefs(this)
    await migrateBoardCardConfig(this)
    await this.idRepair.check()
    await this.cleanupStaleProjectFilters()
    this.notifier.check()
    await this.autoArchiver.check()
  }

  async cleanupStaleProjectFilters(): Promise<void> {
    const filters = this.settings.projectFilters
    const cleaned: typeof filters = {}
    let dirty = false
    for (const [key, entry] of Object.entries(filters)) {
      if (this.scopeKeyResolves(key)) {
        cleaned[key] = entry
      } else {
        dirty = true
      }
    }
    const cleanedScopeViews: typeof this.settings.scopeViews = {}
    for (const [key, views] of Object.entries(this.settings.scopeViews)) {
      if (this.scopeKeyResolves(key)) {
        cleanedScopeViews[key] = views
      } else {
        dirty = true
      }
    }
    const cleanedCollapsed: typeof this.settings.collapsedTasks = {}
    for (const [path, ids] of Object.entries(this.settings.collapsedTasks)) {
      if (!this.app.vault.getAbstractFileByPath(path)) {
        dirty = true
        continue
      }
      // Only a project the index has tasks for can show that a collapsed id is gone.
      const known = this.index.taskRefs(path)
      if (!known.length) {
        cleanedCollapsed[path] = ids
        continue
      }
      const live = new Set(known.map((ref) => ref.id))
      const kept = ids.filter((id) => live.has(id))
      if (kept.length !== ids.length) dirty = true
      cleanedCollapsed[path] = kept
    }
    const collapsedProjects = this.settings.collapsedProjects.filter((path) =>
      this.app.vault.getAbstractFileByPath(path)
    )
    if (collapsedProjects.length !== this.settings.collapsedProjects.length) dirty = true
    if (dirty) {
      this.settings.projectFilters = cleaned
      this.settings.scopeViews = cleanedScopeViews
      this.settings.collapsedTasks = cleanedCollapsed
      this.settings.collapsedProjects = collapsedProjects
      await this.saveSettings()
    }
  }

  isProjectCollapsed(path: string): boolean {
    return this.settings.collapsedProjects.includes(path)
  }

  async toggleProjectCollapsed(path: string): Promise<void> {
    const collapsed = this.settings.collapsedProjects
    const at = collapsed.indexOf(path)
    if (at === -1) collapsed.push(path)
    else collapsed.splice(at, 1)
    await this.saveSettings()
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings)
  }

  showNotice(msg: string, duration = 3000): void {
    new Notice(msg, duration)
  }

  /**
   * A settings edit changed a palette or how a view draws itself. Nothing in the vault
   * moved, so the store's own change events say nothing about it. Coalesced, because a
   * list editor persists on every keystroke.
   */
  refreshViews(): void {
    if (this.viewRefreshScheduled) return
    this.viewRefreshScheduled = true
    window.setTimeout(() => {
      this.viewRefreshScheduled = false
      for (const leaf of this.app.workspace.getLeavesOfType(PM_PROJECT_VIEW_TYPE)) {
        if (leaf.view instanceof ProjectView) leaf.view.redraw()
      }
    }, 0)
  }

  /**
   * Offers every project in the vault, loading only the one chosen. `autoSelectSingle`
   * skips a picker that would have exactly one entry.
   */
  private pickProject(onChoose: (project: Project) => void, autoSelectSingle: boolean): void {
    const refs = this.index.projectRefs()
    if (!refs.length) {
      this.showNotice(this.index.ready ? t('picker.noProjects') : t('picker.indexing'))
      return
    }
    const choose = (ref: ProjectRef): void => {
      void (async () => {
        const project = await this.store.loadProjectByPath(ref.path)
        if (!project) {
          this.showNotice(t('picker.openFailed', { title: ref.title }))
          return
        }
        onChoose(project)
      })()
    }
    if (autoSelectSingle && refs.length === 1) choose(refs[0])
    else openProjectPicker(this, refs, choose)
  }

  /** Picks a project, then a parent when creating a subtask, before opening it in Studio. */
  private pickProjectThenCreateTask(mode: null | 'pick-parent'): void {
    this.pickProject((project) => {
      if (mode === 'pick-parent') {
        const flat = flattenTasks(project.tasks)
        if (!flat.length) {
          this.showNotice(t('picker.noTasks'))
          return
        }
        openTaskPicker(
          this,
          flat.map((f) => f.task),
          (parentTask) => {
            void this.createTaskAndInspect(project, parentTask.id)
          }
        )
      } else {
        void this.createTaskAndInspect(project, null)
      }
    }, false)
  }

  private async createTaskAndInspect(
    project: Project,
    parentId: string | null,
    defaults?: Partial<Task>
  ): Promise<void> {
    const start = today().toString()
    const due = addDays(start, 2)
    const task = makeTask({
      type: parentId ? 'subtask' : 'task',
      start,
      due,
      ...defaults
    })
    await this.store.insertTask(project, task, parentId)
    await this.router.openTaskInStudio(project.filePath, task.id)
  }

  /** Creates a task pre-filled from selected text and opens it in Studio. */
  private createTaskFromText(text: string): void {
    const trimmed = text.trim()
    if (!trimmed) return

    const newlineIdx = trimmed.indexOf('\n')
    const defaults: Partial<Task> =
      newlineIdx === -1
        ? { title: trimmed }
        : { title: trimmed.slice(0, newlineIdx).trim(), description: trimmed.slice(newlineIdx + 1).trim() }

    this.pickProject((project) => {
      void this.createTaskAndInspect(project, null, defaults)
    }, true)
  }

  private importNotes(): void {
    const activeLeaves = this.app.workspace.getLeavesOfType(PM_PROJECT_VIEW_TYPE)
    let activeProject: Project | null = null

    for (const leaf of activeLeaves) {
      if (!(leaf.view instanceof ProjectView)) continue
      if (leaf.view.project) {
        activeProject = leaf.view.project
        break
      }
    }

    if (activeProject) {
      const project = activeProject
      const onImportComplete = async () => {
        await this.router.openProjectByPath(project.filePath)
      }
      openImportModal(this, activeProject, onImportComplete)
      return
    }

    this.pickProject((project) => {
      const onImportComplete = async () => {
        await this.router.openProjectByPath(project.filePath)
      }
      openImportModal(this, project, onImportComplete)
    }, false)
  }
}
