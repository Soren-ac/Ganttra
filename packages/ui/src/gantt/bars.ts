import {
  type CustomFieldDef,
  type PriorityConfig,
  type Project,
  type ProjectPhase,
  type StatusConfig,
  type Task,
  Temporal,
  displayName,
  flattenTasks,
  formatDateShort,
  getPriorityConfig,
  getStatusConfig,
  isTerminalStatus,
  parsePlainDate,
  t,
  today
} from '@ganttra/core'
import { cardCustomValues } from '../views/boardCards'
import { svgEl } from '#dom'
import type { GanttCanvas } from './canvas'
import { BAR_BORDER_RADIUS, BAR_PADDING, HEADER_HEIGHT, ROW_HEIGHT, dateToX } from './TimelineConfig'

/** One drawn row: the task and where it sits, top to bottom. */
export interface GanttRow {
  task: Task
  depth: number
}

const WIDE_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u

/** Clips a bar label to `availablePx`, accounting for full-width CJK glyphs. */
export function truncateBarLabel(title: string, availablePx: number): string {
  let used = 0
  let out = ''
  const chars = [...title]
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const w = WIDE_CHAR.test(ch) ? 11.2 : 6.4
    const remaining = chars.length - i - 1
    const ellipsisReserve = remaining > 0 ? 9 : 0
    if (used + w + ellipsisReserve > availablePx) {
      return out ? `${out}…` : ''
    }
    out += ch
    used += w
  }
  return out
}

/** A status color, or the accent the theme resolves for the canvas. */
export function barColor(canvas: GanttCanvas, statuses: StatusConfig[], task: Task): string {
  return (
    getStatusConfig(statuses, task.status)?.color ??
    getComputedStyle(canvas.svgEl).getPropertyValue('--interactive-accent').trim()
  )
}

export function drawRowHover(g: SVGGElement, canvas: GanttCanvas, row: number): void {
  g.appendChild(
    svgEl('rect', {
      x: 0,
      y: HEADER_HEIGHT + row * ROW_HEIGHT,
      width: canvas.cfg.totalWidth,
      height: ROW_HEIGHT,
      class: 'pm-gantt-row-hover'
    })
  )
}

export interface DrawnBar {
  barGroup: SVGGElement
  rect: SVGRectElement
  x: number
  y: number
  width: number
  height: number
}

export interface LabelSource {
  statuses: StatusConfig[]
  priorities: PriorityConfig[]
  customFields: CustomFieldDef[]
}

/** The label fields other than the title, as the text beside a bar. Empty when there are none or they hold nothing. */
export function barAsideText(task: Task, fields: string[], source: LabelSource): string {
  const custom = cardCustomValues(task, source.customFields, fields)
  const parts = fields.map((field) => {
    switch (field) {
      case 'assignees':
        return task.assignees.map(displayName).join(', ')
      case 'progress':
        return task.progress > 0 ? `${task.progress}%` : ''
      case 'dates':
        return [task.start, task.due].filter(Boolean).map(formatDateShort).join(' - ')
      case 'status':
        return getStatusConfig(source.statuses, task.status)?.label ?? task.status
      case 'priority':
        return getPriorityConfig(source.priorities, task.priority)?.label ?? task.priority
      default:
        return custom[field]?.text ?? ''
    }
  })
  return parts.filter(Boolean).join(', ')
}

export interface RollupSpan {
  start: Temporal.PlainDate
  due: Temporal.PlainDate
  progress: number
}

export interface RecurrenceSpan {
  start: Temporal.PlainDate
  due: Temporal.PlainDate
}

const RECURRENCE_UNITS = new Set(['daily', 'weekly', 'monthly', 'yearly'])

