import { Menu } from 'obsidian'
import {
  AvatarStack,
  Chip,
  CollapseToggle,
  IconButton,
  ROW_HEIGHT,
  renderProjectChip,
  renderStatusDot,
  safeAsync
} from '@ganttra/ui'
import type PMPlugin from '#main'
import { type Project, type StatusConfig, type Task, addDays, displayName, makeTask, t, tn, today } from '@ganttra/core'
import { type ProjectScope, type TaskRef, personColor } from '#store'
import { openTaskByPath } from '#ui/ModalFactory'
import { toggleCollapsed } from '../collapse'

export interface LabelContext {
  plugin: PMPlugin
  scope: ProjectScope
  statuses: StatusConfig[]
  collapsedIds: ReadonlySet<string>
  hasHierarchy: boolean
  selectedTaskId: string | null
  onSelectTask: (project: Project, task: Task) => void
  onRefresh: () => Promise<void>
}

function nextStatus(currentId: string, statuses: StatusConfig[]): StatusConfig | undefined {
  if (!statuses.length) return undefined
  const idx = statuses.findIndex((s) => s.id === currentId)
  return statuses[(idx + 1) % statuses.length]
}

function openInlineRename(titleEl: HTMLElement, task: Task, project: Project, ctx: LabelContext): void {
  const input = createEl('input', {
    type: 'text',
    cls: 'pm-gantt-inline-rename',
    value: task.title
  })
  titleEl.replaceWith(input)
  input.focus()
  input.select()

  let finished = false
  const commit = safeAsync(async () => {
    if (finished) return
    finished = true
    const next = input.value.trim()
    if (next && next !== task.title) {
      await ctx.plugin.store.updateTask(project, task.id, { title: next })
    }
    await ctx.onRefresh()
  })
  input.addEventListener('blur', commit)
  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      input.blur()
    } else if (e.key === 'Escape') {
      finished = true
      void ctx.onRefresh()
    }
  })
}

function openInlineSubtask(
  afterRow: HTMLElement,
  parent: Task,
  project: Project,
  depth: number,
  ctx: LabelContext
): void {
  const existing = afterRow.parentElement?.querySelector('.pm-gantt-inline-subtask')
  if (existing) existing.remove()

  const row = createDiv('pm-gantt-label-row pm-gantt-inline-subtask')
  row.style.height = `${ROW_HEIGHT}px`
  row.style.paddingLeft = `${(depth + 1) * 18 + 34}px`
  afterRow.insertAdjacentElement('afterend', row)

  const input = row.createEl('input', {
    type: 'text',
    cls: 'pm-gantt-inline-rename',
    placeholder: t('studio.addSubtaskPlaceholder')
  })
  input.focus()

  let closed = false
  const cleanup = () => {
    if (closed) return
    closed = true
    row.remove()
  }
  input.addEventListener('blur', cleanup)
  input.addEventListener(
    'keydown',
    safeAsync(async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        cleanup()
        return
      }
      if (e.key !== 'Enter') return
      const title = input.value.trim()
      cleanup()
      if (!title) return
      const start = parent.start || today().toString()
      const due = parent.due || addDays(start, 2)
      const sub = makeTask({ title, type: 'subtask', start, due })
      await ctx.plugin.store.insertTask(project, sub, parent.id)
      await ctx.onRefresh()
    })
  )
}

