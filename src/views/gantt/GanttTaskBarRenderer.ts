import { Menu, Notice } from 'obsidian'
import { type Project, type Task, addDays, t } from '@ganttra/core'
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
  type GanttRow,
  ROW_HEIGHT,
  HEADER_HEIGHT,
  BAR_PADDING,
  BAR_BORDER_RADIUS,
  xToDate,
  getSnapPoints,
  snapX
} from '@ganttra/ui'
import { attachBarDrag, attachProgressDrag } from './GanttDragHandler'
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
}

export function renderTaskBar(g: SVGGElement, task: Task, row: number, _depth: number, ctx: RendererContext): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  if (!task.start && !task.due) {
    renderEmptyRowClickTarget(g, task, row, ctx)
    return
  }

  const color = barColor(ctx, ctx.statuses, task)
  drawRowHover(g, ctx, row)

  if (task.type === 'milestone') {
    renderMilestoneDiamond(g, task, row, color, ctx)
    return
  }

  const drawn = drawTaskBar(
    g,
    ctx,
    ctx.statuses,
    task,
    row,
    color,
    barAsideText(task, ctx.labelFields, ctx.labelSource)
  )
  if (!drawn) return
  const { barGroup, rect, x, y, width, height } = drawn

  barGroup.dataset.taskId = task.id
  if (ctx.selectedTaskId === task.id) {
    barGroup.classList.add('pm-gantt-bar-group--selected')
  }
  if (ctx.criticalIds.has(task.id)) {
    barGroup.classList.add('pm-gantt-bar-group--critical')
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

  if (task.start && task.due) {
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
  const previewW = Math.max(ctx.cfg.dayWidth * 3, 44)
  const guide = svgEl('g', {
    class: 'pm-gantt-empty-guide pm-hidden',
    'pointer-events': 'none'
  })
  const preview = svgEl('rect', {
    x: 0,
    y: previewY,
    width: previewW,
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

  hitArea.addEventListener('mousemove', (e: MouseEvent) => {
    const svgRect = ctx.svgEl.getBoundingClientRect()
    const rawX = e.clientX - svgRect.left
    const snapped = snapX(rawX, snapPoints, snapThreshold)
    guide.setAttribute('transform', `translate(${snapped}, 0)`)
    guide.classList.remove('pm-hidden')
  })

  hitArea.addEventListener('mouseleave', () => {
    guide.classList.add('pm-hidden')
  })

  hitArea.addEventListener(
    'click',
    safeAsync(async (e: MouseEvent) => {
      const svgRect = ctx.svgEl.getBoundingClientRect()
      const rawX = e.clientX - svgRect.left
      const snapped = snapX(rawX, snapPoints, snapThreshold)
      const iso = xToDate(ctx.cfg, snapped).toString()
      const dueIso = addDays(iso, 2)

      try {
        await ctx.plugin.store.updateTask(project, task.id, { start: iso, due: dueIso })
      } catch (err) {
        new Notice(t('gantt.setDatesFailed'))
        console.error('GanttTaskBarRenderer: click-to-set-dates failed', err)
        return
      }
      await ctx.plugin.store.scheduleAfterChange(project, task.id)
      await ctx.onRefresh()
    })
  )

  const tt = svgEl('title', {})
  tt.textContent = t('gantt.clickToSetDates')
  hitArea.appendChild(tt)
}

function renderMilestoneDiamond(g: SVGGElement, task: Task, row: number, color: string, ctx: RendererContext): void {
  const project = ctx.scope.projectOf(task.id)
  if (!project) return
  const diamond = drawMilestoneDiamond(g, ctx, task, row, color)
  if (diamond) {
    diamond.dataset.taskId = task.id
    if (ctx.criticalIds.has(task.id)) diamond.classList.add('pm-gantt-milestone--critical')
    diamond.addEventListener('click', () => ctx.onSelectTask(project, task))
    diamond.addEventListener('contextmenu', (e: MouseEvent) => showBarMenu(e, project, task, ctx))
  }
}

export function renderMilestoneLabels(ctx: RendererContext): void {
  drawMilestoneLabels(ctx, ctx.statuses, visibleRows(ctx))
}

export function renderDependencyArrows(ctx: RendererContext): void {
  drawDependencyArrows(ctx, visibleRows(ctx))
  if (!ctx.criticalIds.size) return
  ctx.svgEl.querySelectorAll('.pm-gantt-arrow').forEach((arrow) => {
    const fromId = arrow.getAttribute('data-from-id') ?? ''
    const toId = arrow.getAttribute('data-to-id') ?? ''
    if (ctx.criticalIds.has(fromId) && ctx.criticalIds.has(toId)) {
      arrow.classList.add('pm-gantt-arrow--critical')
    }
  })
}

function visibleRows(ctx: RendererContext): GanttRow[] {
  return ctx.flatTasks.filter((f) => f.visible || f.depth === 0).map((f) => ({ task: f.task, depth: f.depth }))
}
