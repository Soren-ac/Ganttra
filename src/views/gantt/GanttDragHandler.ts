import { Notice } from 'obsidian'
import { safeAsync, type TimelineCfg, xToDate, xToLastDate, getSnapPoints, snapX, rollupTaskSpan } from '@ganttra/ui'
import type PMPlugin from '#main'
import { addDays, flattenTasks, formatDateShort, parsePlainDate, type Project, type Task, t } from '@ganttra/core'

export interface DragState {
  isDragging: boolean
  dragSide: 'left' | 'right' | 'move' | null
  dragTask: Task | null
  dragStartX: number
  dragBarEl: SVGRectElement | null
  dragInitialX: number
  dragInitialW: number
  dragMoved: boolean
}

export function makeDragState(): DragState {
  return {
    isDragging: false,
    dragSide: null,
    dragTask: null,
    dragStartX: 0,
    dragBarEl: null,
    dragInitialX: 0,
    dragInitialW: 0,
    dragMoved: false
  }
}

export interface BarDragOpts {
  /** What the user grabs: an edge handle, or the bar itself to move the whole span. */
  trigger: SVGRectElement
  rect: SVGRectElement
  barGroup: SVGGElement
  task: Task
  side: 'left' | 'right' | 'move'
  x: number
  width: number
  cfg: TimelineCfg
  drag: DragState
  plugin: PMPlugin
  project: Project
  onRefresh: () => Promise<void>
}

function showDragPill(
  container: HTMLElement | null,
  clientX: number,
  clientY: number,
  text: string
): HTMLElement | null {
  if (!container) return null
  const pill = container.createDiv({ cls: 'pm-gantt-drag-pill', text })
  pill.style.setProperty('--drag-x', `${clientX}px`)
  pill.style.setProperty('--drag-y', `${clientY}px`)
  return pill
}

/**
 * Dragging a bar edge moves the date that edge stands for; dragging the bar moves both and
 * keeps its length. Displays a live floating date range pill while dragging.
 */
