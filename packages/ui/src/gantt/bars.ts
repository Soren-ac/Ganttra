import {
  type CustomFieldDef,
  type PriorityConfig,
  type StatusConfig,
  type Task,
  Temporal,
  displayName,
  flattenTasks,
  formatDateShort,
  getPriorityConfig,
  getStatusConfig,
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

/**
 * The bar itself: fill, progress, recurrence mark, label, the `aside` text past its end,
 * and tooltip. Parent tasks with subtasks render as sleek summary rollup bracket bars.
 */
export function drawTaskBar(
  g: SVGGElement,
  canvas: GanttCanvas,
  statuses: StatusConfig[],
  task: Task,
  row: number,
  color: string,
  aside = ''
): DrawnBar | null {
  const isSummary = task.subtasks.length > 0
  const rollup = isSummary ? rollupTaskSpan(task) : null
  const startDate = rollup ? rollup.start : parsePlainDate(task.start)
  const endDate = rollup ? rollup.due : parsePlainDate(task.due)
  // A task due on E occupies day E, so the bar's right edge sits at the start of E+1.
  const effectiveStart = startDate ?? endDate
  if (!effectiveStart) return null
  const effectiveEnd = (endDate ?? effectiveStart).add({ days: 1 })
  const effectiveProgress = rollup ? rollup.progress : task.progress

  const rowTop = HEADER_HEIGHT + row * ROW_HEIGHT
  const y = isSummary ? rowTop + 14 : rowTop + BAR_PADDING
  const height = isSummary ? 10 : ROW_HEIGHT - BAR_PADDING * 2
  const radius = isSummary ? 4 : BAR_BORDER_RADIUS
  const x = Math.max(0, dateToX(canvas.cfg, effectiveStart))
  const xEnd = Math.min(canvas.cfg.totalWidth, dateToX(canvas.cfg, effectiveEnd))
  const width = Math.max(8, xEnd - x)

  const barGroup = svgEl('g', {
    class: isSummary ? 'pm-gantt-bar-group pm-gantt-bar-group--summary' : 'pm-gantt-bar-group'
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
    stroke: color,
    'stroke-width': 1,
    'stroke-opacity': 0.5,
    opacity: 0.4,
    class: isSummary ? 'pm-gantt-bar pm-gantt-summary-bar' : 'pm-gantt-bar'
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
        opacity: 0.92,
        class: isSummary ? 'pm-gantt-bar-progress pm-gantt-summary-progress' : 'pm-gantt-bar-progress'
      })
    )
  }

  if (isSummary) {
    const capH = 6
    const capW = 6
    barGroup.appendChild(
      svgEl('polygon', {
        points: `${x},${y + height - 2} ${x + capW},${y + height - 2} ${x},${y + height + capH}`,
        fill: color,
        class: 'pm-gantt-summary-cap'
      })
    )
    barGroup.appendChild(
      svgEl('polygon', {
        points: `${x + width - capW},${y + height - 2} ${x + width},${y + height - 2} ${x + width},${y + height + capH}`,
        fill: color,
        class: 'pm-gantt-summary-cap'
      })
    )
  } else if (width > 20) {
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

  let asideX = x + width + 6
  if (task.recurrence) {
    const icon = svgEl('text', { x: x + width + 4, y: y + height / 2 + 5, class: 'pm-gantt-bar-icon' })
    icon.textContent = t('chip.recurring')
    barGroup.appendChild(icon)
    asideX += 20
  }
  if (aside) {
    const text = svgEl('text', { x: asideX, y: y + height / 2, class: 'pm-gantt-bar-aside' })
    text.textContent = aside
    barGroup.appendChild(text)
  } else if (isSummary) {
    const summaryText = truncateBarLabel(task.title, 200)
    if (summaryText) {
      const text = svgEl('text', { x: asideX, y: y + height / 2, class: 'pm-gantt-summary-label' })
      text.textContent = summaryText
      barGroup.appendChild(text)
    }
  }

  if (!isSummary && width > 55) {
    const text = truncateBarLabel(task.title, width - 16)
    if (text) {
      const label = svgEl('text', { x: x + 8, y: y + height / 2 + 4, class: 'pm-gantt-bar-label' })
      label.textContent = text
      barGroup.appendChild(label)
    }
  }

  const statusConfig = getStatusConfig(statuses, task.status)
  const tooltip = svgEl('title', {})
  const lines = [
    task.title,
    `${statusConfig?.label ?? task.status} · ${task.priority}`,
    `${t('gantt.tooltipStart', { date: task.start || '—' })}  ${t('gantt.tooltipDue', { date: task.due || '—' })}`,
    t('gantt.tooltipProgress', { percent: task.progress })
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
  const halo = 15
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
    opacity: 0.92,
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
export function drawMilestoneLabels(canvas: GanttCanvas, statuses: StatusConfig[], rows: GanttRow[]): void {
  const milestones = rows.filter(({ task }) => task.type === 'milestone' && (task.due || task.start))
  if (!milestones.length) return

  const linesG = svgEl('g', { class: 'pm-gantt-milestone-labels' })
  const totalH = HEADER_HEIGHT + rows.length * ROW_HEIGHT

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
          class: 'pm-gantt-milestone-pill'
        })
      )
      const label = svgEl('text', {
        x: pillX + pillW / 2,
        y: 12,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: 'pm-gantt-milestone-label',
        fill: color
      })
      label.textContent = clipped
      canvas.headerSvgEl.appendChild(label)
    }
  }

  canvas.svgEl.appendChild(linesG)
}

