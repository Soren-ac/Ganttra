import { Menu, Notice } from 'obsidian'
import { type Project, type Task, addDays, getPriorityConfig, t } from '@ganttra/core'
import {
  svgEl,
  safeAsync,
  barAsideText,
  barColor,
  drawDependencyArrows,
  drawMilestoneDiamond,
  drawMilestoneLabels,
  drawRowHover,
  drawTaskBar,
  rollupTaskSpan,
  type GanttRow,
  ROW_HEIGHT,
  HEADER_HEIGHT,
  BAR_PADDING,
  BAR_BORDER_RADIUS,
  xToDate,
  getSnapPoints,
  resolvePriorityTier,
  snapX
} from '@ganttra/ui'
import { confirmDialog } from '#ui/ModalFactory'
import { attachBarDrag, attachMilestoneDrag, attachProgressDrag } from './GanttDragHandler'
import { handleLinkDotClick } from './GanttLinkHandler'
import type { RendererContext } from './GanttRenderer'

function showBarMenu(e: MouseEvent, project: Project, task: Task, ctx: RendererContext): void {
  e.preventDefault()
  const menu = new Menu()
  menu.addItem((item) =>
    item
      .setTitle(t('studio.inspectorMilestone'))
      .setIcon('diamond')
      .onClick(
        safeAsync(async () => {
          const nextType = task.type === 'milestone' ? 'task' : 'milestone'
          await ctx.plugin.store.updateTask(project, task.id, { type: nextType })
          await ctx.onRefresh()
        })
      )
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
  menu.addItem((item) =>
    item
      .setTitle(t('gantt.impactFocus'))
      .setIcon('crosshair')
      .onClick(() => ctx.onFocusImpact(ctx.impactIds.has(task.id) ? null : task.id))
  )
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
}

export function renderTaskBar(g: SVGGElement, task: Task, row: number, _depth: number, ctx: RendererContext): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const hasRollupSpan = task.subtasks.length > 0 && rollupTaskSpan(task) !== null
  if (!task.start && !task.due && !hasRollupSpan) {
    renderEmptyRowClickTarget(g, task, row, ctx)
    return
  }

  const color = barColor(ctx, ctx.statuses, task)
  drawRowHover(g, ctx, row)

  if (task.type === 'milestone') {
    renderMilestoneDiamond(g, task, row, color, ctx)
    return
  }

  const projectPriorities = ctx.scope.configOf(task.id).priorities
  const priority = getPriorityConfig(projectPriorities, task.priority)
  const priorityTier = resolvePriorityTier(task.priority, projectPriorities)
  const drawn = drawTaskBar(
    g,
    ctx,
    ctx.statuses,
    task,
    row,
    color,
    barAsideText(task, ctx.labelFields, ctx.labelSource),
    ctx.showBaseline,
    priority,
    priorityTier
  )
  if (!drawn) return
  const { barGroup, rect, x, y, width, height } = drawn

  barGroup.dataset.taskId = task.id
  barGroup.addEventListener('mouseenter', (e: MouseEvent) => ctx.onHoverTask(task.id, e.altKey))
  barGroup.addEventListener('mouseleave', () => ctx.onHoverTask(null))
  if (ctx.selectedTaskId === task.id) {
    barGroup.classList.add('pm-gantt-bar-group--selected')
  }
  if (ctx.criticalIds.has(task.id)) {
    barGroup.classList.add('pm-gantt-bar-group--critical')
  }
  if (ctx.impactIds.has(task.id)) {
    barGroup.classList.add('pm-gantt-bar-group--impact')
  }

  const HANDLE_W = 8
  for (const side of ['left', 'right'] as const) {
    const hx = side === 'left' ? x : x + width - HANDLE_W
    const handle = svgEl('rect', {
      x: hx,
      y,
      width: HANDLE_W,
      height,
      rx: 3,
      ry: 3,
      class: 'pm-gantt-drag-handle',
      cursor: 'ew-resize'
    })
    ctx.cleanupFns.push(
      attachBarDrag({
        trigger: handle,
        rect,
        barGroup,
        task,
        side,
        x,
        width,
        cfg: ctx.cfg,
        drag: ctx.drag,
        plugin: ctx.plugin,
        project,
        onRefresh: ctx.onRefresh
      })
    )
    barGroup.appendChild(handle)
  }

  const DOT_R = 4.5
  const DOT_GAP = 4
  for (const side of ['left', 'right'] as const) {
    const cx = side === 'left' ? x - DOT_GAP - DOT_R : x + width + DOT_GAP + DOT_R
    const cy = y + height / 2
    const dot = svgEl('circle', {
      cx,
      cy,
      r: DOT_R,
      class: 'pm-gantt-link-dot',
      cursor: 'crosshair'
    })
    dot.addEventListener('mousedown', (e: MouseEvent) => {
      e.stopPropagation()
    })
    dot.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      handleLinkDotClick(dot, task.id, side, ctx.link, ctx.plugin, ctx.scope, ctx.onRefresh)
    })
    barGroup.appendChild(dot)
  }

  if (task.subtasks.length === 0 && width >= 36) {
    const progCx = x + (task.progress / 100) * width
    const progHandle = svgEl('circle', {
      cx: progCx,
      cy: y + height,
      r: 4.5,
      class: 'pm-gantt-progress-handle',
      cursor: 'ew-resize'
    })
    ctx.cleanupFns.push(
      attachProgressDrag({
        trigger: progHandle,
        barGroup,
        task,
        x,
        y,
        width,
        height,
        drag: ctx.drag,
        plugin: ctx.plugin,
        project,
        onRefresh: ctx.onRefresh
      })
    )
    barGroup.appendChild(progHandle)
  }

  if ((task.start && task.due) || hasRollupSpan) {
    ctx.cleanupFns.push(
      attachBarDrag({
        trigger: rect,
        rect,
        barGroup,
        task,
        side: 'move',
        x,
        width,
        cfg: ctx.cfg,
        drag: ctx.drag,
        plugin: ctx.plugin,
        project,
        onRefresh: ctx.onRefresh
      })
    )
    rect.setAttribute('cursor', 'grab')
  } else {
    rect.setAttribute('cursor', 'pointer')
  }

  rect.addEventListener('click', () => {
    if (ctx.drag.dragMoved) {
      ctx.drag.dragMoved = false
      return
    }
    ctx.onSelectTask(project, task)
  })
  rect.addEventListener('contextmenu', (e: MouseEvent) => showBarMenu(e, project, task, ctx))
}

