import { MarkdownView, setIcon } from 'obsidian'
import type PMPlugin from '#main'
import { GANTTRA_ICON_ID } from '#ui/brandIcon'
import { FRONTMATTER_KEY, TASK_FRONTMATTER_KEY, isTerminalStatus, t } from '@ganttra/core'
import { resolveVaultLinkFile } from '#store'
import { safeAsync } from '@ganttra/ui'

/**
 * Renders a slim glassmorphic back-link bar at the top of any regular Markdown note
 * that is referenced in `docs` by one or more Ganttra tasks.
 */
export class LinkedNoteBanner {
  constructor(private plugin: PMPlugin) {}

  register(): void {
    this.plugin.registerEvent(this.plugin.app.workspace.on('active-leaf-change', () => this.refreshAll()))
    this.plugin.registerEvent(this.plugin.app.workspace.on('file-open', () => this.refreshAll()))
    this.plugin.register(this.plugin.store.onProjectChanged(() => this.refreshAll()))
    this.plugin.register(this.plugin.index.onChange(() => this.refreshAll()))
    this.refreshAll()
  }

  destroy(): void {
    for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView) {
        leaf.view.contentEl.querySelectorAll('.pm-linked-note-banner').forEach((el) => el.remove())
      }
    }
  }

  refreshAll(): void {
    for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView) {
        this.renderIntoView(leaf.view)
      }
    }
  }

  private renderIntoView(view: MarkdownView): void {
    const contentEl = view.contentEl
    contentEl.querySelectorAll('.pm-linked-note-banner').forEach((el) => el.remove())

    const file = view.file
    if (!file) return

    const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter
    if (fm?.[FRONTMATTER_KEY] || fm?.[TASK_FRONTMATTER_KEY]) return

    const matches: Array<{
      projectPath: string
      projectTitle: string
      projectColor: string
      taskId: string
      taskTitle: string
      status: string
      due: string
      done: boolean
    }> = []

    for (const project of this.plugin.index.projectRefs()) {
      const completeIds = this.plugin.index.completeStatuses(project)
      for (const taskRef of this.plugin.index.taskRefs(project.path)) {
        const docs = taskRef.docs ?? []
        if (taskRef.archived || !docs.length) continue
        const linked = docs.some((raw) => resolveVaultLinkFile(this.plugin.app, raw, taskRef.path)?.path === file.path)
        if (!linked) continue
        matches.push({
          projectPath: project.path,
          projectTitle: project.title,
          projectColor: project.color,
          taskId: taskRef.id,
          taskTitle: taskRef.title,
          status: taskRef.status,
          due: taskRef.due,
          done: completeIds.has(taskRef.status)
        })
      }
    }

    if (!matches.length) return

    const banner = createDiv('pm-linked-note-banner')
    const head = banner.createSpan('pm-linked-note-head')
    setIcon(head.createSpan('pm-linked-note-icon'), GANTTRA_ICON_ID)
    head.createSpan({ text: t('noteBanner.linkedTasks'), cls: 'pm-linked-note-label' })

    const chips = banner.createDiv('pm-linked-note-chips')
    for (const m of matches) {
      const chip = chips.createDiv({ cls: `pm-linked-note-chip ${m.done ? 'is-done' : ''}` })
      chip.style.setProperty('--pm-chip-color', m.projectColor)

      const cb = chip.createEl('button', {
        cls: 'pm-linked-note-check',
        attr: { type: 'button', title: t('codeblock.toggleDoneTip') }
      })
      setIcon(cb, m.done ? 'check-circle-2' : 'circle')
      cb.addEventListener(
        'click',
        safeAsync(async (e: MouseEvent) => {
          e.stopPropagation()
          const loaded = await this.plugin.store.loadProjectByPath(m.projectPath)
          if (!loaded) return
          const statuses = this.plugin.store.configFor(loaded).statuses
          const curDone = isTerminalStatus(m.status, statuses)
          const doneStatus = statuses.find((s) => s.complete)?.id ?? 'done'
          const defaultStatus = statuses.find((s) => !s.complete)?.id ?? 'todo'
          await this.plugin.store.updateTask(loaded, m.taskId, {
            status: curDone ? defaultStatus : doneStatus,
            progress: curDone ? 0 : 100
          })
          this.refreshAll()
        })
      )

      const titleBtn = chip.createEl('button', {
        cls: 'pm-linked-note-open',
        text: `${m.projectTitle} · ${m.taskTitle}`,
        attr: { type: 'button', title: t('noteBanner.openInGantt') }
      })
      if (m.due) {
        chip.createSpan({ cls: 'pm-linked-note-due', text: m.due })
      }
      titleBtn.addEventListener(
        'click',
        safeAsync(() => this.plugin.router.openTaskInStudio(m.projectPath, m.taskId))
      )
    }

    contentEl.prepend(banner)
  }
}