export function drawDependencyArrows(canvas: GanttCanvas, rows: GanttRow[]): void {
  const indexMap = new Map<string, number>()
  rows.forEach((row, i) => indexMap.set(row.task.id, i))

  const arrowGroup = svgEl('g', { class: 'pm-gantt-arrows' })

  for (const { task } of rows) {
    if (!task.dependencies?.length) continue
    const toRow = indexMap.get(task.id)
    if (toRow === undefined) continue
    const toY = HEADER_HEIGHT + toRow * ROW_HEIGHT + ROW_HEIGHT / 2
    const taskStart = parsePlainDate(task.start)
    if (!taskStart) continue
    const toX = dateToX(canvas.cfg, taskStart)

    for (const depId of task.dependencies) {
      const fromRow = indexMap.get(depId)
      if (fromRow === undefined) continue
      const depDue = parsePlainDate(rows[fromRow].task.due)
      if (!depDue) continue
      const fromX = dateToX(canvas.cfg, depDue.add({ days: 1 }))
      const fromY = HEADER_HEIGHT + fromRow * ROW_HEIGHT + ROW_HEIGHT / 2
      const midX = (fromX + toX) / 2
      arrowGroup.appendChild(
        svgEl('path', {
          d: `M ${fromX} ${fromY} C ${midX} ${fromY}, ${midX} ${toY}, ${toX} ${toY}`,
          class: 'pm-gantt-arrow',
          'data-from-id': depId,
          'data-to-id': task.id,
          'marker-end': 'url(#pm-arrowhead)'
        })
      )
    }
  }

  const defs =
    canvas.svgEl.querySelector('defs') ?? canvas.svgEl.insertBefore(svgEl('defs', {}), canvas.svgEl.firstChild)
  const marker = svgEl('marker', {
    id: 'pm-arrowhead',
    markerWidth: 8,
    markerHeight: 8,
    refX: 6,
    refY: 3,
    orient: 'auto'
  })
  marker.appendChild(svgEl('path', { d: 'M0,0 L0,6 L8,3 z', class: 'pm-gantt-arrowhead' }))
  defs.appendChild(marker)

  canvas.svgEl.appendChild(arrowGroup)
}