function renderEmptyRowClickTarget(g: SVGGElement, task: Task, row: number, ctx: RendererContext): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const rowY = HEADER_HEIGHT + row * ROW_HEIGHT

  const hitArea = svgEl('rect', {
    x: 0,
    y: rowY,
    width: ctx.cfg.totalWidth,
    height: ROW_HEIGHT,
    fill: 'transparent',
    cursor: 'cell',
    class: 'pm-gantt-empty-row-hit'
  })

  const previewY = rowY + BAR_PADDING
  const previewH = ROW_HEIGHT - BAR_PADDING * 2
  const defaultPreviewW = Math.max(ctx.cfg.dayWidth * 3, 44)
  const guide = svgEl('g', {
    class: 'pm-gantt-empty-guide pm-hidden',
    'pointer-events': 'none'
  })
  const preview = svgEl('rect', {
    x: 0,
    y: previewY,
    width: defaultPreviewW,
    height: previewH,
    rx: BAR_BORDER_RADIUS,
    ry: BAR_BORDER_RADIUS,
    class: 'pm-gantt-empty-row-preview'
  })
  const guideLabel = svgEl('text', {
    x: 10,
    y: previewY + previewH / 2 + 4,
    class: 'pm-gantt-empty-guide-text'
  })
  guideLabel.textContent = t('studio.clickToSchedule')
  guide.appendChild(preview)
  guide.appendChild(guideLabel)

  g.appendChild(hitArea)
  g.appendChild(guide)

  const snapPoints = getSnapPoints(ctx.cfg)
  const snapThreshold = ctx.cfg.dayWidth * 0.4
  let isScheduling = false
  let anchorX = 0
  let currentLeft = 0
  let currentRight = 0
  let didDrag = false
  let activeDragCleanup: (() => void) | null = null
  ctx.cleanupFns.push(() => activeDragCleanup?.())

  hitArea.addEventListener('mousemove', (e: MouseEvent) => {
    if (isScheduling) return
    const svgRect = ctx.svgEl.getBoundingClientRect()
    const rawX = e.clientX - svgRect.left
    const snapped = snapX(rawX, snapPoints, snapThreshold)
    preview.setAttribute('width', String(defaultPreviewW))
    guideLabel.textContent = t('studio.clickToSchedule')
    guide.setAttribute('transform', `translate(${snapped}, 0)`)
    guide.classList.remove('pm-hidden')
  })

  hitArea.addEventListener('mouseleave', () => {
    if (!isScheduling) guide.classList.add('pm-hidden')
  })

  hitArea.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    if (ctx.svgEl.closest('.pm-gantt-right--panning, .pm-gantt-right--pan-ready')) return
    e.stopPropagation()
    e.preventDefault()

    const svgRect = ctx.svgEl.getBoundingClientRect()
    anchorX = snapX(e.clientX - svgRect.left, snapPoints, snapThreshold)
    currentLeft = anchorX
    currentRight = anchorX
    didDrag = false
    isScheduling = true
    preview.setAttribute('width', String(defaultPreviewW))
    guide.setAttribute('transform', `translate(${anchorX}, 0)`)
    guide.classList.remove('pm-hidden')

    const onMove = (ev: MouseEvent) => {
      const rectNow = ctx.svgEl.getBoundingClientRect()
      const nextSnapped = snapX(ev.clientX - rectNow.left, snapPoints, snapThreshold)
      currentLeft = Math.min(anchorX, nextSnapped)
      currentRight = Math.max(anchorX, nextSnapped)
      if (Math.abs(currentRight - currentLeft) >= ctx.cfg.dayWidth * 0.5) {
        didDrag = true
        const spanW = Math.max(ctx.cfg.dayWidth, currentRight - currentLeft + ctx.cfg.dayWidth)
        preview.setAttribute('width', String(spanW))
        guideLabel.textContent = `${xToDate(ctx.cfg, currentLeft).toString()} → ${xToDate(ctx.cfg, currentRight).toString()}`
      } else {
        didDrag = false
        preview.setAttribute('width', String(defaultPreviewW))
        guideLabel.textContent = t('studio.clickToSchedule')
      }
      guide.setAttribute('transform', `translate(${currentLeft}, 0)`)
    }

    const onUp = safeAsync(async () => {
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
      activeDragCleanup = null
      isScheduling = false
      guide.classList.add('pm-hidden')

      const iso = xToDate(ctx.cfg, currentLeft).toString()
      const dueIso = didDrag ? xToDate(ctx.cfg, currentRight).toString() : addDays(iso, 2)
      const taskId = task.id
      const prevStart = task.start
      const prevDue = task.due

      try {
        await ctx.plugin.store.updateTask(project, taskId, { start: iso, due: dueIso })
        await ctx.plugin.store.scheduleAfterChange(project, taskId)
        ctx.plugin.pushUndo({
          label: task.title,
          undo: async () => {
            await ctx.plugin.store.updateTask(project, taskId, { start: prevStart, due: prevDue })
            await ctx.onRefresh()
          },
          redo: async () => {
            await ctx.plugin.store.updateTask(project, taskId, { start: iso, due: dueIso })
            await ctx.plugin.store.scheduleAfterChange(project, taskId)
            await ctx.onRefresh()
          }
        })
      } catch (err) {
        new Notice(t('gantt.setDatesFailed'))
        console.error('GanttTaskBarRenderer: drag-to-set-dates failed', err)
        return
      }
      await ctx.onRefresh()
    })

    activeDocument.addEventListener('mousemove', onMove)
    activeDocument.addEventListener('mouseup', onUp)
    activeDragCleanup = () => {
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
      isScheduling = false
    }
  })

  const tt = svgEl('title', {})
  tt.textContent = t('gantt.dragToSchedule')
  hitArea.appendChild(tt)
}

