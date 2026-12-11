import { MarkdownRenderChild, type MarkdownPostProcessorContext, setIcon } from 'obsidian'
import {
  type Project,
  type Task,
  type TaskQuery,
  applyTaskFilterPromote,
  flattenTasks,
  getCompleteStatusId,
  getDefaultStatusId,
  getPriorityConfig,
  isTerminalStatus,
  makeDefaultFilter,
  priorityIcon,
  t,
  today
} from '@ganttra/core'
import {
  type GanttCanvas,
  HEADER_HEIGHT,
  ROW_HEIGHT,
  barColor,
  buildTimelineConfig,
  dateToX,
  drawDependencyArrows,
  drawMilestoneDiamond,
  drawMilestoneLabels,
  drawRowHover,
  drawTaskBar,
  isIconName,
  renderGridLines,
  renderStatusDot,
  renderTimelineHeader,
  renderTodayLine,
  resolvePriorityTier,
  safeAsync,
  svgEl
} from '@ganttra/ui'
import type PMPlugin from '#main'
import { ProjectScope, personKeyer, resolveScopePaths, type ScopeSpec } from '#store'
import { type GanttraBlockOptions, parseGanttraBlockOptions } from './ganttBlockOptions'

export type { GanttraBlockOptions }
export { parseGanttraBlockOptions }

function buildBlockQuery(
  mode: GanttraBlockOptions['filter'],
  statuses: { id: string; complete: boolean }[]
): TaskQuery {
  const q: TaskQuery = { filter: makeDefaultFilter(), text: '' }
  if (mode === 'all') return q
  const doneIds = statuses.filter((s) => s.complete).map((s) => s.id)
  if (mode === 'active' && doneIds.length) {
    q.filter = { ...makeDefaultFilter(), conditions: [{ field: 'status', op: 'none', value: doneIds }] }
  } else if (mode === 'done' && doneIds.length) {
    q.filter = { ...makeDefaultFilter(), conditions: [{ field: 'status', op: 'any', value: doneIds }] }
  } else if (mode === 'overdue') {
    q.filter = { ...makeDefaultFilter(), conditions: [{ field: 'due', op: 'bucket', value: 'overdue' }] }
  } else if (mode === 'today') {
    q.filter = { ...makeDefaultFilter(), conditions: [{ field: 'due', op: 'bucket', value: 'today' }] }
  } else if (mode === 'this-week') {
    q.filter = { ...makeDefaultFilter(), conditions: [{ field: 'due', op: 'bucket', value: 'this-week' }] }
  }
  return q
}

class GanttraBlockChild extends MarkdownRenderChild {
  private unsubStore: (() => void) | null = null
  private watchedPaths = new Set<string>()

  constructor(
    containerEl: HTMLElement,
    private plugin: PMPlugin,
    private opts: GanttraBlockOptions
  ) {
    super(containerEl)
  }

  onload(): void {
    void this.renderBlock()
    this.unsubStore = this.plugin.store.onProjectChanged((path) => {
      if (this.watchedPaths.has(path) || this.opts.project?.toLowerCase() === 'all') {
        void this.renderBlock()
      }
    })
  }

  onunload(): void {
    this.unsubStore?.()
    this.unsubStore = null
  }

  private resolveTargetSpec(): ScopeSpec | null {
    const refs = this.plugin.index.projectRefs()
    if (!refs.length) return null
    const target = this.opts.project?.trim()
    if (!target || target.toLowerCase() === 'all') {
      return target?.toLowerCase() === 'all' ? { kind: 'vault' } : { kind: 'project', path: refs[0].path }
    }
    const lower = target.toLowerCase()
    const match =
      refs.find((r) => r.path.toLowerCase() === lower || r.title.toLowerCase() === lower) ??
      refs.find((r) => r.title.toLowerCase().includes(lower) || r.path.toLowerCase().includes(lower))
    return match ? { kind: 'project', path: match.path } : null
  }