/** Projects future recurrence instances up to `horizonEnd`, capped at `maxCount`. */
export function computeRecurrenceSpans(task: Task, horizonEnd: Temporal.PlainDate, maxCount = 4): RecurrenceSpan[] {
  if (!task.recurrence) return []
  const raw = task.recurrence as unknown as {
    interval?: unknown
    frequency?: unknown
    every?: unknown
    endDate?: unknown
  }
  const unit = RECURRENCE_UNITS.has(String(raw.interval))
    ? (raw.interval as 'daily' | 'weekly' | 'monthly' | 'yearly')
    : RECURRENCE_UNITS.has(String(raw.frequency))
      ? (raw.frequency as 'daily' | 'weekly' | 'monthly' | 'yearly')
      : null
  if (!unit) return []

  const baseStart = parsePlainDate(task.start) ?? parsePlainDate(task.due)
  const baseDue = parsePlainDate(task.due) ?? baseStart
  if (!baseStart || !baseDue) return []
  const rawEvery = typeof raw.every === 'number' ? raw.every : typeof raw.interval === 'number' ? raw.interval : 1
  const every = Math.max(1, Math.round(rawEvery || 1))
  const spanDays = Math.max(0, baseStart.until(baseDue, { largestUnit: 'days' }).days)
  const endLimit = typeof raw.endDate === 'string' && raw.endDate ? parsePlainDate(raw.endDate) : null
  const out: RecurrenceSpan[] = []

  for (let i = 1; i <= maxCount; i++) {
    const step = every * i
    let nextStart: Temporal.PlainDate
    switch (unit) {
      case 'daily':
        nextStart = baseStart.add({ days: step })
        break
      case 'weekly':
        nextStart = baseStart.add({ weeks: step })
        break
      case 'monthly':
        nextStart = baseStart.add({ months: step })
        break
      case 'yearly':
        nextStart = baseStart.add({ years: step })
        break
      default:
        return out
    }
    if (Temporal.PlainDate.compare(nextStart, horizonEnd) > 0) break
    if (endLimit && Temporal.PlainDate.compare(nextStart, endLimit) > 0) break
    out.push({ start: nextStart, due: nextStart.add({ days: spanDays }) })
  }
  return out
}

/** Computes earliest start, latest due, and rollup progress across a parent task and its subtasks. */
export function rollupTaskSpan(task: Task): RollupSpan | null {
  const flat = flattenTasks([task]).map((f) => f.task)
  const dates: Temporal.PlainDate[] = []
  for (const item of flat) {
    const s = parsePlainDate(item.start)
    const d = parsePlainDate(item.due)
    if (s) dates.push(s)
    if (d) dates.push(d)
  }
  if (!dates.length) return null
  let min = dates[0]
  let max = dates[0]
  for (const d of dates) {
    if (Temporal.PlainDate.compare(d, min) < 0) min = d
    if (Temporal.PlainDate.compare(d, max) > 0) max = d
  }
  const leaves = flat.filter((t) => t.id !== task.id && t.subtasks.length === 0)
  const progress = leaves.length
    ? Math.round(leaves.reduce((sum, cur) => sum + cur.progress, 0) / leaves.length)
    : task.progress
  return { start: min, due: max, progress }
}

/** Semantic visual-weight tier derived from priority rank. */
export type PriorityTier = 'critical' | 'high' | 'medium' | 'low'

/** Maps a priority id (or project rank) to a calm 4-tier visual-weight classification. */
export function resolvePriorityTier(priorityId: string, priorities?: readonly PriorityConfig[]): PriorityTier {
  if (priorities && priorities.length > 0) {
    const rank = priorities.findIndex((p) => p.id === priorityId)
    if (rank === 0) return 'critical'
    if (rank === 1) return 'high'
    if (priorities.length >= 3 && rank === priorities.length - 1) return 'low'
    if (rank >= 0) return 'medium'
  }
  const norm = priorityId.toLowerCase()
  if (norm === 'critical' || norm === 'urgent') return 'critical'
  if (norm === 'high') return 'high'
  if (norm === 'low') return 'low'
  return 'medium'
}