export function attachBarDrag(opts: BarDragOpts): () => void {
  const { trigger, rect, barGroup, task, side, x, width, cfg, drag, plugin, project, onRefresh } = opts
  const moving = side === 'move'
  let activeCleanup: (() => void) | null = null

  trigger.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    if (!moving) e.stopPropagation()
    e.preventDefault()
    drag.isDragging = true
    drag.dragMoved = false
    drag.dragSide = side
    drag.dragTask = task
    drag.dragStartX = e.clientX
    drag.dragBarEl = rect
    drag.dragInitialX = x
    drag.dragInitialW = width

    const snapPoints = getSnapPoints(cfg)
    const snap = (value: number) => snapX(value, snapPoints, cfg.dayWidth * 0.4)
    let movedX = x
    let movedW = width
    let dragPill: HTMLElement | null = null
    const subtree = moving && task.subtasks.length > 0 ? flattenTasks([task]).map((f) => f.task) : [task]
    const descendantGroups =
      moving && subtree.length > 1 && barGroup.parentElement
        ? subtree
            .slice(1)
            .map((sub) => barGroup.parentElement?.querySelector<SVGGElement>(`[data-task-id="${sub.id}"]`) ?? null)
            .filter((el): el is SVGGElement => el !== null)
        : []

    const formatPillText = (curX: number, curW: number): string => {
      const s = xToDate(cfg, snap(curX))
      const d = xToLastDate(cfg, snap(curX + curW))
      const days = Math.max(1, s.until(d, { largestUnit: 'days' }).days + 1)
      return `${formatDateShort(s.toString())} → ${formatDateShort(d.toString())} · ${t('studio.daysCount', { count: days })}`
    }

    const restore = () => {
      dragPill?.remove()
      dragPill = null
      if (moving) {
        barGroup.removeAttribute('transform')
        for (const el of descendantGroups) el.removeAttribute('transform')
        return
      }
      rect.setAttribute('x', String(drag.dragInitialX))
      rect.setAttribute('width', String(drag.dragInitialW))
      repositionBarChildren(barGroup, drag.dragInitialX, drag.dragInitialW)
    }

    const onMove = (ev: MouseEvent) => {
      if (!drag.isDragging || !drag.dragBarEl) return
      const dx = ev.clientX - drag.dragStartX
      if (Math.abs(dx) > 3) drag.dragMoved = true
      if (moving) {
        movedX = snap(Math.max(0, drag.dragInitialX + dx))
        const deltaX = movedX - drag.dragInitialX
        barGroup.setAttribute('transform', `translate(${deltaX}, 0)`)
        for (const el of descendantGroups) el.setAttribute('transform', `translate(${deltaX}, 0)`)
      } else {
        if (side === 'left') {
          movedX = snap(Math.max(0, drag.dragInitialX + dx))
          movedW = drag.dragInitialX + drag.dragInitialW - movedX
        } else {
          movedW = snap(movedX + drag.dragInitialW + dx) - movedX
        }
        movedW = Math.max(cfg.dayWidth, movedW)
        drag.dragBarEl.setAttribute('x', String(movedX))
        drag.dragBarEl.setAttribute('width', String(movedW))
        repositionBarChildren(barGroup, movedX, movedW)
      }
      if (drag.dragMoved) {
        const text = formatPillText(movedX, movedW)
        if (!dragPill) {
          dragPill = showDragPill(activeDocument.body, ev.clientX, ev.clientY, text)
        } else {
          dragPill.textContent = text
          dragPill.style.setProperty('--drag-x', `${ev.clientX}px`)
          dragPill.style.setProperty('--drag-y', `${ev.clientY}px`)
        }
      }
    }

    const onUp = safeAsync(async () => {
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
      dragPill?.remove()
      dragPill = null
      if (moving) rect.classList.remove('pm-gantt-bar-grabbing')
      activeCleanup = null
      if (!drag.isDragging || !drag.dragTask || !drag.dragBarEl) return
      drag.isDragging = false
      if (!drag.dragMoved) {
        restore()
        return
      }

      const taskId = drag.dragTask.id
      const start = xToDate(cfg, snap(movedX)).toString()
      const due = xToLastDate(cfg, snap(movedX + movedW)).toString()

      if (moving && subtree.length > 1) {
        const anchorStart =
          rollupTaskSpan(drag.dragTask)?.start ??
          parsePlainDate(drag.dragTask.start) ??
          parsePlainDate(drag.dragTask.due)
        const nextStart = parsePlainDate(start)
        const deltaDays = anchorStart && nextStart ? anchorStart.until(nextStart, { largestUnit: 'days' }).days : 0
        if (deltaDays === 0) {
          restore()
          return
        }
        const beforeDates = new Map(subtree.map((item) => [item.id, { start: item.start, due: item.due }]))
        const afterDates = new Map(
          subtree.map((item) => [
            item.id,
            {
              start: item.start ? addDays(item.start, deltaDays) : '',
              due: item.due ? addDays(item.due, deltaDays) : ''
            }
          ])
        )
        const ids = subtree.map((item) => item.id)
        try {
          await plugin.store.updateTasks(project, ids, (cur) => afterDates.get(cur.id) ?? null)
        } catch (err) {
          restore()
          new Notice(t('gantt.saveDateFailed'))
          console.error('GanttDragHandler: subtree save failed', err)
          return
        }
        plugin.pushUndo({
          label: task.title,
          undo: async () => {
            await plugin.store.updateTasks(project, ids, (cur) => beforeDates.get(cur.id) ?? null)
            await onRefresh()
          },
          redo: async () => {
            await plugin.store.updateTasks(project, ids, (cur) => afterDates.get(cur.id) ?? null)
            await plugin.store.scheduleAfterChange(project, taskId)
            await onRefresh()
          }
        })
        await plugin.store.scheduleAfterChange(project, taskId)
        await onRefresh()
        return
      }

      const oldStart = drag.dragTask.start
      const oldDue = drag.dragTask.due
      const patch: Partial<Task> = side === 'left' ? { start } : side === 'right' ? { due } : { start, due }

      try {
        await plugin.store.updateTask(project, taskId, patch)
      } catch (err) {
        restore()
        new Notice(t('gantt.saveDateFailed'))
        console.error('GanttDragHandler: save failed', err)
        return
      }
      const redoPatch: Partial<Task> = { ...patch }
      plugin.pushUndo({
        label: task.title,
        undo: async () => {
          await plugin.store.updateTask(project, taskId, { start: oldStart, due: oldDue })
          if (plugin.store.configFor(project).autoSchedule) {
            new Notice(t('gantt.datesReverted'))
          }
          await onRefresh()
        },
        redo: async () => {
          await plugin.store.updateTask(project, taskId, redoPatch)
          await plugin.store.scheduleAfterChange(project, taskId)
          await onRefresh()
        }
      })
      await plugin.store.scheduleAfterChange(project, taskId)
      await onRefresh()
    })

    if (moving) rect.classList.add('pm-gantt-bar-grabbing')
    activeDocument.addEventListener('mousemove', onMove)
    activeDocument.addEventListener('mouseup', onUp)
    activeCleanup = () => {
      dragPill?.remove()
      dragPill = null
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
    }
  })

  return () => activeCleanup?.()
}