function renderMilestoneDiamond(g: SVGGElement, task: Task, row: number, color: string, ctx: RendererContext): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const diamond = drawMilestoneDiamond(g, ctx, task, row, color)
  if (diamond) {
    diamond.dataset.taskId = task.id
    if (ctx.criticalIds.has(task.id)) diamond.classList.add('pm-gantt-milestone--critical')
    if (ctx.impactIds.has(task.id)) diamond.classList.add('pm-gantt-milestone--impact')
    const halo = diamond.previousElementSibling?.classList.contains('pm-gantt-milestone-halo')
      ? (diamond.previousElementSibling as SVGPolygonElement)
      : null
    const cx = Number(diamond.getAttribute('points')?.split(',')[0] ?? 0)
    const cy = HEADER_HEIGHT + row * ROW_HEIGHT + ROW_HEIGHT / 2
    ctx.cleanupFns.push(
      attachMilestoneDrag({
        diamond,
        halo,
        task,
        cx,
        cy,
        cfg: ctx.cfg,
        drag: ctx.drag,
        plugin: ctx.plugin,
        project,
        onRefresh: ctx.onRefresh
      })
    )
    diamond.setAttribute('cursor', 'grab')
    diamond.addEventListener('mouseenter', (e: MouseEvent) => ctx.onHoverTask(task.id, e.altKey))
    diamond.addEventListener('mouseleave', () => ctx.onHoverTask(null))
    diamond.addEventListener('click', () => {
      if (ctx.drag.dragMoved) {
        ctx.drag.dragMoved = false
        return
      }
      ctx.onSelectTask(project, task)
    })
    diamond.addEventListener('contextmenu', (e: MouseEvent) => showBarMenu(e, project, task, ctx))
  }
}

