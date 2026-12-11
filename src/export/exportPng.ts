import { Notice, Platform, normalizePath } from 'obsidian'
import { type Project, flattenTasks, sanitizeFileName, t, today } from '@ganttra/core'
import { HEADER_HEIGHT, ROW_HEIGHT, resolvePriorityTier, truncateBarLabel } from '@ganttra/ui'
import type PMPlugin from '#main'
import { type ProjectScope, folderOf } from '#store'
import type { ProjectView } from '../views/ProjectView'

const SVG_COPY_PROPS = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'text-anchor',
  'dominant-baseline',
  'visibility'
] as const

function inlineSvgStyles(src: Element, dst: Element): void {
  const cs = getComputedStyle(src)
  for (const prop of SVG_COPY_PROPS) {
    const val = cs.getPropertyValue(prop)
    if (val) dst.setAttribute(prop, val)
  }
  const srcChildren = src.children
  const dstChildren = dst.children
  for (let i = 0; i < srcChildren.length && i < dstChildren.length; i++) {
    inlineSvgStyles(srcChildren[i], dstChildren[i])
  }
}

function makeSvgNode(tag: string, attrs: Record<string, string | number>): SVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const el = activeDocument.createElementNS(ns, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  return el
}

/**
 * Composites the left task rail and right Gantt timeline SVG into a crisp 2x PNG
 * saved right beside the project note.
 */
export interface ComposedGanttSvg {
  root: SVGElement
  totalW: number
  totalH: number
  scope: ProjectScope
  primary: Project
}

/** Builds a self-contained inline-styled SVG combining left rail and timeline canvas for PNG or SVG export. */
export function composeGanttSvg(view: ProjectView): ComposedGanttSvg {
  const scope = view.projectScope
  const primary = scope?.primary
  if (!scope || !primary) throw new Error('nothing to export: the view holds no project')

  const ganttView = view.getGanttView()
  const liveHeaderSvg = view.contentEl.querySelector<SVGSVGElement>('.pm-gantt-header-svg')
  const liveBodySvg = view.contentEl.querySelector<SVGSVGElement>('.pm-gantt-svg')
  if (!ganttView || !liveHeaderSvg || !liveBodySvg) {
    throw new Error('Gantt SVG elements not mounted')
  }

  const cs = getComputedStyle(view.contentEl)
  const bgCanvas = cs.getPropertyValue('--pm-surface-canvas').trim() || '#14151a'
  const bgSunken = cs.getPropertyValue('--pm-surface-sunken').trim() || '#191b22'
  const bgSubtle = cs.getPropertyValue('--pm-surface-subtle').trim() || '#1e2028'
  const borderSubtle = cs.getPropertyValue('--pm-border-subtle').trim() || 'rgba(255,255,255,0.08)'
  const textNormal = cs.getPropertyValue('--text-normal').trim() || '#e4e4e7'
  const textMuted = cs.getPropertyValue('--text-muted').trim() || '#a1a1aa'
  const fontFamily = cs.getPropertyValue('--font-interface').trim() || 'system-ui, sans-serif'

  const leftW = ganttView.getLabelWidth()
  const rightW = Number(liveBodySvg.getAttribute('width') ?? 800)
  const bodyH = Number(liveBodySvg.getAttribute('height') ?? 400)
  const bannerH = 44
  const totalW = leftW + rightW
  const totalH = bannerH + bodyH

  const root = makeSvgNode('svg', {
    xmlns: 'http://www.w3.org/2000/svg',
    width: totalW,
    height: totalH,
    viewBox: `0 0 ${totalW} ${totalH}`
  })

  // Background & Top Title Banner
  root.appendChild(makeSvgNode('rect', { x: 0, y: 0, width: totalW, height: totalH, fill: bgCanvas }))
  root.appendChild(makeSvgNode('rect', { x: 0, y: 0, width: totalW, height: bannerH, fill: bgSubtle }))
  root.appendChild(
    makeSvgNode('line', { x1: 0, y1: bannerH, x2: totalW, y2: bannerH, stroke: borderSubtle, 'stroke-width': 1 })
  )
  const bannerTitle = makeSvgNode('text', {
    x: 16,
    y: bannerH / 2,
    fill: textNormal,
    'font-family': fontFamily,
    'font-size': 15,
    'font-weight': 700,
    'dominant-baseline': 'central'
  })
  bannerTitle.textContent = scope.label()
  root.appendChild(bannerTitle)

  // Left Rail Background + Header
  root.appendChild(makeSvgNode('rect', { x: 0, y: bannerH, width: leftW, height: bodyH, fill: bgSunken }))
  root.appendChild(makeSvgNode('rect', { x: 0, y: bannerH, width: leftW, height: HEADER_HEIGHT, fill: bgSubtle }))
  root.appendChild(
    makeSvgNode('line', {
      x1: leftW,
      y1: bannerH,
      x2: leftW,
      y2: totalH,
      stroke: borderSubtle,
      'stroke-width': 1
    })
  )
  const railHeaderLabel = makeSvgNode('text', {
    x: 14,
    y: bannerH + HEADER_HEIGHT - 12,
    fill: textMuted,
    'font-family': fontFamily,
    'font-size': 11,
    'font-weight': 600
  })
  railHeaderLabel.textContent = t('columns.task')
  root.appendChild(railHeaderLabel)

  // Left Rail Rows
  const labelRows = Array.from(
    view.contentEl.querySelectorAll<HTMLElement>('.pm-gantt-left-body .pm-gantt-label-row')
  ).filter((row) => row.dataset.taskId)
  const taskMap = new Map(flattenTasks(scope.tasks()).map((f) => [f.task.id, f]))

  labelRows.forEach((rowEl, idx) => {
    const taskId = rowEl.dataset.taskId
    if (!taskId) return
    const entry = taskMap.get(taskId)
    if (!entry) return
    const { task, depth } = entry
    const rowY = bannerH + HEADER_HEIGHT + idx * ROW_HEIGHT
    const stColor = scope.configOf(task.id).statuses.find((s) => s.id === task.status)?.color ?? textMuted
    const priTier = resolvePriorityTier(task.priority, scope.configOf(task.id).priorities)
    const indentX = 14 + depth * 18
    const dotX = indentX + 6
    const dotY = rowY + ROW_HEIGHT / 2

    root.appendChild(
      makeSvgNode('line', {
        x1: 0,
        y1: rowY + ROW_HEIGHT,
        x2: leftW,
        y2: rowY + ROW_HEIGHT,
        stroke: borderSubtle,
        'stroke-width': 1
      })
    )
    root.appendChild(makeSvgNode('circle', { cx: dotX, cy: dotY, r: 3.5, fill: stColor }))

    if (priTier === 'critical' || priTier === 'high') {
      const gx = dotX + 9
      const gy = dotY - 4.5
      const chevronAttrs = {
        fill: 'none',
        stroke: textMuted,
        'stroke-width': 1.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round'
      }
      if (priTier === 'critical') {
        root.appendChild(
          makeSvgNode('path', {
            ...chevronAttrs,
            d: `M ${gx + 1.2} ${gy + 4.6} L ${gx + 4.5} ${gy + 1.5} L ${gx + 7.8} ${gy + 4.6}`
          })
        )
        root.appendChild(
          makeSvgNode('path', {
            ...chevronAttrs,
            d: `M ${gx + 1.2} ${gy + 8.0} L ${gx + 4.5} ${gy + 4.9} L ${gx + 7.8} ${gy + 8.0}`
          })
        )
      } else {
        root.appendChild(
          makeSvgNode('path', {
            ...chevronAttrs,
            d: `M ${gx + 1.2} ${gy + 6.2} L ${gx + 4.5} ${gy + 2.8} L ${gx + 7.8} ${gy + 6.2}`
          })
        )
      }
    }

    const titleX = priTier === 'critical' || priTier === 'high' ? dotX + 24 : dotX + 12
    const titleNode = makeSvgNode('text', {
      x: titleX,
      y: dotY,
      fill: textNormal,
      'font-family': fontFamily,
      'font-size': 12.5,
      'font-weight': task.subtasks.length ? 600 : priTier === 'low' ? 400 : 500,
      'dominant-baseline': 'central'
    })
    titleNode.textContent = truncateBarLabel(task.title, Math.max(60, leftW - titleX - 46))
    root.appendChild(titleNode)

    if (task.progress > 0) {
      const pctNode = makeSvgNode('text', {
        x: leftW - 12,
        y: dotY,
        fill: textMuted,
        'font-family': fontFamily,
        'font-size': 11,
        'text-anchor': 'end',
        'dominant-baseline': 'central'
      })
      pctNode.textContent = `${task.progress}%`
      root.appendChild(pctNode)
    }
  })

  // Clone right-side Timeline Body & Sticky Header with computed inline styles
  const bodyClone = liveBodySvg.cloneNode(true) as SVGSVGElement
  inlineSvgStyles(liveBodySvg, bodyClone)
  const bodyGroup = makeSvgNode('g', { transform: `translate(${leftW}, ${bannerH})` })
  while (bodyClone.firstChild) bodyGroup.appendChild(bodyClone.firstChild)
  root.appendChild(bodyGroup)

  const headerClone = liveHeaderSvg.cloneNode(true) as SVGSVGElement
  inlineSvgStyles(liveHeaderSvg, headerClone)
  const headerGroup = makeSvgNode('g', { transform: `translate(${leftW}, ${bannerH})` })
  while (headerClone.firstChild) headerGroup.appendChild(headerClone.firstChild)
  root.appendChild(headerGroup)

  return { root, totalW, totalH, scope, primary }
}