function ensurePriorityHatchPattern(svg: SVGSVGElement): void {
  const defs = svg.querySelector('defs') ?? svg.insertBefore(svgEl('defs', {}), svg.firstChild)
  if (defs.querySelector('#pm-priority-hatch')) return
  const pattern = svgEl('pattern', {
    id: 'pm-priority-hatch',
    width: 7,
    height: 7,
    patternUnits: 'userSpaceOnUse',
    patternTransform: 'rotate(-45)'
  })
  pattern.appendChild(
    svgEl('line', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 7,
      class: 'pm-gantt-priority-hatch-line'
    })
  )
  defs.appendChild(pattern)
}

function createPriorityGlyph(tier: 'critical' | 'high', gx: number, gy: number): SVGGElement {
  const glyph = svgEl('g', {
    class: 'pm-gantt-bar-priority-glyph',
    transform: `translate(${gx}, ${gy})`
  })
  if (tier === 'critical') {
    glyph.appendChild(svgEl('path', { d: 'M 1.2 4.6 L 4.5 1.5 L 7.8 4.6' }))
    glyph.appendChild(svgEl('path', { d: 'M 1.2 8.0 L 4.5 4.9 L 7.8 8.0' }))
  } else {
    glyph.appendChild(svgEl('path', { d: 'M 1.2 6.2 L 4.5 2.8 L 7.8 6.2' }))
  }
  return glyph
}

/**
 * The bar itself: fill, progress, recurrence mark, label, the `aside` text past its end,
 * and tooltip. Parent tasks with subtasks render at full bar height using rolled-up span
 * and progress, plus an elevated bottom accent rail.
 */