export function renderMilestoneLabels(ctx: RendererContext): void {
  const rows = visibleRows(ctx)
  drawMilestoneLabels(ctx, ctx.statuses, rows, ctx.totalVisualRows ?? rows.length)
  ctx.headerSvgEl.querySelectorAll<SVGElement>('[data-task-id]').forEach((el) => {
    const id = el.getAttribute('data-task-id')
    if (!id) return
    el.addEventListener('mouseenter', () => ctx.onHoverTask(id))
    el.addEventListener('mouseleave', () => ctx.onHoverTask(null))
    el.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      const task = ctx.scope.taskById(id)
      const project = ctx.scope.projectOf(id)
      if (task && project) ctx.onSelectAndScrollTask(project, task)
    })
  })
}

export function renderDependencyArrows(ctx: RendererContext): void {
  drawDependencyArrows(ctx, visibleRows(ctx), ctx.rowIndexMap)
  if (ctx.criticalIds.size || ctx.impactIds.size) {
    ctx.svgEl.querySelectorAll('.pm-gantt-arrow').forEach((arrow) => {
      const fromId = arrow.getAttribute('data-from-id') ?? ''
      const toId = arrow.getAttribute('data-to-id') ?? ''
      if (ctx.criticalIds.has(fromId) && ctx.criticalIds.has(toId)) {
        arrow.classList.add('pm-gantt-arrow--critical')
      }
      if (ctx.impactIds.has(fromId) && ctx.impactIds.has(toId)) {
        arrow.classList.add('pm-gantt-arrow--impact')
      }
    })
  }
  ctx.svgEl.querySelectorAll<SVGPathElement>('.pm-gantt-arrow-hit').forEach((hit) => {
    const fromId = hit.getAttribute('data-from-id') ?? ''
    const toId = hit.getAttribute('data-to-id') ?? ''
    const fromTitle = hit.getAttribute('data-from-title') ?? fromId
    const toTitle = hit.getAttribute('data-to-title') ?? toId
    const tt = svgEl('title', {})
    tt.textContent = `${fromTitle} → ${toTitle}`
    hit.appendChild(tt)

    const matchArrow = () =>
      ctx.svgEl.querySelector<SVGPathElement>(`.pm-gantt-arrow[data-from-id="${fromId}"][data-to-id="${toId}"]`)

    hit.addEventListener('mouseenter', () => {
      matchArrow()?.classList.add('pm-gantt-arrow--hover')
    })
    hit.addEventListener('mouseleave', () => {
      matchArrow()?.classList.remove('pm-gantt-arrow--hover')
    })
    hit.addEventListener(
      'click',
      safeAsync(async (e: MouseEvent) => {
        e.stopPropagation()
        const successor = ctx.scope.taskById(toId)
        const project = ctx.scope.projectOf(toId)
        if (!successor || !project) return
        const ok = await confirmDialog(ctx.plugin.app, t('dialog.confirmRemoveDep', { from: fromTitle, to: toTitle }))
        if (!ok) return
        const prevDeps = [...successor.dependencies]
        const nextDeps = prevDeps.filter((id) => id !== fromId)
        await ctx.plugin.store.updateTask(project, toId, { dependencies: nextDeps })
        await ctx.plugin.store.scheduleAfterChange(project, toId)
        ctx.plugin.pushUndo({
          label: `${fromTitle} → ${toTitle}`,
          undo: async () => {
            await ctx.plugin.store.updateTask(project, toId, { dependencies: prevDeps })
            await ctx.plugin.store.scheduleAfterChange(project, toId)
            await ctx.onRefresh()
          },
          redo: async () => {
            await ctx.plugin.store.updateTask(project, toId, { dependencies: nextDeps })
            await ctx.plugin.store.scheduleAfterChange(project, toId)
            await ctx.onRefresh()
          }
        })
        new Notice(t('gantt.depRemoved'))
        await ctx.onRefresh()
      })
    )
  })
}

function visibleRows(ctx: RendererContext): GanttRow[] {
  return ctx.flatTasks.filter((f) => f.visible || f.depth === 0).map((f) => ({ task: f.task, depth: f.depth }))
}
