import { Menu, Notice, setIcon } from 'obsidian'
import {
  AvatarStack,
  Chip,
  CollapseToggle,
  IconButton,
  ROW_HEIGHT,
  isIconName,
  renderProjectChip,
  renderStatusDot,
  safeAsync
} from '@ganttra/ui'
import type PMPlugin from '#main'
import {
  type PriorityConfig,
  type PriorityIconSet,
  type Project,
  type StatusConfig,
  type Task,
  addDays,
  displayName,
  findParentId,
  findTaskById,
  flattenTasks,
  getPriorityConfig,
  locale,
  makeTask,
  priorityIcon,
  t,
  tn,
  today
} from '@ganttra/core'
import { applySopStepsToTask, getBuiltinSopPresets } from '../../store/sopPresets'
import { type ProjectScope, type TaskRef, personColor } from '#store'
import { confirmDialog, openTaskByPath } from '#ui/ModalFactory'
import { toggleCollapsed } from '../collapse'

let activeDraggedTaskId: string | null = null

export function getActiveDraggedTaskId(): string | null {
  return activeDraggedTaskId
}

export function clearActiveDraggedTaskId(): void {
  activeDraggedTaskId = null
}

function clearDropClasses(el: HTMLElement): void {
  el.removeClass('pm-gantt-label-row--drop-before', 'pm-gantt-label-row--drop-after', 'pm-gantt-label-row--drop-inside')
  el.removeAttribute('data-drop-hint')
}

function canDropOnto(project: Project, draggedId: string, targetId: string): boolean {
  if (draggedId === targetId) return false
  const dragged = findTaskById(project, draggedId)
  if (!dragged) return false
  return !flattenTasks(dragged.subtasks).some((f) => f.task.id === targetId)
}

export interface LabelContext {
  plugin: PMPlugin
  scope: ProjectScope
  statuses: StatusConfig[]
  priorities: PriorityConfig[]
  priorityIcons: PriorityIconSet
  collapsedIds: ReadonlySet<string>
  hasHierarchy: boolean
  selectedTaskId: string | null
  selectedTaskIds: ReadonlySet<string>
  impactIds: ReadonlySet<string>
  onSelectTask: (project: Project, task: Task) => void
  onToggleMultiSelect: (project: Project, task: Task, shiftKey: boolean) => void
  onHoverTask: (taskId: string | null, altKey?: boolean) => void
  onFocusImpact: (taskId: string | null) => void
  onRefresh: () => Promise<void>
}

function nextStatus(currentId: string, statuses: StatusConfig[]): StatusConfig | undefined {
  if (!statuses.length) return undefined
  const idx = statuses.findIndex((s) => s.id === currentId)
  return statuses[(idx + 1) % statuses.length]
}