export function drawTaskBar(
  g: SVGGElement,
  canvas: GanttCanvas,
  statuses: StatusConfig[],
  task: Task,
  row: number,
  color: string,
  aside = '',
  showBaseline = false,
  priority?: PriorityConfig,
  priorityTier?: PriorityTier
): DrawnBar | null {
  const isParent = task.subtasks.length > 0
  const rollup = isParent ? rollupTaskSpan(task) : null
  const startDate = rollup ? rollup.start : parsePlainDate(task.start)
  const endDate = rollup ? rollup.due : parsePlainDate(task.due)
  // A task due on E occupies day E, so the bar's right edge sits at the start of E+1.
  const effectiveStart = startDate ?? endDate
  if (!effectiveStart) return null
  const effectiveEnd = (endDate ?? effectiveStart).add({ days: 1 })
  const effectiveProgress = rollup ? rollup.progress : task.progress

  const rowTop = HEADER_HEIGHT + row * ROW_HEIGHT
  const y = rowTop + BAR_PADDING
  const height = ROW_HEIGHT - BAR_PADDING * 2
  const radius = BAR_BORDER_RADIUS
  const x = Math.max(0, dateToX(canvas.cfg, effectiveStart))
  const xEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, effectiveEnd))
  const width = Math.max(8, xEnd - x)

  const tier = priorityTier ?? resolvePriorityTier(task.priority)
  const barGroup = svgEl('g', {
    class: isParent ? 'pm-gantt-bar-group pm-gantt-bar-group--parent' : 'pm-gantt-bar-group',
    'data-status': task.status,
    'data-priority': task.priority,
    'data-priority-tier': tier
  })
  g.appendChild(barGroup)

  const rect = svgEl('rect', {
    x,
    y,
    width,
    height,
    rx: radius,
    ry: radius,
    fill: color,
    'fill-opacity': isParent ? 0.22 : 0.26,
    stroke: color,
    'stroke-width': 1,
    'stroke-opacity': 0.58,
    class: isParent ? 'pm-gantt-bar pm-gantt-bar--parent' : 'pm-gantt-bar'
  })
  barGroup.appendChild(rect)

  if (effectiveProgress > 0) {
    barGroup.appendChild(
      svgEl('rect', {
        x,
        y,
        width: (effectiveProgress / 100) * width,
        height,
        rx: radius,
        ry: radius,
        fill: color,
        'fill-opacity': 0.86,
        class: isParent ? 'pm-gantt-bar-progress pm-gantt-bar-progress--parent' : 'pm-gantt-bar-progress'
      })
    )
  }

  if (tier === 'critical') {
    ensurePriorityHatchPattern(canvas.svgEl)
    barGroup.appendChild(
      svgEl('rect', {
        x,
        y,
        width,
        height,
        rx: radius,
        ry: radius,
        fill: 'url(#pm-priority-hatch)',
        class: 'pm-gantt-bar-hatch'
      })
    )
  }

  if (width > 20) {
    barGroup.appendChild(
      svgEl('line', {
        x1: x + 6,
        y1: y + 1,
        x2: x + width - 6,
        y2: y + 1,
        class: 'pm-gantt-bar-sheen'
      })
    )
  }

  if (isParent && width > 24) {
    barGroup.appendChild(
      svgEl('rect', {
        x: x + 4,
        y: y + height - 2,
        width: Math.max(4, width - 8),
        height: 2,
        rx: 1,
        ry: 1,
        fill: color,
        class: 'pm-gantt-parent-rail'
      })
    )
  }

  if (showBaseline && (task.baselineStart || task.baselineDue)) {
    const bStart = parsePlainDate(task.baselineStart ?? '') ?? parsePlainDate(task.baselineDue ?? '')
    const bDueRaw = parsePlainDate(task.baselineDue ?? '') ?? bStart
    if (bStart && bDueRaw) {
      const bEnd = bDueRaw.add({ days: 1 })
      const bx = Math.max(0, dateToX(canvas.cfg, bStart))
      const bxEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, bEnd))
      const bw = Math.max(6, bxEnd - bx)
      const actualEnd = endDate ?? startDate
      const slipped = Boolean(actualEnd && Temporal.PlainDate.compare(actualEnd, bDueRaw) > 0)
      barGroup.appendChild(
        svgEl('rect', {
          x: bx,
          y: y + height + 2,
          width: bw,
          height: 3,
          rx: 1.5,
          ry: 1.5,
          class: slipped ? 'pm-gantt-baseline-bar pm-gantt-baseline-bar--slipped' : 'pm-gantt-baseline-bar'
        })
      )
    }
  }

  let asideX = x + width + 8
  if (task.recurrence) {
    const icon = svgEl('text', { x: x + width + 6, y: y + height / 2, class: 'pm-gantt-bar-icon' })
    icon.textContent = t('chip.recurring')
    barGroup.appendChild(icon)
    asideX += 20
  }
  if (aside) {
    const text = svgEl('text', { x: asideX, y: y + height / 2, class: 'pm-gantt-bar-aside' })
    text.textContent = aside
    barGroup.appendChild(text)
  }

  if (task.recurrence && !isParent) {
    for (const { start: gs, due: gd } of computeRecurrenceSpans(task, canvas.cfg.endDate)) {
      const gx = Math.max(0, dateToX(canvas.cfg, gs))
      if (gx >= canvas.cfg.totalWidth - 4) break
      const gxEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, gd.add({ days: 1 })))
      const gw = Math.max(6, gxEnd - gx)
      const ghost = svgEl('rect', {
        x: gx,
        y,
        width: gw,
        height,
        rx: radius,
        ry: radius,
        fill: color,
        stroke: color,
        class: 'pm-gantt-recurrence-ghost'
      })
      const gTip = svgEl('title', {})
      gTip.textContent = `${t('gantt.recurrenceGhostTip')}: ${gs.toString()} → ${gd.toString()}`
      ghost.appendChild(gTip)
      barGroup.appendChild(ghost)
    }
  }

  const hasElevatedGlyph = (tier === 'critical' || tier === 'high') && width >= 20
  if (hasElevatedGlyph) {
    const gx = width > 55 ? x + 9 : x + (width - 9) / 2
    const gy = y + (height - 9) / 2
    barGroup.appendChild(createPriorityGlyph(tier, gx, gy))
  }

  if (width > 55) {
    const labelOffset = hasElevatedGlyph ? 22 : 10
    const text = truncateBarLabel(task.title, width - (labelOffset + 8))
    if (text) {
      const label = svgEl('text', { x: x + labelOffset, y: y + height / 2, class: 'pm-gantt-bar-label' })
      label.textContent = text
      barGroup.appendChild(label)
    }
  }

  const statusConfig = getStatusConfig(statuses, task.status)
  const tooltip = svgEl('title', {})
  const lines = [
    task.title,
    `${statusConfig?.label ?? task.status} · ${priority?.label ?? task.priority}`,
    `${t('gantt.tooltipStart', { date: task.start || '—' })}  ${t('gantt.tooltipDue', { date: task.due || '—' })}`,
    t('gantt.tooltipProgress', { percent: effectiveProgress })
  ]
  if (task.assignees.length) {
    lines.push(t('gantt.tooltipAssignees', { names: task.assignees.map(displayName).join(', ') }))
  }
  tooltip.textContent = lines.join('\n')
  rect.appendChild(tooltip)

  return { barGroup, rect, x, y, width, height }
}