export function renderTaskLabel(
  container: HTMLElement,
  task: Task,
  depth: number,
  _row: number,
  ctx: LabelContext
): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const el = container.createDiv('pm-gantt-label-row')
  if (ctx.selectedTaskId === task.id) el.addClass('pm-gantt-label-row--selected')
  if (task.subtasks.length > 0) el.addClass('pm-gantt-label-row--parent')
  if (depth > 0) {
    el.addClass('pm-gantt-label-row--child')
    el.style.setProperty('--pm-depth', String(depth))
  }
  el.style.height = `${ROW_HEIGHT}px`
  el.style.paddingLeft = `${depth * 18 + 10}px`
  el.dataset.taskId = task.id

  el.draggable = true
  el.addEventListener('dragstart', (e: DragEvent) => {
    e.dataTransfer?.setData('text/plain', task.id)
    el.addClass('pm-gantt-label-row--dragging')
  })
  el.addEventListener('dragend', () => {
    el.removeClass('pm-gantt-label-row--dragging')
  })
  let dropPosition: 'before' | 'after' = 'before'
  el.addEventListener('dragover', (e: DragEvent) => {
    e.preventDefault()
    const rect = el.getBoundingClientRect()
    const midY = rect.top + rect.height / 2
    dropPosition = e.clientY < midY ? 'before' : 'after'
    el.removeClass('pm-gantt-label-row--drop-before', 'pm-gantt-label-row--drop-after')
    el.addClass(dropPosition === 'before' ? 'pm-gantt-label-row--drop-before' : 'pm-gantt-label-row--drop-after')
  })
  el.addEventListener('dragleave', () => {
    el.removeClass('pm-gantt-label-row--drop-before', 'pm-gantt-label-row--drop-after')
  })
  el.addEventListener(
    'drop',
    safeAsync(async (e: DragEvent) => {
      e.preventDefault()
      el.removeClass('pm-gantt-label-row--drop-before', 'pm-gantt-label-row--drop-after')
      const draggedId = e.dataTransfer?.getData('text/plain')
      if (!draggedId || draggedId === task.id) return
      await ctx.plugin.store.reorderTask(project, draggedId, task.id, dropPosition)
      await ctx.onRefresh()
    })
  )

  if (task.subtasks.length > 0) {
    new CollapseToggle(el, {
      collapsed: ctx.collapsedIds.has(task.id),
      onToggle: safeAsync(async () => {
        toggleCollapsed(ctx.plugin.settings, project, task.id)
        await ctx.plugin.saveSettings()
        await ctx.onRefresh()
      })
    })
  } else if (ctx.hasHierarchy) {
    el.createSpan({ cls: 'pm-gantt-label-spacer' })
  }

  // 1-click status dot cycles status immediately
  const dotWrap = el.createSpan({ cls: 'pm-gantt-dot-hit', attr: { title: t('studio.cycleStatusHint') } })
  renderStatusDot(dotWrap, task.status, ctx.statuses, 'pm-gantt-label-dot')
  dotWrap.addEventListener(
    'click',
    safeAsync(async (e: MouseEvent) => {
      e.stopPropagation()
      const projectStatuses = ctx.scope.configOf(task.id).statuses
      const next = nextStatus(task.status, projectStatuses)
      if (!next) return
      const donePatch = next.complete && task.progress < 100 ? { progress: 100 } : {}
      await ctx.plugin.store.updateTask(project, task.id, { status: next.id, ...donePatch })
      await ctx.onRefresh()
    })
  )

  const titleEl = el.createSpan({
    text: task.title,
    cls: 'pm-gantt-label-title',
    attr: { title: t('studio.renameHint') }
  })
  el.addEventListener('click', () => {
    ctx.onSelectTask(project, task)
  })
  titleEl.addEventListener('dblclick', (e: MouseEvent) => {
    e.stopPropagation()
    openInlineRename(titleEl, task, project, ctx)
  })

  el.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault()
    const menu = new Menu()
    menu.addItem((item) =>
      item
        .setTitle(t('studio.cycleStatusHint'))
        .setIcon('refresh-cw')
        .onClick(
          safeAsync(async () => {
            const next = nextStatus(task.status, ctx.scope.configOf(task.id).statuses)
            if (!next) return
            await ctx.plugin.store.updateTask(project, task.id, { status: next.id })
            await ctx.onRefresh()
          })
        )
    )
    menu.addItem((item) =>
      item
        .setTitle(t('taskMenu.addSubtask'))
        .setIcon('plus')
        .onClick(() => openInlineSubtask(el, task, project, depth, ctx))
    )
    if (task.filePath) {
      menu.addItem((item) =>
        item
          .setTitle(t('studio.inspectorOpenNote'))
          .setIcon('file-text')
          .onClick(
            safeAsync(async () => {
              if (task.filePath) await ctx.plugin.openAsMarkdown(task.filePath)
            })
          )
      )
    }
    menu.addSeparator()
    menu.addItem((item) =>
      item
        .setTitle(t('studio.inspectorDelete'))
        .setIcon('trash-2')
        .onClick(
          safeAsync(async () => {
            await ctx.plugin.store.deleteTask(project, task.id)
            await ctx.onRefresh()
          })
        )
    )
    menu.showAtMouseEvent(e)
  })

  if (ctx.scope.isMulti) {
    renderProjectChip(el, {
      title: project.title,
      color: project.color,
      onClick: safeAsync(() => ctx.plugin.router.openProjectLink(project.filePath))
    })
  }

  const elsewhere = task.dependencies
    .filter((id) => !ctx.scope.taskById(id))
    .map((id) => ctx.plugin.index.task(id))
    .filter((ref): ref is TaskRef => ref !== null)
  if (elsewhere.length) {
    const nameOf = (ref: TaskRef) => {
      const owner = ref.projectPath ? ctx.plugin.index.projectRef(ref.projectPath) : null
      return owner ? t('gantt.inProject', { title: ref.title, project: owner.title }) : ref.title
    }
    new Chip(el)
      .setLabel(tn('gantt.dependsElsewhere', elsewhere.length))
      .setVariant('plain')
      .setSize('sm')
      .setTooltip(elsewhere.map(nameOf).join('\n'))
      .onClick((e) => {
        e.stopPropagation()
        const menu = new Menu()
        for (const ref of elsewhere) {
          menu.addItem((item) =>
            item
              .setTitle(nameOf(ref))
              .setIcon('link-2')
              .onClick(safeAsync(() => openTaskByPath(ctx.plugin, ref.path)))
          )
        }
        menu.showAtMouseEvent(e)
      })
  }

  if (task.assignees.length) {
    new AvatarStack(el)
      .setSize('sm')
      .setMax(2)
      .setPeople(
        task.assignees.map((raw) => ({
          name: displayName(raw),
          color: personColor(ctx.plugin.app, raw, project.filePath)
        }))
      )
  }

  if (task.progress > 0) {
    el.createSpan({ text: `${task.progress}%`, cls: 'pm-gantt-label-progress' })
  }

  new IconButton(el)
    .setIcon('plus')
    .setTooltip(t('taskMenu.addSubtask'))
    .setRevealOnHover(true)
    .onClick((e) => {
      e.stopPropagation()
      openInlineSubtask(el, task, project, depth, ctx)
    })
}