/**
 * Composites the left task rail and right Gantt timeline SVG into a crisp 2x PNG
 * saved right beside the project note.
 */
export async function exportGanttAsPng(plugin: PMPlugin, view: ProjectView): Promise<string> {
  let composed: ComposedGanttSvg
  try {
    composed = composeGanttSvg(view)
  } catch (err) {
    new Notice(t('export.pngFailed'))
    throw err
  }
  const { root, totalW, totalH, scope, primary } = composed

  const svgXml = new XMLSerializer().serializeToString(root)
  const svgBlob = new Blob([svgXml], { type: 'image/svg+xml;charset=utf-8' })
  const svgUrl = URL.createObjectURL(svgBlob)

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('SVG rasterization failed'))
      image.src = svgUrl
    })

    const scale = 2
    const canvas = createEl('canvas')
    canvas.width = Math.round(totalW * scale)
    canvas.height = Math.round(totalH * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D context unavailable')
    ctx.scale(scale, scale)
    ctx.drawImage(img, 0, 0, totalW, totalH)

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encode failed'))), 'image/png')
    })
    const buffer = await pngBlob.arrayBuffer()
    const folder = folderOf(primary.filePath)
    const fileName = `${sanitizeFileName(scope.label())}-gantt-${today().toString()}.png`
    const outPath = normalizePath(`${folder ? `${folder}/` : ''}${fileName}`)
    await plugin.app.vault.adapter.writeBinary(outPath, buffer)
    new Notice(t('export.pngSaved', { path: outPath }))

    if (Platform.isDesktopApp) {
      const app = plugin.app as typeof plugin.app & { openWithDefaultApp?: (path: string) => Promise<void> }
      await app.openWithDefaultApp?.(outPath)
    }
    return outPath
  } finally {
    URL.revokeObjectURL(svgUrl)
  }
}