export function drawMilestoneDiamond(
  g: SVGGElement,
  canvas: GanttCanvas,
  task: Task,
  row: number,
  color: string
): SVGPolygonElement | null {
  const date = parsePlainDate(task.due) ?? parsePlainDate(task.start)
  if (!date) return null
  const cx = dateToX(canvas.cfg, date) + canvas.cfg.dayWidth / 2
  const cy = HEADER_HEIGHT + row * ROW_HEIGHT + ROW_HEIGHT / 2
  const halo = 14
  g.appendChild(
    svgEl('polygon', {
      points: `${cx},${cy - halo} ${cx + halo},${cy} ${cx},${cy + halo} ${cx - halo},${cy}`,
      fill: color,
      class: 'pm-gantt-milestone-halo'
    })
  )
  const size = 10
  const diamond = svgEl('polygon', {
    points: `${cx},${cy - size} ${cx + size},${cy} ${cx},${cy + size} ${cx - size},${cy}`,
    fill: color,
    opacity: 0.96,
    class: 'pm-gantt-milestone',
    cursor: 'pointer'
  })
  g.appendChild(diamond)
  const tooltip = svgEl('title', {})
  tooltip.textContent = `${t('gantt.milestoneTitle', { title: task.title })}\n${t('gantt.tooltipDate', { date: task.due || task.start || '—' })}`
  diamond.appendChild(tooltip)
  return diamond
}

function estimateLabelWidthPx(text: string): number {
  let w = 0
  for (const ch of text) w += WIDE_CHAR.test(ch) ? 10.8 : 6.4
  return w
}

