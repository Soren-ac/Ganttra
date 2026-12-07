import { type GanttWeekLabel, t, today } from '@ganttra/core'
import { svgEl } from '#dom'
import type { TimelineCfg } from './TimelineConfig'
import { ROW_HEIGHT, HEADER_HEIGHT, dateToX, dayX, isHiddenDay } from './TimelineConfig'

/** The two SVG surfaces a gantt draws on and the timeline they share. */
export interface GanttCanvas {
  svgEl: SVGSVGElement
  headerSvgEl: SVGSVGElement
  cfg: TimelineCfg
  weekLabel: GanttWeekLabel
}

function ensureWeekendPattern(svg: SVGSVGElement): void {
  const defs = svg.querySelector('defs') ?? svg.insertBefore(svgEl('defs', {}), svg.firstChild)
  if (defs.querySelector('#pm-weekend-stripe')) return
  const pattern = svgEl('pattern', {
    id: 'pm-weekend-stripe',
    width: 8,
    height: 8,
    patternUnits: 'userSpaceOnUse',
    patternTransform: 'rotate(45)'
  })
  pattern.appendChild(
    svgEl('line', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 8,
      class: 'pm-gantt-weekend-stripe'
    })
  )
  defs.appendChild(pattern)
}

export function renderGridLines(ctx: GanttCanvas, totalRows: number): void {
  ensureWeekendPattern(ctx.svgEl)
  const g = svgEl('g', { class: 'pm-gantt-grid' })

  const totalHeight = HEADER_HEIGHT + totalRows * ROW_HEIGHT
  const { startDate, totalDays, dayWidth, granularity } = ctx.cfg

  const todayX = dateToX(ctx.cfg, today())
  if (todayX >= 0 && todayX < ctx.cfg.totalWidth) {
    g.appendChild(
      svgEl('rect', {
        x: todayX,
        y: HEADER_HEIGHT,
        width: dayWidth,
        height: totalHeight - HEADER_HEIGHT,
        class: 'pm-gantt-today-band'
      })
    )
  }

  for (let i = 0; i < totalDays; i++) {
    const d = startDate.add({ days: i })
    const x = dayX(ctx.cfg, i)
    // A hidden day keeps its gridline, drawn where the next shown day starts.
    const isWeekend = (d.dayOfWeek === 6 || d.dayOfWeek === 7) && !isHiddenDay(ctx.cfg, i)
    const isMonday = d.dayOfWeek === 1
    const isFirst = d.day === 1

    if (isWeekend && (granularity === 'day' || granularity === 'week')) {
      g.appendChild(
        svgEl('rect', {
          x,
          y: HEADER_HEIGHT,
          width: dayWidth,
          height: totalHeight - HEADER_HEIGHT,
          class: 'pm-gantt-weekend'
        })
      )
      g.appendChild(
        svgEl('rect', {
          x,
          y: HEADER_HEIGHT,
          width: dayWidth,
          height: totalHeight - HEADER_HEIGHT,
          fill: 'url(#pm-weekend-stripe)'
        })
      )
    }

    const shouldDrawLine =
      (granularity === 'day' && isMonday) ||
      (granularity === 'week' && isMonday) ||
      (granularity === 'month' && isFirst) ||
      ((granularity === 'quarter' || granularity === 'year') && isFirst && (d.month - 1) % 3 === 0)

    if (shouldDrawLine) {
      g.appendChild(
        svgEl('line', {
          x1: x,
          y1: HEADER_HEIGHT,
          x2: x,
          y2: totalHeight,
          class: 'pm-gantt-gridline-v'
        })
      )
    }
  }

  for (let r = 0; r <= totalRows; r++) {
    const y = HEADER_HEIGHT + r * ROW_HEIGHT
    g.appendChild(
      svgEl('line', {
        x1: 0,
        y1: y,
        x2: ctx.cfg.totalWidth,
        y2: y,
        class: 'pm-gantt-gridline-h'
      })
    )
  }

  ctx.svgEl.appendChild(g)
}

export function renderTodayLine(ctx: GanttCanvas, svgHeight: number): void {
  const x = dateToX(ctx.cfg, today())
  if (x < 0 || x > ctx.cfg.totalWidth) return

  ctx.svgEl.appendChild(
    svgEl('line', {
      x1: x,
      y1: HEADER_HEIGHT,
      x2: x,
      y2: svgHeight,
      class: 'pm-gantt-today-line'
    })
  )

  const label = t('studio.todayPill')
  const pillW = Math.max(36, label.length * 10 + 16)
  const pillX = Math.max(2, Math.min(ctx.cfg.totalWidth - pillW - 2, x - pillW / 2))
  ctx.headerSvgEl.appendChild(
    svgEl('rect', {
      x: pillX,
      y: 3,
      width: pillW,
      height: 18,
      rx: 9,
      ry: 9,
      class: 'pm-gantt-today-pill'
    })
  )
  const pillText = svgEl('text', {
    x: pillX + pillW / 2,
    y: 12,
    class: 'pm-gantt-today-pill-text'
  })
  pillText.textContent = label
  ctx.headerSvgEl.appendChild(pillText)
  ctx.headerSvgEl.appendChild(
    svgEl('circle', {
      cx: x,
      cy: HEADER_HEIGHT - 3,
      r: 3.5,
      class: 'pm-gantt-today-diamond'
    })
  )
}