function nextPriority(currentId: string, priorities: PriorityConfig[]): PriorityConfig | undefined {
  if (!priorities.length) return undefined
  const idx = priorities.findIndex((p) => p.id === currentId)
  return priorities[(idx + 1) % priorities.length]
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
  if (ctx.selectedTaskIds.has(task.id)) el.addClass('pm-gantt-label-row--multi')
  if (ctx.impactIds.has(task.id)) el.addClass('pm-gantt-label-row--impact')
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
    activeDraggedTaskId = task.id
    e.dataTransfer?.setData('text/plain', task.id)
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
    el.addClass('pm-gantt-label-row--dragging')
  })
  el.addEventListener('dragend', () => {
    activeDraggedTaskId = null
    el.removeClass('pm-gantt-label-row--dragging')
    el.parentElement?.querySelectorAll('.pm-gantt-label-row').forEach((row) => clearDropClasses(row as HTMLElement))
  })
  let dropPosition: 'before' | 'after' | 'inside' = 'before'
  el.addEventListener('dragover', (e: DragEvent) => {
    if (activeDraggedTaskId && !canDropOnto(project, activeDraggedTaskId, task.id)) {
      clearDropClasses(el)
      return
    }
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    const rect = el.getBoundingClientRect()
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5
    dropPosition = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
    clearDropClasses(el)
    if (dropPosition === 'before') {
      el.addClass('pm-gantt-label-row--drop-before')
    } else if (dropPosition === 'after') {
      el.addClass('pm-gantt-label-row--drop-after')
    } else {
      el.addClass('pm-gantt-label-row--drop-inside')
      el.setAttribute('data-drop-hint', t('gantt.dropAsSubtask'))
    }
  })
  el.addEventListener('dragleave', () => {
    clearDropClasses(el)
  })
  el.addEventListener(
    'drop',
    safeAsync(async (e: DragEvent) => {
      e.preventDefault()
      clearDropClasses(el)
      const draggedId = e.dataTransfer?.getData('text/plain') || activeDraggedTaskId
      activeDraggedTaskId = null
      if (!draggedId || !canDropOnto(project, draggedId, task.id)) return
      const draggedTask = findTaskById(project, draggedId)
      const oldParentId = findParentId(project, draggedId)

      if (dropPosition === 'inside') {
        if (oldParentId === task.id) return
        await ctx.plugin.store.moveTask(project, draggedId, task.id)
        const collapsed = ctx.plugin.settings.collapsedTasks[project.filePath] ?? []
        if (collapsed.includes(task.id)) {
          ctx.plugin.settings.collapsedTasks[project.filePath] = collapsed.filter((id) => id !== task.id)
          await ctx.plugin.saveSettings()
        }
        ctx.plugin.pushUndo({
          label: draggedTask?.title ?? task.title,
          undo: async () => {
            await ctx.plugin.store.moveTask(project, draggedId, oldParentId)
            await ctx.onRefresh()
          },
          redo: async () => {
            await ctx.plugin.store.moveTask(project, draggedId, task.id)
            await ctx.onRefresh()
          }
        })
        if (draggedTask) {
          new Notice(t('gantt.movedToSubtask', { task: draggedTask.title, parent: task.title }))
        }
        await ctx.onRefresh()
        return
      }

      const targetParentId = findParentId(project, task.id)
      if (oldParentId !== targetParentId) {
        await ctx.plugin.store.moveTask(project, draggedId, targetParentId)
        if (!targetParentId && draggedTask) {
          new Notice(t('gantt.movedToRoot', { task: draggedTask.title }))
        }
      }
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

  const taskCfg = ctx.scope.configOf(task.id)
  const taskPriorities = taskCfg.priorities.length ? taskCfg.priorities : ctx.priorities
  const taskIconSet = taskCfg.priorityIcons ?? ctx.priorityIcons
  const pCfg = getPriorityConfig(taskPriorities, task.priority)
  const pRank = taskPriorities.findIndex((p) => p.id === task.priority)
  const priHit = el.createSpan({
    cls: pRank === 0 || pRank === 1 ? 'pm-gantt-priority-hit pm-gantt-priority-hit--elevated' : 'pm-gantt-priority-hit',
    attr: { title: t('studio.cyclePriorityHint', { label: pCfg?.label ?? task.priority }) }
  })
  priHit.style.setProperty('--pm-priority-color', pCfg?.color ?? 'var(--text-muted)')
  priHit.dataset.priority = task.priority
  const pIcon = priorityIcon(taskPriorities, task.priority, taskIconSet)
  if (pIcon && isIconName(pIcon)) {
    setIcon(priHit, pIcon)
  } else if (pCfg?.icon) {
    priHit.setText(pCfg.icon)
  } else {
    priHit.createSpan({ cls: 'pm-gantt-priority-bar' })
  }
  priHit.addEventListener(
    'click',
    safeAsync(async (e: MouseEvent) => {
      e.stopPropagation()
      const next = nextPriority(task.priority, taskPriorities)
      if (!next) return
      await ctx.plugin.store.updateTask(project, task.id, { priority: next.id })
      await ctx.onRefresh()
    })
  )

  const titleEl = el.createSpan({
    text: task.title,
    cls: 'pm-gantt-label-title',
    attr: { title: t('studio.renameHint') }
  })
  el.addEventListener('mouseenter', (e: MouseEvent) => ctx.onHoverTask(task.id, e.altKey))
  el.addEventListener('mouseleave', () => ctx.onHoverTask(null))
  el.addEventListener('click', (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      e.preventDefault()
      ctx.onToggleMultiSelect(project, task, e.shiftKey)
      return
    }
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
    menu.addItem((item) =>
      item
        .setTitle(t('sop.menuApply'))
        .setIcon('list-checks')
        .onClick((evt) => {
          const sopMenu = new Menu()
          for (const preset of getBuiltinSopPresets(locale())) {
            sopMenu.addItem((sub) =>
              sub
                .setTitle(preset.label)
                .setIcon('git-branch')
                .onClick(
                  safeAsync(async () => {
                    await applySopStepsToTask(ctx.plugin, project, task, preset.steps, ctx.onRefresh)
                  })
                )
            )
          }
          if (evt instanceof MouseEvent) sopMenu.showAtMouseEvent(evt)
          else sopMenu.showAtMouseEvent(e)
        })
    )
    menu.addItem((item) =>
      item
        .setTitle(t('gantt.impactFocus'))
        .setIcon('crosshair')
        .onClick(() => ctx.onFocusImpact(ctx.impactIds.has(task.id) ? null : task.id))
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
            const ok = await confirmDialog(ctx.plugin.app, t('dialog.confirmDeleteTask', { title: task.title }))
            if (!ok) return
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

  if (task.docs?.length) {
    const docBadge = el.createSpan({
      cls: 'pm-gantt-doc-badge',
      attr: { title: t('studio.inspectorDocs') }
    })
    setIcon(docBadge.createSpan('pm-gantt-doc-badge-icon'), 'file-text')
    docBadge.createSpan({ text: String(task.docs.length) })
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