/** A dashed line down the body and a collision-free pill label in the sticky header for every dated milestone. */
export function drawMilestoneLabels(
  canvas: GanttCanvas,
  statuses: StatusConfig[],
  rows: GanttRow[],
  rowCount = rows.length
): void {
  const milestones = rows.filter(({ task }) => task.type === 'milestone' && (task.due || task.start))
  if (!milestones.length) return

  const linesG = svgEl('g', { class: 'pm-gantt-milestone-labels' })
  const totalH = HEADER_HEIGHT + rowCount * ROW_HEIGHT

  // Seed occupied header ranges with Today pill so milestone pills never collide with it or each other.
  const placed: Array<[number, number]> = []
  const todayX = dateToX(canvas.cfg, today())
  if (todayX >= 0 && todayX <= canvas.cfg.totalWidth) {
    const todayW = Math.max(36, t('studio.todayPill').length * 10 + 16)
    const todayPillX = Math.max(2, Math.min(canvas.cfg.totalWidth - todayW - 2, todayX - todayW / 2))
    placed.push([todayPillX, todayPillX + todayW])
  }

  const items = milestones
    .map(({ task }) => {
      const date = parsePlainDate(task.due) ?? parsePlainDate(task.start)
      if (!date) return null
      return { task, x: dateToX(canvas.cfg, date) + canvas.cfg.dayWidth / 2 }
    })
    .filter((item): item is { task: Task; x: number } => item !== null)
    .sort((a, b) => a.x - b.x)

  for (const { task, x } of items) {
    const color = barColor(canvas, statuses, task)

    linesG.appendChild(
      svgEl('line', {
        x1: x,
        y1: HEADER_HEIGHT,
        x2: x,
        y2: totalH,
        stroke: color,
        'stroke-width': 1,
        'stroke-dasharray': '4 4',
        opacity: 0.45
      })
    )

    const clipped = truncateBarLabel(task.title, 128) || task.title.slice(0, 8)
    const pillW = Math.max(44, Math.ceil(estimateLabelWidthPx(clipped)) + 16)
    let pillX = Math.max(2, Math.min(canvas.cfg.totalWidth - pillW - 2, x - pillW / 2))
    for (const [start, end] of placed) {
      if (pillX < end + 6 && pillX + pillW + 6 > start) {
        pillX = end + 6
      }
    }
    if (pillX + pillW <= canvas.cfg.totalWidth - 2) {
      placed.push([pillX, pillX + pillW])
      canvas.headerSvgEl.appendChild(
        svgEl('rect', {
          x: pillX,
          y: 3,
          width: pillW,
          height: 18,
          rx: 9,
          ry: 9,
          fill: color,
          'fill-opacity': 0.16,
          stroke: color,
          'stroke-opacity': 0.4,
          'stroke-width': 1,
          'data-task-id': task.id,
          class: 'pm-gantt-milestone-pill'
        })
      )
      const label = svgEl('text', {
        x: pillX + pillW / 2,
        y: 12,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'data-task-id': task.id,
        class: 'pm-gantt-milestone-label'
      })
      label.textContent = clipped
      canvas.headerSvgEl.appendChild(label)
    }
  }

  canvas.svgEl.appendChild(linesG)
}

function taskSpanEndpoints(canvas: GanttCanvas, task: Task): { leftX: number; rightX: number } | null {
  if (task.type === 'milestone') {
    const date = parsePlainDate(task.due) ?? parsePlainDate(task.start)
    if (!date) return null
    const cx = dateToX(canvas.cfg, date) + canvas.cfg.dayWidth / 2
    return { leftX: cx - 10, rightX: cx + 10 }
  }
  const rollup = task.subtasks.length > 0 ? rollupTaskSpan(task) : null
  const start = rollup ? rollup.start : (parsePlainDate(task.start) ?? parsePlainDate(task.due))
  const due = rollup ? rollup.due : (parsePlainDate(task.due) ?? start)
  if (!start || !due) return null
  return {
    leftX: dateToX(canvas.cfg, start),
    rightX: dateToX(canvas.cfg, due.add({ days: 1 }))
  }
}