const HANDLE_W = 8

/** Keeps the label, sheen, handles, and progress overlay on the bar while it resizes. */
function repositionBarChildren(barGroup: SVGGElement, newX: number, newW: number): void {
  const barRect = barGroup.querySelector('.pm-gantt-bar')
  const hatch = barGroup.querySelector('.pm-gantt-bar-hatch')
  if (hatch) {
    hatch.setAttribute('x', String(newX))
    hatch.setAttribute('width', String(newW))
  }

  const glyph = barGroup.querySelector('.pm-gantt-bar-priority-glyph')
  if (glyph && barRect) {
    if (newW < 20) {
      glyph.setAttribute('visibility', 'hidden')
    } else {
      glyph.removeAttribute('visibility')
      const barY = Number(barRect.getAttribute('y') ?? 0)
      const barH = Number(barRect.getAttribute('height') ?? 30)
      const gx = newW > 55 ? newX + 9 : newX + (newW - 9) / 2
      const gy = barY + (barH - 9) / 2
      glyph.setAttribute('transform', `translate(${gx}, ${gy})`)
    }
  }

  const label = barGroup.querySelector('.pm-gantt-bar-label')
  if (label) {
    label.setAttribute('x', String(newX + (glyph ? 22 : 10)))
    if (newW <= 55) {
      label.setAttribute('visibility', 'hidden')
    } else {
      label.removeAttribute('visibility')
    }
  }

  const sheen = barGroup.querySelector('.pm-gantt-bar-sheen')
  if (sheen) {
    sheen.setAttribute('x1', String(newX + 6))
    sheen.setAttribute('x2', String(Math.max(newX + 6, newX + newW - 6)))
  }

  const parentRail = barGroup.querySelector('.pm-gantt-parent-rail')
  if (parentRail) {
    parentRail.setAttribute('x', String(newX + 4))
    parentRail.setAttribute('width', String(Math.max(4, newW - 8)))
  }

  const handles = barGroup.querySelectorAll('.pm-gantt-drag-handle')
  if (handles.length === 2) {
    handles[0].setAttribute('x', String(newX))
    handles[1].setAttribute('x', String(newX + newW - HANDLE_W))
  }

  const progress = barGroup.querySelector('.pm-gantt-bar-progress')
  if (progress) {
    progress.setAttribute('x', String(newX))
  }

  const icon = barGroup.querySelector('.pm-gantt-bar-icon')
  if (icon) {
    icon.setAttribute('x', String(newX + newW + 4))
  }

  const progHandle = barGroup.querySelector('.pm-gantt-progress-handle')
  if (progHandle) {
    const progressEl = barGroup.querySelector('.pm-gantt-bar-progress')
    const progW = progressEl ? Number(progressEl.getAttribute('width') ?? 0) : 0
    progHandle.setAttribute('cx', String(newX + progW))
  }
}

