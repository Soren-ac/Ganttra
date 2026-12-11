import { type TFile, setIcon } from 'obsidian'
import type PMPlugin from '#main'
import { type Project, type Task, displayName, flattenTasks, t } from '@ganttra/core'
import { type ProjectScope, resolveVaultLinkFile } from '#store'
import { safeAsync } from '@ganttra/ui'
import { formatDocTimestamp } from './TaskInspectorDrawer'

export interface ProjectDocsCallbacks {
  onClose: () => void
  onSelectTask: (project: Project, task: Task) => void
}

interface AggregatedDoc {
  key: string
  title: string
  file: TFile | null
  mtime: number
  sourcePath: string
  links: Array<{ project: Project; task: Task }>
}

/**
 * Slide-over drawer aggregating all task-linked project documents across the active scope,
 * sorted newest-modified first with instant hover preview and clickable task chips.
 */
export class ProjectDocsDrawer {
  readonly el: HTMLElement
  private scope: ProjectScope | null = null
  private filterText = ''

  constructor(
    parentEl: HTMLElement,
    private plugin: PMPlugin,
    private callbacks: ProjectDocsCallbacks
  ) {
    this.el = parentEl.createDiv({
      cls: 'pm-inspector pm-docs-drawer',
      attr: { role: 'complementary', 'aria-label': t('studio.docsHubTitle') }
    })
  }

  get isOpen(): boolean {
    return this.el.hasClass('is-open')
  }

  open(scope: ProjectScope): void {
    this.scope = scope
    this.el.addClass('is-open')
    this.paint(scope)
  }

  sync(scope: ProjectScope | null): void {
    if (!this.isOpen || !scope) return
    this.scope = scope
    this.paint(scope)
  }

  close(silent = false): void {
    this.scope = null
    this.el.removeClass('is-open')
    if (!silent) this.callbacks.onClose()
  }

  private collectDocs(scope: ProjectScope): AggregatedDoc[] {
    const byKey = new Map<string, AggregatedDoc>()
    for (const project of scope.projects) {
      for (const { task } of flattenTasks(project.tasks)) {
        const docs = task.docs ?? []
        if (!docs.length) continue
        const sourcePath = task.filePath ?? project.filePath
        for (const raw of docs) {
          const file = resolveVaultLinkFile(this.plugin.app, raw, sourcePath)
          const key = file ? file.path : `missing:${raw}`
          let entry = byKey.get(key)
          if (!entry) {
            entry = {
              key,
              title: file?.basename ?? displayName(raw),
              file,
              mtime: file ? file.stat.mtime || file.stat.ctime : 0,
              sourcePath,
              links: []
            }
            byKey.set(key, entry)
          }
          if (!entry.links.some((l) => l.task.id === task.id)) {
            entry.links.push({ project, task })
          }
        }
      }
    }
    return [...byKey.values()].sort((a, b) => {
      if (a.file && !b.file) return -1
      if (!a.file && b.file) return 1
      if (b.mtime !== a.mtime) return b.mtime - a.mtime
      return a.title.localeCompare(b.title)
    })
  }

  private paint(scope: ProjectScope): void {
    const prevFocus = this.el.querySelector<HTMLInputElement>('.pm-docs-search')
    const hadFocus = prevFocus !== null && activeDocument.activeElement === prevFocus
    const selStart = prevFocus?.selectionStart ?? null
    const selEnd = prevFocus?.selectionEnd ?? null

    this.el.empty()

    const allDocs = this.collectDocs(scope)

    const head = this.el.createDiv('pm-inspector-head')
    const crumb = head.createDiv('pm-inspector-crumb')
    const icon = crumb.createSpan('pm-docs-head-icon')
    setIcon(icon, 'files')
    crumb.createSpan({ cls: 'pm-inspector-proj-name', text: t('studio.docsHubTitle') })
    if (allDocs.length) {
      crumb.createSpan({ cls: 'pm-inspector-count', text: String(allDocs.length) })
    }

    const closeBtn = head.createEl('button', {
      cls: 'clickable-icon pm-inspector-close',
      attr: { type: 'button', 'aria-label': t('common.close') }
    })
    setIcon(closeBtn, 'x')
    closeBtn.addEventListener('click', () => this.close())

    const body = this.el.createDiv('pm-inspector-body pm-docs-body')

    const searchWrap = body.createDiv('pm-docs-search-wrap')
    const searchInput = searchWrap.createEl('input', {
      type: 'search',
      cls: 'pm-docs-search',
      placeholder: t('studio.docsHubSearch'),
      value: this.filterText
    })
    const listEl = body.createDiv('pm-docs-list')

    const renderList = () => {
      listEl.empty()
      const q = this.filterText.trim().toLowerCase()
      const filtered = q
        ? allDocs.filter(
            (doc) =>
              doc.title.toLowerCase().includes(q) ||
              (doc.file?.path.toLowerCase().includes(q) ?? false) ||
              doc.links.some((l) => l.task.title.toLowerCase().includes(q))
          )
        : allDocs

      if (!filtered.length) {
        listEl.createDiv({ cls: 'pm-inspector-docs-empty', text: t('studio.docsHubEmpty') })
        return
      }

      for (const doc of filtered) {
        const card = listEl.createDiv('pm-docs-card')
        const row = card.createDiv({
          cls: `pm-inspector-doc-row ${doc.file ? '' : 'is-missing'}`,
          attr: { title: doc.file?.path ?? doc.title }
        })
        const docIcon = row.createSpan('pm-inspector-doc-icon')
        setIcon(docIcon, 'file-text')
        row.createSpan({ cls: 'pm-inspector-doc-title', text: doc.title })
        row.createSpan({
          cls: 'pm-inspector-doc-time',
          text: doc.file ? formatDocTimestamp(doc.mtime) : t('studio.inspectorDocMissing')
        })

        if (doc.file) {
          const filePath = doc.file.path
          row.addEventListener(
            'click',
            safeAsync(async () => {
              await this.plugin.openAsMarkdown(filePath)
            })
          )
          row.addEventListener('mouseenter', (e: MouseEvent) => {
            this.plugin.app.workspace.trigger('hover-link', {
              event: e,
              source: 'ganttra',
              hoverParent: this.el,
              targetEl: row,
              linktext: filePath,
              sourcePath: doc.sourcePath
            })
          })
        }

        const chips = card.createDiv('pm-docs-card-tasks')
        for (const { project, task } of doc.links) {
          const chip = chips.createEl('button', {
            cls: 'pm-docs-task-chip',
            attr: { type: 'button', title: task.title }
          })
          chip.createSpan('pm-docs-task-dot').style.setProperty('--pm-chip-color', project.color)
          chip.createSpan({ cls: 'pm-docs-task-title', text: task.title })
          chip.addEventListener('click', () => {
            this.callbacks.onSelectTask(project, task)
          })
        }
      }
    }

    searchInput.addEventListener('input', () => {
      this.filterText = searchInput.value
      renderList()
    })
    renderList()

    if (hadFocus) {
      searchInput.focus()
      if (selStart !== null && selEnd !== null) {
        searchInput.setSelectionRange(selStart, selEnd)
      }
    }
  }
}
