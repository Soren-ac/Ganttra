import { Notice } from 'obsidian'
import type PMPlugin from '#main'
import type { ProjectScope } from '#store'
import { safeAsync, svgEl } from '@ganttra/ui'
import { t } from '@ganttra/core'

export interface LinkState {
  active: boolean
  taskId: string | null
  side: 'left' | 'right' | null
  dotEl: SVGElement | null
  previewPath: SVGPathElement | null
  moveCleanup: (() => void) | null
}

export function makeLinkState(): LinkState {
  return { active: false, taskId: null, side: null, dotEl: null, previewPath: null, moveCleanup: null }
}

export function cancelLink(link: LinkState): void {
  link.moveCleanup?.()
  link.moveCleanup = null
  link.previewPath?.remove()
  link.previewPath = null
  if (link.dotEl) link.dotEl.classList.remove('pm-gantt-link-dot--active')
  link.active = false
  link.taskId = null
  link.side = null
  link.dotEl = null
}

/** Returns true if a dependency was created, meaning the caller should refresh. */
export function handleLinkDotClick(
  dotEl: SVGElement,
  taskId: string,
  side: 'left' | 'right',
  link: LinkState,
  plugin: PMPlugin,
  scope: ProjectScope,
  onRefresh: () => Promise<void>
): void {
  if (!link.active) {
    link.active = true
    link.taskId = taskId
    link.side = side
    link.dotEl = dotEl
    dotEl.classList.add('pm-gantt-link-dot--active')

    const svg = dotEl.ownerSVGElement
    if (svg) {
      const originX = Number(dotEl.getAttribute('cx') ?? 0)
      const originY = Number(dotEl.getAttribute('cy') ?? 0)
      const preview = svgEl('path', {
        class: 'pm-gantt-link-preview',
        'pointer-events': 'none',
        d: `M ${originX} ${originY} L ${originX} ${originY}`
      })
      svg.appendChild(preview)
      link.previewPath = preview

      const onMove = (ev: MouseEvent) => {
        const rect = svg.getBoundingClientRect()
        const cursorX = ev.clientX - rect.left
        const cursorY = ev.clientY - rect.top
        const x1 = side === 'right' ? originX : cursorX
        const y1 = side === 'right' ? originY : cursorY
        const x2 = side === 'right' ? cursorX : originX
        const y2 = side === 'right' ? cursorY : originY
        const dx = Math.max(24, Math.abs(x2 - x1) * 0.45)
        preview.setAttribute('d', `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`)
      }
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') cancelLink(link)
      }
      svg.addEventListener('mousemove', onMove)
      activeDocument.addEventListener('keydown', onKey)
      link.moveCleanup = () => {
        svg.removeEventListener('mousemove', onMove)
        activeDocument.removeEventListener('keydown', onKey)
      }
    }
    return
  }

  if (link.taskId === taskId) {
    cancelLink(link)
    return
  }

  const otherTaskId = link.taskId
  if (otherTaskId === null) {
    cancelLink(link)
    return
  }

  if (link.side === side) {
    new Notice(t('gantt.linkDirection'))
    return
  }

  // Finish-to-start: the right dot is the predecessor, and the successor (left dot)
  // is the one that carries the dependency.
  const predecessorId = side === 'right' ? taskId : otherTaskId
  const successorId = side === 'left' ? taskId : otherTaskId

  cancelLink(link)

  // The two bars can belong to different projects, and the dependency belongs to the
  // successor's.
  const successor = scope.taskById(successorId)
  const project = scope.projectOf(successorId)
  if (!successor || !project) {
    new Notice(t('gantt.linkGone'))
    return
  }

  if (successor.dependencies.includes(predecessorId)) {
    new Notice(t('gantt.linkExists'))
    return
  }

  if (plugin.index.wouldCreateCycle(successorId, predecessorId)) {
    new Notice(t('gantt.linkCycle'))
    return
  }

  const deps = [...successor.dependencies, predecessorId]
  void safeAsync(async () => {
    try {
      await plugin.store.updateTask(project, successorId, { dependencies: deps })
    } catch (err) {
      new Notice(t('gantt.linkSaveFailed'))
      console.error('GanttLinkHandler: save failed', err)
      return
    }
    await plugin.store.scheduleAfterChange(project, successorId)
    await onRefresh()
  })()
}