export interface ProgressDragOpts {
  trigger: SVGCircleElement
  barGroup: SVGGElement
  task: Task
  x: number
  y: number
  width: number
  height: number
  drag: DragState
  plugin: PMPlugin
  project: Project
  onRefresh: () => Promise<void>
}

/**
 * Allows scrubbing task progress (0%-100% in 5% steps) directly on the Gantt bar.
 */
export function attachProgressDrag(opts: ProgressDragOpts): () => void {
  const { trigger, barGroup, task, x, y, width, height, drag, plugin, project, onRefresh } = opts
  let activeCleanup: (() => void) | null = null

  trigger.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    drag.isDragging = true
    drag.dragMoved = false

    let nextPct = task.progress
    let pill: HTMLElement | null = null

    const paintPct = (pct: number) => {
      const clamped = Math.max(0, Math.min(100, pct))
      const progW = (clamped / 100) * width
      trigger.setAttribute('cx', String(x + progW))
      let progRect = barGroup.querySelector<SVGRectElement>('.pm-gantt-bar-progress')
      if (!progRect && clamped > 0) {
        const barRect = barGroup.querySelector('.pm-gantt-bar')
        const fill = barRect?.getAttribute('fill') ?? 'var(--interactive-accent)'
        const rx = barRect?.getAttribute('rx') ?? '8'
        const svgNS = 'http://www.w3.org/2000/svg'
        progRect = activeDocument.createElementNS(svgNS, 'rect')
        progRect.setAttribute('x', String(x))
        progRect.setAttribute('y', String(y))
        progRect.setAttribute('height', String(height))
        progRect.setAttribute('rx', rx)
        progRect.setAttribute('ry', rx)
        progRect.setAttribute('fill', fill)
        progRect.setAttribute('opacity', '0.92')
        progRect.setAttribute('class', 'pm-gantt-bar-progress')
        barGroup.insertBefore(progRect, barRect?.nextSibling ?? null)
      }
      if (progRect) {
        progRect.setAttribute('width', String(progW))
      }
    }

    const onMove = (ev: MouseEvent) => {
      drag.dragMoved = true
      const barRect = barGroup.querySelector('.pm-gantt-bar')?.getBoundingClientRect()
      const leftPx = barRect?.left ?? ev.clientX
      const rawPct = ((ev.clientX - leftPx) / Math.max(1, width)) * 100
      nextPct = Math.max(0, Math.min(100, Math.round(rawPct / 5) * 5))
      paintPct(nextPct)

      const text = t('studio.progressPill', { percent: nextPct })
      if (!pill) {
        pill = showDragPill(activeDocument.body, ev.clientX, ev.clientY, text)
      } else {
        pill.textContent = text
        pill.style.setProperty('--drag-x', `${ev.clientX}px`)
        pill.style.setProperty('--drag-y', `${ev.clientY}px`)
      }
    }

    const onUp = safeAsync(async () => {
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
      pill?.remove()
      pill = null
      activeCleanup = null
      drag.isDragging = false
      if (!drag.dragMoved || nextPct === task.progress) return

      const oldPct = task.progress
      const taskId = task.id
      try {
        await plugin.store.updateTask(project, taskId, { progress: nextPct })
        plugin.pushUndo({
          label: `${task.title} (${nextPct}%)`,
          undo: async () => {
            await plugin.store.updateTask(project, taskId, { progress: oldPct })
            await onRefresh()
          },
          redo: async () => {
            await plugin.store.updateTask(project, taskId, { progress: nextPct })
            await onRefresh()
          }
        })
      } catch (err) {
        paintPct(oldPct)
        new Notice(t('gantt.saveDateFailed'))
        console.error('GanttDragHandler: progress save failed', err)
        return
      }
      await onRefresh()
    })

    activeDocument.addEventListener('mousemove', onMove)
    activeDocument.addEventListener('mouseup', onUp)
    activeCleanup = () => {
      pill?.remove()
      pill = null
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
    }
  })

  return () => activeCleanup?.()
}