  private async renderBlock(): Promise<void> {
    this.containerEl.empty()
    const spec = this.resolveTargetSpec()
    if (!spec) {
      this.containerEl.createDiv({ cls: 'pm-embed-empty', text: t('codeblock.noProjects') })
      return
    }
    const paths = resolveScopePaths(spec, this.plugin.index)
    this.watchedPaths = new Set(paths)
    const projects = (await Promise.all(paths.map((p) => this.plugin.store.loadProjectByPath(p)))).filter(
      (p): p is Project => p !== null
    )
    if (!projects.length) {
      this.containerEl.createDiv({ cls: 'pm-embed-empty', text: t('codeblock.noProjects') })
      return
    }

    const scope = new ProjectScope(spec, projects, this.plugin.store)
    const visibleTasks = applyTaskFilterPromote(
      scope.tasks(),
      buildBlockQuery(this.opts.filter, scope.config.statuses),
      scope.filterContext(personKeyer(this.plugin.app))
    )
    const rows = flattenTasks(visibleTasks).map((f) => ({ task: f.task, depth: f.depth }))
    const allFlat = flattenTasks(scope.tasks()).filter((f) => !f.task.archived)
    const doneCount = allFlat.filter((f) => isTerminalStatus(f.task.status, scope.configOf(f.task.id).statuses)).length
    const pct = allFlat.length ? Math.round((doneCount / allFlat.length) * 100) : 0

    const card = this.containerEl.createDiv('pm-root pm-embed-card')
    if (this.opts.height) {
      card.style.setProperty('--pm-embed-max-h', `${this.opts.height}px`)
    }

    const head = card.createDiv('pm-embed-head')
    const leftHead = head.createDiv('pm-embed-title-group')
    leftHead
      .createSpan('pm-embed-dot')
      .style.setProperty('--pm-chip-color', scope.primary?.color ?? 'var(--interactive-accent)')
    leftHead.createSpan({ cls: 'pm-embed-title', text: scope.label() })
    leftHead.createSpan({ cls: 'pm-embed-meta', text: `${pct}% · ${doneCount}/${allFlat.length}` })

    const openBtn = head.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--outline pm-embed-open-btn',
      text: t('studio.openInStudio'),
      attr: { type: 'button' }
    })
    openBtn.addEventListener(
      'click',
      safeAsync(() => this.plugin.router.openScope(spec))
    )

    const body = card.createDiv('pm-embed-body')
    const cfg = buildTimelineConfig(visibleTasks, this.opts.scale, { zoom: 100, minWidth: 520 })
    const leftW = 200
    const svgHeight = HEADER_HEIGHT + Math.max(1, rows.length) * ROW_HEIGHT

    const rail = body.createDiv('pm-embed-rail')
    rail.style.width = `${leftW}px`
    rail.style.minWidth = `${leftW}px`
    const railHead = rail.createDiv('pm-gantt-left-header')
    railHead.style.height = `${HEADER_HEIGHT}px`
    railHead.createSpan({ cls: 'pm-gantt-left-header-label', text: t('columns.task') })

    const right = body.createDiv('pm-embed-timeline')
    const headerWrap = right.createDiv('pm-gantt-header-sticky')
    headerWrap.style.width = `${cfg.totalWidth}px`
    headerWrap.style.height = `${HEADER_HEIGHT}px`
    const headerSvgEl = svgEl('svg', { width: cfg.totalWidth, height: HEADER_HEIGHT, class: 'pm-gantt-header-svg' })
    headerWrap.appendChild(headerSvgEl)

    const svgWrap = right.createDiv('pm-gantt-svg-container')
    svgWrap.style.width = `${cfg.totalWidth}px`
    svgWrap.style.marginTop = `-${HEADER_HEIGHT}px`
    const bodySvg = svgEl('svg', { width: cfg.totalWidth, height: svgHeight, class: 'pm-gantt-svg' })
    svgWrap.appendChild(bodySvg)

    const canvas: GanttCanvas = {
      svgEl: bodySvg,
      headerSvgEl,
      cfg,
      weekLabel: this.plugin.settings.ganttWeekLabel
    }
    renderTimelineHeader(canvas)
    renderGridLines(canvas, rows.length)
    renderTodayLine(canvas, svgHeight)

    const barsGroup = svgEl('g', { class: 'pm-gantt-bars' })
    bodySvg.appendChild(barsGroup)

    const openTask = (task: Task) => {
      const owner = scope.projectOf(task.id)
      if (!owner) return
      void this.plugin.router.openTaskInStudio(owner.filePath, task.id)
    }

    rows.forEach(({ task, depth }, rowIdx) => {
      const rowEl = rail.createDiv('pm-gantt-label-row')
      rowEl.style.height = `${ROW_HEIGHT}px`
      rowEl.style.paddingLeft = `${depth * 14 + 10}px`
      const statuses = scope.configOf(task.id).statuses
      const dotHit = rowEl.createSpan({
        cls: 'pm-gantt-dot-hit',
        attr: { title: t('codeblock.toggleDoneTip') }
      })
      renderStatusDot(dotHit, task.status, statuses, 'pm-gantt-label-dot')
      dotHit.addEventListener(
        'click',
        safeAsync(async (e: MouseEvent) => {
          e.stopPropagation()
          const owner = scope.projectOf(task.id)
          if (!owner) return
          const done = isTerminalStatus(task.status, statuses)
          const nextStatus = done ? getDefaultStatusId(statuses) : getCompleteStatusId(statuses)
          await this.plugin.store.updateTask(owner, task.id, {
            status: nextStatus,
            progress: done ? 0 : 100
          })
          await this.renderBlock()
        })
      )
      const taskCfg = scope.configOf(task.id)
      const pCfg = getPriorityConfig(taskCfg.priorities, task.priority)
      const pRank = taskCfg.priorities.findIndex((p) => p.id === task.priority)
      const priBadge = rowEl.createSpan({
        cls:
          pRank === 0 || pRank === 1
            ? 'pm-gantt-priority-hit pm-gantt-priority-hit--elevated pm-gantt-priority-hit--static'
            : 'pm-gantt-priority-hit pm-gantt-priority-hit--static',
        attr: { title: pCfg?.label ?? task.priority }
      })
      priBadge.style.setProperty('--pm-priority-color', pCfg?.color ?? 'var(--text-muted)')
      priBadge.dataset.priority = task.priority
      const pIcon = priorityIcon(taskCfg.priorities, task.priority, taskCfg.priorityIcons)
      if (pIcon && isIconName(pIcon)) setIcon(priBadge, pIcon)
      else if (pCfg?.icon) priBadge.setText(pCfg.icon)
      else priBadge.createSpan({ cls: 'pm-gantt-priority-bar' })

      rowEl.createSpan({ cls: 'pm-gantt-label-title', text: task.title })
      if (task.docs?.length) {
        const badge = rowEl.createSpan('pm-gantt-doc-badge')
        setIcon(badge.createSpan('pm-gantt-doc-badge-icon'), 'file-text')
        badge.createSpan({ text: String(task.docs.length) })
      }
      rowEl.addEventListener('click', () => openTask(task))

      if (!task.start && !task.due && task.subtasks.length === 0) return
      const color = barColor(canvas, scope.configOf(task.id).statuses, task)
      drawRowHover(barsGroup, canvas, rowIdx)
      if (task.type === 'milestone') {
        const diamond = drawMilestoneDiamond(barsGroup, canvas, task, rowIdx, color)
        diamond?.addEventListener('click', () => openTask(task))
      } else {
        const drawn = drawTaskBar(
          barsGroup,
          canvas,
          scope.configOf(task.id).statuses,
          task,
          rowIdx,
          color,
          '',
          false,
          pCfg,
          resolvePriorityTier(task.priority, taskCfg.priorities)
        )
        drawn?.rect.addEventListener('click', () => openTask(task))
      }
    })

    drawDependencyArrows(canvas, rows)
    drawMilestoneLabels(canvas, scope.config.statuses, rows)

    const todayX = dateToX(cfg, today())
    right.scrollLeft = Math.max(0, todayX - 180)
  }
}

export function renderGanttraCodeBlock(
  plugin: PMPlugin,
  source: string,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext
): void {
  const opts = parseGanttraBlockOptions(source)
  ctx.addChild(new GanttraBlockChild(el, plugin, opts))
}