export function drawDependencyArrows(
  canvas: GanttCanvas,
  rows: GanttRow[],
  rowIndexByTaskId?: Map<string, number>
): void {
  const taskById = new Map<string, Task>()
  const fallbackIndex = new Map<string, number>()
  rows.forEach((row, i) => {
    taskById.set(row.task.id, row.task)
    fallbackIndex.set(row.task.id, i)
  })
  const visualRowOf = (id: string) => (rowIndexByTaskId ? rowIndexByTaskId.get(id) : fallbackIndex.get(id))

  const arrowGroup = svgEl('g', { class: 'pm-gantt-arrows' })

  for (const { task } of rows) {
    if (!task.dependencies?.length) continue
    const toRow = visualRowOf(task.id)
    if (toRow === undefined) continue
    const toEndpoints = taskSpanEndpoints(canvas, task)
    if (!toEndpoints) continue
    const toX = toEndpoints.leftX
    const toY = HEADER_HEIGHT + toRow * ROW_HEIGHT + ROW_HEIGHT / 2

    for (const depId of task.dependencies) {
      const depTask = taskById.get(depId)
      const fromRow = visualRowOf(depId)
      if (!depTask || fromRow === undefined) continue
      const fromEndpoints = taskSpanEndpoints(canvas, depTask)
      if (!fromEndpoints) continue
      const fromX = fromEndpoints.rightX
      const fromY = HEADER_HEIGHT + fromRow * ROW_HEIGHT + ROW_HEIGHT / 2

      const isConflict = toX < fromX - 1
      let d: string
      if (isConflict) {
        const elbowX1 = fromX + 12
        const elbowX2 = toX - 14
        const midY = fromRow === toRow ? fromY - ROW_HEIGHT * 0.44 : (fromY + toY) / 2
        d = `M ${fromX} ${fromY} L ${elbowX1} ${fromY} L ${elbowX1} ${midY} L ${elbowX2} ${midY} L ${elbowX2} ${toY} L ${toX} ${toY}`
      } else {
        const dx = Math.max(18, Math.abs(toX - fromX) * 0.45)
        d = `M ${fromX} ${fromY} C ${fromX + dx} ${fromY}, ${toX - dx} ${toY}, ${toX} ${toY}`
      }

      arrowGroup.appendChild(
        svgEl('path', {
          d,
          class: isConflict ? 'pm-gantt-arrow pm-gantt-arrow--conflict' : 'pm-gantt-arrow',
          'data-from-id': depId,
          'data-to-id': task.id,
          'marker-end': isConflict ? 'url(#pm-arrowhead-conflict)' : 'url(#pm-arrowhead)'
        })
      )
      arrowGroup.appendChild(
        svgEl('path', {
          d,
          class: 'pm-gantt-arrow-hit',
          'data-from-id': depId,
          'data-to-id': task.id,
          'data-from-title': depTask.title,
          'data-to-title': task.title
        })
      )
    }
  }

  const defs =
    canvas.svgEl.querySelector('defs') ?? canvas.svgEl.insertBefore(svgEl('defs', {}), canvas.svgEl.firstChild)
  const addMarker = (id: string, cls: string) => {
    const marker = svgEl('marker', {
      id,
      markerWidth: 8,
      markerHeight: 8,
      refX: 6,
      refY: 3,
      orient: 'auto'
    })
    marker.appendChild(svgEl('path', { d: 'M0,0 L0,6 L8,3 z', class: cls }))
    defs.appendChild(marker)
  }
  addMarker('pm-arrowhead', 'pm-gantt-arrowhead')
  addMarker('pm-arrowhead-conflict', 'pm-gantt-arrowhead-conflict')

  canvas.svgEl.appendChild(arrowGroup)
}