export interface MilestoneDragOpts {
  diamond: SVGPolygonElement
  halo: SVGPolygonElement | null
  task: Task
  cx: number
  cy: number
  cfg: TimelineCfg
  drag: DragState
  plugin: PMPlugin
  project: Project
  onRefresh: () => Promise<void>
}

function diamondPoints(cx: number, cy: number, size: number): string {
  return `${cx},${cy - size} ${cx + size},${cy} ${cx},${cy + size} ${cx - size},${cy}`
}

/** Dragging a milestone diamond horizontally snaps to days, previews date pill, and supports Undo/Redo. */
export function attachMilestoneDrag(opts: MilestoneDragOpts): () => void {
  const { diamond, halo, task, cx, cy, cfg, drag, plugin, project, onRefresh } = opts
  let activeCleanup: (() => void) | null = null

  diamond.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()

    drag.isDragging = true
    drag.dragMoved = false
    drag.dragStartX = e.clientX
    drag.dragTask = task

    const snapPoints = getSnapPoints(cfg)
    const snap = (val: number) => snapX(val, snapPoints, cfg.dayWidth * 0.4)
    let nextCx = cx
    let pill: HTMLElement | null = null

    const paintCx = (centerX: number) => {
      diamond.setAttribute('points', diamondPoints(centerX, cy, 10))
      halo?.setAttribute('points', diamondPoints(centerX, cy, 15))
    }

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - drag.dragStartX
      if (Math.abs(dx) > 3) drag.dragMoved = true
      if (!drag.dragMoved) return
      const snappedLeft = snap(cx + dx - cfg.dayWidth / 2)
      nextCx = Math.max(cfg.dayWidth / 2, Math.min(cfg.totalWidth - cfg.dayWidth / 2, snappedLeft + cfg.dayWidth / 2))
      paintCx(nextCx)
      const nextIso = xToDate(cfg, nextCx - cfg.dayWidth / 2).toString()
      const label = t('gantt.tooltipDate', { date: formatDateShort(nextIso) })
      if (!pill) {
        pill = showDragPill(activeDocument.body, ev.clientX, ev.clientY, label)
      } else {
        pill.textContent = label
        pill.style.setProperty('--drag-x', `${ev.clientX}px`)
        pill.style.setProperty('--drag-y', `${ev.clientY}px`)
      }
    }

    const onUp = safeAsync(async () => {
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
      pill?.remove()
      pill = null
      activeCleanup = null
      drag.isDragging = false

      if (!drag.dragMoved) return

      const oldStart = task.start
      const oldDue = task.due
      const nextDate = xToDate(cfg, nextCx - cfg.dayWidth / 2).toString()
      if (nextDate === (oldDue || oldStart)) {
        paintCx(cx)
        return
      }

      const taskId = task.id
      const patch = oldStart ? { start: nextDate, due: nextDate } : { due: nextDate }
      try {
        await plugin.store.updateTask(project, taskId, patch)
        await plugin.store.scheduleAfterChange(project, taskId)
        plugin.pushUndo({
          label: task.title,
          undo: async () => {
            await plugin.store.updateTask(project, taskId, { start: oldStart, due: oldDue })
            await plugin.store.scheduleAfterChange(project, taskId)
            await onRefresh()
          },
          redo: async () => {
            await plugin.store.updateTask(project, taskId, patch)
            await plugin.store.scheduleAfterChange(project, taskId)
            await onRefresh()
          }
        })
      } catch (err) {
        paintCx(cx)
        new Notice(t('gantt.saveDateFailed'))
        console.error('GanttDragHandler: milestone move failed', err)
        return
      }
      await onRefresh()
    })

    activeDocument.addEventListener('mousemove', onMove)
    activeDocument.addEventListener('mouseup', onUp)
    activeCleanup = () => {
      pill?.remove()
      pill = null
      activeDocument.removeEventListener('mousemove', onMove)
      activeDocument.removeEventListener('mouseup', onUp)
    }
  })

  return () => activeCleanup?.()
}