/** Draws a portfolio-level summary bar (min start -> max due, completion fill, milestones) on a project group row. */
export function drawProjectRollupBar(
  g: SVGGElement,
  canvas: GanttCanvas,
  project: Project,
  statuses: StatusConfig[],
  row: number
): void {
  const flat = flattenTasks(project.tasks)
    .map((f) => f.task)
    .filter((item) => !item.archived)
  if (!flat.length) return

  let minD: Temporal.PlainDate | null = null
  let maxD: Temporal.PlainDate | null = null
  let doneCount = 0
  const milestoneDates: Temporal.PlainDate[] = []

  for (const item of flat) {
    if (isTerminalStatus(item.status, statuses)) doneCount += 1
    const s = parsePlainDate(item.start) ?? parsePlainDate(item.due)
    const d = parsePlainDate(item.due) ?? s
    if (s && (!minD || Temporal.PlainDate.compare(s, minD) < 0)) minD = s
    if (d && (!maxD || Temporal.PlainDate.compare(d, maxD) > 0)) maxD = d
    const mDate = d ?? s
    if (item.type === 'milestone' && mDate) milestoneDates.push(mDate)
  }
  if (!minD || !maxD) return

  const x = Math.max(0, dateToX(canvas.cfg, minD))
  const xEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, maxD.add({ days: 1 })))
  const width = Math.max(12, xEnd - x)
  const y = HEADER_HEIGHT + row * ROW_HEIGHT + 12
  const height = ROW_HEIGHT - 24
  const pct = doneCount / flat.length

  const group = svgEl('g', { class: 'pm-gantt-project-rollup' })
  group.appendChild(
    svgEl('rect', {
      x,
      y,
      width,
      height,
      rx: 6,
      ry: 6,
      fill: project.color,
      stroke: project.color,
      class: 'pm-gantt-project-rollup-bar'
    })
  )
  if (pct > 0) {
    group.appendChild(
      svgEl('rect', {
        x,
        y,
        width: Math.max(6, width * pct),
        height,
        rx: 6,
        ry: 6,
        fill: project.color,
        class: 'pm-gantt-project-rollup-progress'
      })
    )
  }

  const cy = HEADER_HEIGHT + row * ROW_HEIGHT + ROW_HEIGHT / 2
  for (const md of milestoneDates) {
    const mx = dateToX(canvas.cfg, md) + canvas.cfg.dayWidth / 2
    const sz = 5
    group.appendChild(
      svgEl('polygon', {
        points: `${mx},${cy - sz} ${mx + sz},${cy} ${mx},${cy + sz} ${mx - sz},${cy}`,
        fill: project.color,
        class: 'pm-gantt-project-rollup-ms'
      })
    )
  }

  const labelText = `${Math.round(pct * 100)}% (${doneCount}/${flat.length})`
  if (width > 80) {
    const txt = svgEl('text', { x: x + 8, y: cy, class: 'pm-gantt-project-rollup-label' })
    txt.textContent = labelText
    group.appendChild(txt)
  }
  const tip = svgEl('title', {})
  tip.textContent = `${project.title} · ${labelText} · ${minD.toString()} → ${maxD.toString()}`
  group.appendChild(tip)
  g.appendChild(group)
}

/** Draws translucent full-height sprint/phase bands behind the Gantt body and top color strips in the header. */
export function drawPhaseBands(canvas: GanttCanvas, phases: ProjectPhase[], totalHeight: number): void {
  if (!phases.length) return
  const group = svgEl('g', { class: 'pm-gantt-phase-bands' })
  const bodyH = Math.max(0, totalHeight - HEADER_HEIGHT)

  for (const phase of phases) {
    const start = parsePlainDate(phase.start)
    const end = parsePlainDate(phase.end)
    if (!start || !end) continue
    const lo = Temporal.PlainDate.compare(start, end) <= 0 ? start : end
    const hi = Temporal.PlainDate.compare(start, end) <= 0 ? end : start
    const x = Math.max(0, dateToX(canvas.cfg, lo))
    const xEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, hi.add({ days: 1 })))
    if (xEnd <= 0 || x >= canvas.cfg.totalWidth) continue
    const width = Math.max(6, xEnd - x)

    group.appendChild(
      svgEl('rect', {
        x,
        y: HEADER_HEIGHT,
        width,
        height: bodyH,
        fill: phase.color,
        class: 'pm-gantt-phase-band'
      })
    )

    canvas.headerSvgEl.appendChild(
      svgEl('rect', {
        x,
        y: HEADER_HEIGHT - 3,
        width,
        height: 3,
        rx: 1.5,
        fill: phase.color,
        class: 'pm-gantt-phase-pill'
      })
    )
    if (width >= 48) {
      const clipped = truncateBarLabel(phase.title, width - 12)
      if (clipped) {
        const label = svgEl('text', {
          x: x + 6,
          y: HEADER_HEIGHT - 10,
          fill: phase.color,
          class: 'pm-gantt-phase-label'
        })
        label.textContent = clipped
        canvas.headerSvgEl.appendChild(label)
      }
    }
  }

  canvas.svgEl.appendChild(group)
}
