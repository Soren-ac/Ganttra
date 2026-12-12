import { setIcon } from 'obsidian'
import type PMPlugin from '#main'
import {
  type Project,
  type ResolvedProjectConfig,
  type Task,
  Temporal,
  addDays,
  displayName,
  findTaskById,
  flattenTasks,
  getCompleteStatusId,
  getDefaultStatusId,
  isTerminalStatus,
  locale,
  makeTask,
  parsePlainDate,
  priorityIcon,
  t,
  today
} from '@ganttra/core'
import { Avatar, isIconName, safeAsync } from '@ganttra/ui'
import { applySopStepsToTask, getBuiltinSopPresets, parseCustomSopChain } from '../../store/sopPresets'
import {
  createTaskDocNote,
  fileToWikilink,
  matchPersonNotes,
  personColor,
  personKey,
  personNotes,
  resolveVaultLinkFile
} from '#store'
import { confirmDialog, openNotePicker } from '#ui/ModalFactory'

export interface InspectorCallbacks {
  onClose: () => void
  onRefresh: () => Promise<void>
}

const RECURRENCE_OPTIONS = [
  { id: 'none', labelKey: 'studio.recurrenceNone' },
  { id: 'daily', labelKey: 'studio.recurrenceDaily' },
  { id: 'weekly', labelKey: 'studio.recurrenceWeekly' },
  { id: 'monthly', labelKey: 'studio.recurrenceMonthly' }
] as const

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatDocTimestamp(mtime: number): string {
  const date = new Date(mtime)
  const nowYear = new Date().getFullYear()
  if (date.getFullYear() === nowYear) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/**
 * Slide-over right inspector drawer mounted inside the Studio body.
 * Supports full task editing with instant auto-save directly to Markdown.
 */
export class TaskInspectorDrawer {
  readonly el: HTMLElement
  private project: Project | null = null
  private taskId: string | null = null
  private paintedTaskId: string | null = null
  private requestSeq = 0
  private drawerCleanupFns: (() => void)[] = []

  constructor(
    parentEl: HTMLElement,
    private plugin: PMPlugin,
    private callbacks: InspectorCallbacks
  ) {
    this.el = parentEl.createDiv({
      cls: 'pm-inspector',
      attr: { role: 'complementary', 'aria-label': t('common.task') }
    })
  }

  get currentTaskId(): string | null {
    return this.taskId
  }

  get isOpen(): boolean {
    return this.el.hasClass('is-open')
  }

  open(project: Project, task: Task): void {
    this.project = project
    this.taskId = task.id
    this.el.addClass('is-open')
    const seq = ++this.requestSeq
    this.paint(project, task)
    void this.loadAndRepaint(project, task, seq)
  }

  private async loadAndRepaint(project: Project, task: Task, seq: number): Promise<void> {
    await this.plugin.store.loadTaskBody(task)
    if (seq !== this.requestSeq || this.taskId !== task.id) return
    const fresh = findTaskById(project, task.id)
    if (fresh) this.paint(project, fresh)
  }

  sync(project: Project | null): void {
    if (!this.isOpen || !this.taskId || !project) return
    const fresh = findTaskById(project, this.taskId)
    if (!fresh) {
      this.close()
      return
    }
    this.project = project
    this.paint(project, fresh)
  }

  private clearDrawerCleanup(): void {
    for (const fn of this.drawerCleanupFns) fn()
    this.drawerCleanupFns = []
  }

  close(silent = false): void {
    this.clearDrawerCleanup()
    this.requestSeq++
    this.taskId = null
    this.paintedTaskId = null
    this.project = null
    this.el.removeClass('is-open')
    if (!silent) this.callbacks.onClose()
  }

  private paint(project: Project, task: Task): void {
    const prevBodyScroll =
      this.paintedTaskId === task.id ? (this.el.querySelector<HTMLElement>('.pm-inspector-body')?.scrollTop ?? 0) : 0
    this.clearDrawerCleanup()
    const config: ResolvedProjectConfig = this.plugin.store.configFor(project)
    const statusCfg = config.statuses.find((s) => s.id === task.status)
    const priorityCfg = config.priorities.find((p) => p.id === task.priority)
    this.el.style.setProperty('--pm-inspector-accent', priorityCfg?.color ?? statusCfg?.color ?? project.color)

    this.el.empty()

    // Header
    const head = this.el.createDiv('pm-inspector-head')
    const crumb = head.createDiv('pm-inspector-crumb')
    crumb.createSpan({ cls: 'pm-inspector-proj-dot' }).style.setProperty('--pm-chip-color', project.color)
    crumb.createSpan({ cls: 'pm-inspector-proj-name', text: project.title })
    const idChip = crumb.createEl('button', {
      cls: 'pm-inspector-id',
      text: task.id,
      attr: { type: 'button', title: task.id }
    })
    idChip.addEventListener('click', () => {
      void navigator.clipboard?.writeText(task.id)
      idChip.addClass('is-copied')
      window.setTimeout(() => idChip.removeClass('is-copied'), 900)
    })

    const closeBtn = head.createEl('button', {
      cls: 'clickable-icon pm-inspector-close',
      attr: { type: 'button', 'aria-label': t('common.close') }
    })
    setIcon(closeBtn, 'x')
    closeBtn.addEventListener('click', () => this.close())

    // Body
    const body = this.el.createDiv('pm-inspector-body')

    // Title inline editor
    const titleInput = body.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-title-input',
      value: task.title
    })
    const commitTitle = safeAsync(async () => {
      const next = titleInput.value.trim()
      if (!next || next === task.title) {
        titleInput.value = task.title
        return
      }
      await this.plugin.store.updateTask(project, task.id, { title: next })
      await this.callbacks.onRefresh()
    })
    titleInput.addEventListener('blur', commitTitle)
    titleInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') titleInput.blur()
      if (e.key === 'Escape') {
        titleInput.value = task.title
        titleInput.blur()
      }
    })

    // 1-click Status pills
    const statusSec = body.createDiv('pm-inspector-sec')
    statusSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorStatus') })
    const statusPills = statusSec.createDiv('pm-inspector-pills')
    for (const s of config.statuses) {
      const btn = statusPills.createEl('button', {
        cls: `pm-inspector-pill ${task.status === s.id ? 'is-active' : ''}`,
        attr: { type: 'button' }
      })
      btn.style.setProperty('--pm-pill-color', s.color)
      btn.createSpan('pm-inspector-pill-dot')
      btn.createSpan({ text: s.label })
      btn.addEventListener(
        'click',
        safeAsync(async () => {
          if (task.status === s.id) return
          const donePatch = s.complete && task.progress < 100 ? { progress: 100 } : {}
          await this.plugin.store.updateTask(project, task.id, { status: s.id, ...donePatch })
          await this.callbacks.onRefresh()
        })
      )
    }

    // 1-click Priority pills
    const priSec = body.createDiv('pm-inspector-sec')
    priSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorPriority') })
    const priPills = priSec.createDiv('pm-inspector-pills')
    for (const p of config.priorities) {
      const btn = priPills.createEl('button', {
        cls: `pm-inspector-pill ${task.priority === p.id ? 'is-active' : ''}`,
        attr: { type: 'button' }
      })
      btn.style.setProperty('--pm-pill-color', p.color)
      const icon = priorityIcon(config.priorities, p.id, config.priorityIcons)
      if (icon && isIconName(icon)) {
        const iconEl = btn.createSpan('pm-inspector-pill-icon')
        setIcon(iconEl, icon)
      } else {
        btn.createSpan('pm-inspector-pill-dot')
      }
      btn.createSpan({ text: p.label })
      btn.addEventListener(
        'click',
        safeAsync(async () => {
          if (task.priority === p.id) return
          await this.plugin.store.updateTask(project, task.id, { priority: p.id })
          await this.callbacks.onRefresh()
        })
      )
    }

    // Schedule + quick presets + milestone toggle
    this.paintScheduleSection(body, project, task)

    // Progress slider
    const progSec = body.createDiv('pm-inspector-sec')
    const progHead = progSec.createDiv('pm-inspector-sec-head')
    progHead.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorProgress') })
    const progVal = progHead.createSpan({ cls: 'pm-inspector-prog-val', text: `${task.progress}%` })
    const slider = progSec.createEl('input', {
      type: 'range',
      cls: 'pm-inspector-slider',
      attr: { min: '0', max: '100', step: '5', value: String(task.progress) }
    })
    slider.value = String(task.progress)
    slider.style.setProperty('--pm-slider-pct', `${task.progress}%`)
    slider.addEventListener('input', () => {
      progVal.setText(`${slider.value}%`)
      slider.style.setProperty('--pm-slider-pct', `${slider.value}%`)
    })
    slider.addEventListener(
      'change',
      safeAsync(async () => {
        const progress = Number(slider.value)
        await this.plugin.store.updateTask(project, task.id, { progress })
        await this.callbacks.onRefresh()
      })
    )

    // Assignees section
    this.paintAssigneesSection(body, project, task)

    // Related documents section (sorted newest modified first)
    this.paintDocsSection(body, project, task)

    // Subtasks checklist + inline add
    this.paintSubtasksSection(body, project, task, config)

    // Dependencies (always visible with unified custom prerequisite dropdown)
    this.paintDependenciesSection(body, project, task, config)

    // Recurrence
    this.paintRecurrenceSection(body, project, task)

    // Tags + inline add
    this.paintTagsSection(body, project, task)

    // Custom fields (if defined)
    if (config.customFields.length) {
      this.paintCustomFieldsSection(body, project, task, config)
    }

    // Notes
    const noteSec = body.createDiv('pm-inspector-sec')
    noteSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorNotes') })
    const notes = noteSec.createEl('textarea', {
      cls: 'pm-inspector-notes',
      placeholder: t('studio.inspectorNotesPlaceholder')
    })
    notes.value = task.description
    notes.addEventListener(
      'blur',
      safeAsync(async () => {
        if (notes.value === task.description) return
        await this.plugin.store.updateTask(project, task.id, { description: notes.value })
      })
    )

    // Footer
    const foot = this.el.createDiv('pm-inspector-foot')
    if (task.filePath) {
      const openBtn = foot.createEl('button', {
        cls: 'pm-chip-btn pm-chip-btn--outline',
        text: t('studio.inspectorOpenNote'),
        attr: { type: 'button' }
      })
      openBtn.addEventListener(
        'click',
        safeAsync(async () => {
          if (task.filePath) await this.plugin.openAsMarkdown(task.filePath)
        })
      )
    }
    foot.createDiv('pm-footer-spacer')
    const delBtn = foot.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--danger',
      text: t('studio.inspectorDelete'),
      attr: { type: 'button' }
    })
    delBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const ok = await confirmDialog(this.plugin.app, t('dialog.confirmDeleteTask', { title: task.title }))
        if (!ok) return
        await this.plugin.store.deleteTask(project, task.id)
        this.close()
        await this.callbacks.onRefresh()
      })
    )
    this.paintedTaskId = task.id
    if (prevBodyScroll > 0) body.scrollTop = prevBodyScroll
  }

  private paintScheduleSection(body: HTMLElement, project: Project, task: Task): void {
    const schedSec = body.createDiv('pm-inspector-sec')
    const schedHead = schedSec.createDiv('pm-inspector-sec-head')
    schedHead.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorSchedule') })
    const milestoneBtn = schedHead.createEl('button', {
      cls: `pm-inspector-mini-toggle ${task.type === 'milestone' ? 'is-active' : ''}`,
      text: t('studio.inspectorMilestone'),
      attr: { type: 'button' }
    })
    milestoneBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const nextType = task.type === 'milestone' ? 'task' : 'milestone'
        const patch: Partial<Task> = { type: nextType }
        if (nextType === 'milestone') {
          const anchor = task.due || task.start || today().toString()
          patch.start = anchor
          patch.due = anchor
        }
        await this.plugin.store.updateTask(project, task.id, patch)
        await this.callbacks.onRefresh()
      })
    )

    const datesGrid = schedSec.createDiv('pm-inspector-dates')
    const startInput = datesGrid.createEl('input', { type: 'date', cls: 'pm-prop-date', value: task.start || '' })
    datesGrid.createSpan({ cls: 'pm-inspector-date-arrow', text: '→' })
    const dueInput = datesGrid.createEl('input', { type: 'date', cls: 'pm-prop-date', value: task.due || '' })

    const saveDates = safeAsync(async () => {
      await this.plugin.store.updateTask(project, task.id, { start: startInput.value, due: dueInput.value })
      await this.plugin.store.scheduleAfterChange(project, task.id)
      await this.callbacks.onRefresh()
    })
    startInput.addEventListener('change', saveDates)
    dueInput.addEventListener('change', saveDates)

    const presets = schedSec.createDiv('pm-inspector-presets')
    for (const [labelKey, days] of [
      ['studio.preset3d', 2],
      ['studio.preset1w', 6],
      ['studio.preset2w', 13]
    ] as const) {
      const presetBtn = presets.createEl('button', {
        cls: 'pm-inspector-preset-btn',
        text: t(labelKey),
        attr: { type: 'button' }
      })
      presetBtn.addEventListener(
        'click',
        safeAsync(async () => {
          const base = task.start || today().toString()
          await this.plugin.store.updateTask(project, task.id, {
            type: 'task',
            start: base,
            due: addDays(base, days)
          })
          await this.plugin.store.scheduleAfterChange(project, task.id)
          await this.callbacks.onRefresh()
        })
      )
    }
  }

  private paintAssigneesSection(body: HTMLElement, project: Project, task: Task): void {
    const sec = body.createDiv('pm-inspector-sec')
    sec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorAssignees') })

    const currentKeys = new Set(task.assignees.map((a) => personKey(this.plugin.app, a)))
    if (task.assignees.length) {
      const activeRow = sec.createDiv('pm-inspector-pills')
      for (const raw of task.assignees) {
        const name = displayName(raw)
        const chip = activeRow.createDiv('pm-inspector-tag pm-inspector-assignee-chip')
        new Avatar(chip)
          .setName(name)
          .setSize('sm')
          .setColor(personColor(this.plugin.app, raw, project.filePath))
        chip.createSpan({ text: name })
        const rm = chip.createEl('button', {
          cls: 'pm-inspector-tag-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': t('common.remove') }
        })
        rm.addEventListener(
          'click',
          safeAsync(async () => {
            await this.plugin.store.updateTask(project, task.id, {
              assignees: task.assignees.filter((x) => x !== raw)
            })
            await this.callbacks.onRefresh()
          })
        )
      }
    }

    // Candidate 1-click quick-assign pills
    const pool = new Map<string, string>()
    for (const raw of [...project.teamMembers, ...this.plugin.settings.globalTeamMembers]) {
      const k = personKey(this.plugin.app, raw)
      if (!currentKeys.has(k) && !pool.has(k)) pool.set(k, raw)
    }
    for (const file of personNotes(this.plugin.app, this.plugin.settings.peopleFolder)) {
      const k = file.path
      if (!currentKeys.has(k) && !pool.has(k)) pool.set(k, file.basename)
    }
    if (pool.size) {
      const candRow = sec.createDiv('pm-inspector-pills')
      for (const candidate of [...pool.values()].slice(0, 4)) {
        const name = displayName(candidate)
        const addBtn = candRow.createEl('button', {
          cls: 'pm-inspector-preset-btn',
          text: `+ ${name}`,
          attr: { type: 'button' }
        })
        addBtn.addEventListener(
          'click',
          safeAsync(async () => {
            const matched = matchPersonNotes(
              this.plugin.app,
              this.plugin.settings.peopleFolder,
              [candidate],
              task.filePath ?? project.filePath
            )
            const stored = matched[0]?.link ?? candidate
            await this.plugin.store.updateTask(project, task.id, { assignees: [...task.assignees, stored] })
            await this.callbacks.onRefresh()
          })
        )
      }
    }

    const input = sec.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('studio.inspectorAssigneePlaceholder')
    })
    input.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const name = input.value.trim()
        if (!name) return
        input.value = ''
        const matched = matchPersonNotes(
          this.plugin.app,
          this.plugin.settings.peopleFolder,
          [name],
          task.filePath ?? project.filePath
        )
        const stored = matched[0]?.link ?? name
        const key = personKey(this.plugin.app, stored)
        if (currentKeys.has(key)) return
        await this.plugin.store.updateTask(project, task.id, { assignees: [...task.assignees, stored] })
        await this.callbacks.onRefresh()
      })
    )
  }

  private paintSubtasksSection(body: HTMLElement, project: Project, task: Task, config: ResolvedProjectConfig): void {
    const subSec = body.createDiv('pm-inspector-sec')
    const subHead = subSec.createDiv('pm-inspector-sec-head')
    const labelWrap = subHead.createDiv('pm-inspector-label-group')
    labelWrap.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorSubtasks') })
    if (task.subtasks.length) {
      const doneSubs = task.subtasks.filter((s) => isTerminalStatus(s.status, config.statuses)).length
      labelWrap.createSpan({ cls: 'pm-inspector-count', text: `${doneSubs}/${task.subtasks.length}` })
    }
    const sopToggle = subHead.createEl('button', {
      cls: 'pm-inspector-mini-toggle pm-sop-trigger',
      text: t('sop.applyBtn'),
      attr: { type: 'button' }
    })
    const sopMenu = subSec.createDiv('pm-sop-menu pm-hidden')
    for (const preset of getBuiltinSopPresets(locale())) {
      const itemBtn = sopMenu.createEl('button', {
        cls: 'pm-sop-item',
        text: preset.label,
        attr: { type: 'button' }
      })
      itemBtn.addEventListener(
        'click',
        safeAsync(async () => {
          sopMenu.addClass('pm-hidden')
          await applySopStepsToTask(this.plugin, project, task, preset.steps, this.callbacks.onRefresh)
        })
      )
    }
    const sopCustom = sopMenu.createEl('input', {
      type: 'text',
      cls: 'pm-sop-input',
      placeholder: t('sop.customPlaceholder')
    })
    sopCustom.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const steps = parseCustomSopChain(sopCustom.value)
        if (!steps.length) return
        sopCustom.value = ''
        sopMenu.addClass('pm-hidden')
        await applySopStepsToTask(this.plugin, project, task, steps, this.callbacks.onRefresh)
      })
    )
    sopToggle.addEventListener('click', () => {
      sopMenu.toggleClass('pm-hidden', !sopMenu.hasClass('pm-hidden'))
      if (!sopMenu.hasClass('pm-hidden')) sopCustom.focus()
    })
    const subList = subSec.createDiv('pm-inspector-subtasks')
    const completeStatus = getCompleteStatusId(config.statuses)
    const defaultStatus = getDefaultStatusId(config.statuses)
    for (const sub of task.subtasks) {
      const row = subList.createDiv('pm-inspector-sub-row')
      const done = isTerminalStatus(sub.status, config.statuses)
      const cb = row.createEl('input', { type: 'checkbox', cls: 'pm-checkbox' })
      cb.checked = done
      cb.addEventListener(
        'change',
        safeAsync(async () => {
          await this.plugin.store.updateTask(project, sub.id, {
            status: cb.checked ? completeStatus : defaultStatus,
            progress: cb.checked ? 100 : 0
          })
          await this.callbacks.onRefresh()
        })
      )
      const label = row.createSpan({
        cls: `pm-inspector-sub-title ${done ? 'is-done' : ''}`,
        text: sub.title
      })
      label.addEventListener('click', () => this.open(project, sub))
    }
    const subInput = subSec.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('studio.addSubtaskPlaceholder')
    })
    subInput.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const title = subInput.value.trim()
        if (!title) return
        subInput.value = ''
        const start = task.start || today().toString()
        const base = parsePlainDate(start) ?? today()
        const due =
          task.due && Temporal.PlainDate.compare(parsePlainDate(task.due) ?? base, base) >= 0
            ? task.due
            : addDays(start, 2)
        const newSub = makeTask({
          title,
          type: 'subtask',
          status: defaultStatus,
          start,
          due
        })
        await this.plugin.store.insertTask(project, newSub, task.id)
        await this.callbacks.onRefresh()
      })
    )
  }

  private paintDependenciesSection(
    body: HTMLElement,
    project: Project,
    task: Task,
    config: ResolvedProjectConfig
  ): void {
    const depSec = body.createDiv('pm-inspector-sec')
    depSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorDependencies') })
    if (task.dependencies.length) {
      const depList = depSec.createDiv('pm-inspector-pills')
      for (const depId of task.dependencies) {
        const depTask = findTaskById(project, depId)
        const pill = depList.createDiv('pm-inspector-tag')
        pill.createSpan({ text: depTask?.title ?? depId })
        const rm = pill.createEl('button', {
          cls: 'pm-inspector-tag-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': t('common.remove') }
        })
        rm.addEventListener(
          'click',
          safeAsync(async () => {
            await this.plugin.store.updateTask(project, task.id, {
              dependencies: task.dependencies.filter((id) => id !== depId)
            })
            await this.callbacks.onRefresh()
          })
        )
      }
    }

    const candidates = flattenTasks(project.tasks)
      .map((f) => f.task)
      .filter((tItem) => tItem.id !== task.id && !task.dependencies.includes(tItem.id))
    if (candidates.length) {
      const dropdown = depSec.createDiv('pm-inspector-dropdown')
      const trigger = dropdown.createEl('button', {
        cls: 'pm-inspector-dropdown-trigger',
        attr: { type: 'button', 'aria-expanded': 'false' }
      })
      trigger.createSpan({
        cls: 'pm-inspector-dropdown-placeholder',
        text: t('studio.inspectorAddDependency')
      })
      const chevron = trigger.createSpan('pm-inspector-dropdown-chevron')
      setIcon(chevron, 'chevron-down')

      const menu = dropdown.createDiv('pm-inspector-dropdown-menu pm-hidden')
      const closeMenu = () => {
        menu.addClass('pm-hidden')
        dropdown.removeClass('is-open')
        trigger.setAttribute('aria-expanded', 'false')
      }

      for (const cand of candidates) {
        const item = menu.createEl('button', {
          cls: 'pm-inspector-dropdown-item',
          attr: { type: 'button' }
        })
        const stColor = config.statuses.find((s) => s.id === cand.status)?.color ?? 'var(--text-muted)'
        item.createSpan('pm-inspector-dropdown-dot').style.setProperty('--pm-pill-color', stColor)
        item.createSpan({ cls: 'pm-inspector-dropdown-title', text: cand.title })
        const dateStr = cand.due || cand.start
        if (dateStr) {
          item.createSpan({ cls: 'pm-inspector-dropdown-meta', text: dateStr.slice(5) })
        }
        item.addEventListener(
          'click',
          safeAsync(async () => {
            closeMenu()
            await this.plugin.store.updateTask(project, task.id, {
              dependencies: [...task.dependencies, cand.id]
            })
            await this.plugin.store.scheduleAfterChange(project, task.id)
            await this.callbacks.onRefresh()
          })
        )
      }

      trigger.addEventListener('click', (e: MouseEvent) => {
        e.stopPropagation()
        const opening = menu.hasClass('pm-hidden')
        menu.toggleClass('pm-hidden', !opening)
        dropdown.toggleClass('is-open', opening)
        trigger.setAttribute('aria-expanded', String(opening))
      })

      const onDocDown = (e: MouseEvent) => {
        if (e.target instanceof Node && !dropdown.contains(e.target)) closeMenu()
      }
      const onDocKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !menu.hasClass('pm-hidden')) {
          e.stopPropagation()
          closeMenu()
        }
      }
      activeDocument.addEventListener('mousedown', onDocDown)
      activeDocument.addEventListener('keydown', onDocKey)
      this.drawerCleanupFns.push(() => {
        activeDocument.removeEventListener('mousedown', onDocDown)
        activeDocument.removeEventListener('keydown', onDocKey)
      })
    }
  }

  private paintRecurrenceSection(body: HTMLElement, project: Project, task: Task): void {
    const sec = body.createDiv('pm-inspector-sec')
    sec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorRecurrence') })
    const row = sec.createDiv('pm-inspector-pills')
    const currentFreq = task.recurrence?.interval ?? 'none'
    for (const opt of RECURRENCE_OPTIONS) {
      const btn = row.createEl('button', {
        cls: `pm-inspector-preset-btn ${currentFreq === opt.id ? 'is-active' : ''}`,
        text: t(opt.labelKey),
        attr: { type: 'button' }
      })
      btn.addEventListener(
        'click',
        safeAsync(async () => {
          const next = opt.id === 'none' ? undefined : { interval: opt.id, every: 1 }
          await this.plugin.store.updateTask(project, task.id, { recurrence: next })
          await this.callbacks.onRefresh()
        })
      )
    }
  }

  private paintDocsSection(body: HTMLElement, project: Project, task: Task): void {
    const sourcePath = task.filePath ?? project.filePath
    const rawDocs = task.docs ?? []

    const sec = body.createDiv('pm-inspector-sec')
    const head = sec.createDiv('pm-inspector-sec-head')
    const labelWrap = head.createDiv('pm-inspector-label-group')
    labelWrap.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorDocs') })
    if (rawDocs.length) {
      labelWrap.createSpan({ cls: 'pm-inspector-count', text: String(rawDocs.length) })
    }

    const linkBtn = head.createEl('button', {
      cls: 'pm-inspector-mini-toggle',
      text: `+ ${t('studio.inspectorLinkExistingDoc')}`,
      attr: { type: 'button' }
    })
    linkBtn.addEventListener('click', () => {
      const currentRaw = findTaskById(project, task.id)?.docs ?? rawDocs
      const excludePaths = new Set<string>()
      excludePaths.add(project.filePath)
      if (task.filePath) excludePaths.add(task.filePath)
      for (const raw of currentRaw) {
        const resolved = resolveVaultLinkFile(this.plugin.app, raw, sourcePath)
        if (resolved) excludePaths.add(resolved.path)
      }
      openNotePicker(
        this.plugin,
        excludePaths,
        safeAsync(async (picked) => {
          const freshRaw = findTaskById(project, task.id)?.docs ?? currentRaw
          const link = fileToWikilink(this.plugin.app, picked, sourcePath)
          const alreadyLinked = freshRaw.some(
            (r) => r === link || resolveVaultLinkFile(this.plugin.app, r, sourcePath)?.path === picked.path
          )
          if (alreadyLinked) return
          await this.plugin.store.updateTask(project, task.id, { docs: [...freshRaw, link] })
          await this.callbacks.onRefresh()
        })
      )
    })

    const resolvedItems = rawDocs
      .map((raw, idx) => ({
        raw,
        idx,
        file: resolveVaultLinkFile(this.plugin.app, raw, sourcePath)
      }))
      .sort((a, b) => {
        if (a.file && !b.file) return -1
        if (!a.file && b.file) return 1
        if (a.file && b.file) {
          const timeA = a.file.stat.mtime || a.file.stat.ctime
          const timeB = b.file.stat.mtime || b.file.stat.ctime
          if (timeB !== timeA) return timeB - timeA
        }
        return a.idx - b.idx
      })

    if (!resolvedItems.length) {
      sec.createDiv({ cls: 'pm-inspector-docs-empty', text: t('studio.inspectorDocsEmpty') })
    } else {
      const list = sec.createDiv('pm-inspector-docs')
      for (const item of resolvedItems) {
        const row = list.createDiv({
          cls: `pm-inspector-doc-row ${item.file ? '' : 'is-missing'}`,
          attr: { title: item.file?.path ?? item.raw }
        })
        const iconEl = row.createSpan('pm-inspector-doc-icon')
        setIcon(iconEl, 'file-text')
        row.createSpan({
          cls: 'pm-inspector-doc-title',
          text: item.file?.basename ?? displayName(item.raw)
        })
        row.createSpan({
          cls: 'pm-inspector-doc-time',
          text: item.file
            ? formatDocTimestamp(item.file.stat.mtime || item.file.stat.ctime)
            : t('studio.inspectorDocMissing')
        })
        const rm = row.createEl('button', {
          cls: 'pm-inspector-tag-rm pm-inspector-doc-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': t('common.remove') }
        })
        rm.addEventListener(
          'click',
          safeAsync(async (e: MouseEvent) => {
            e.stopPropagation()
            const nextDocs = rawDocs.filter((_, i) => i !== item.idx)
            await this.plugin.store.updateTask(project, task.id, {
              docs: nextDocs.length ? nextDocs : undefined
            })
            await this.callbacks.onRefresh()
          })
        )
        if (item.file) {
          const filePath = item.file.path
          row.addEventListener(
            'click',
            safeAsync(async () => {
              await this.plugin.openAsMarkdown(filePath)
            })
          )
          row.addEventListener('mouseenter', (e: MouseEvent) => {
            this.plugin.app.workspace.trigger('hover-link', {
              event: e,
              source: 'ganttra',
              hoverParent: this.el,
              targetEl: row,
              linktext: filePath,
              sourcePath
            })
          })
        }
      }
    }

    const createInput = sec.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('studio.inspectorCreateDocPlaceholder')
    })
    createInput.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const title = createInput.value.trim()
        if (!title) return
        createInput.value = ''
        const created = await createTaskDocNote(this.plugin.app, project, task, title, today().toString())
        const link = fileToWikilink(this.plugin.app, created, sourcePath)
        const currentRaw = findTaskById(project, task.id)?.docs ?? rawDocs
        await this.plugin.store.updateTask(project, task.id, { docs: [...currentRaw, link] })
        await this.callbacks.onRefresh()
        await this.plugin.openAsMarkdown(created.path)
      })
    )
  }

  private paintTagsSection(body: HTMLElement, project: Project, task: Task): void {
    const tagSec = body.createDiv('pm-inspector-sec')
    tagSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorTags') })
    const tagRow = tagSec.createDiv('pm-inspector-pills')
    for (const tag of task.tags) {
      const chip = tagRow.createDiv('pm-inspector-tag')
      chip.createSpan({ text: `#${tag}` })
      const rm = chip.createEl('button', {
        cls: 'pm-inspector-tag-rm',
        text: '×',
        attr: { type: 'button', 'aria-label': t('common.remove') }
      })
      rm.addEventListener(
        'click',
        safeAsync(async () => {
          await this.plugin.store.updateTask(project, task.id, {
            tags: task.tags.filter((x) => x !== tag)
          })
          await this.callbacks.onRefresh()
        })
      )
    }
    const tagInput = tagSec.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('studio.inspectorTagsPlaceholder')
    })
    tagInput.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const nextTag = tagInput.value.trim().replace(/^#/, '')
        if (!nextTag || task.tags.includes(nextTag)) {
          tagInput.value = ''
          return
        }
        tagInput.value = ''
        await this.plugin.store.updateTask(project, task.id, { tags: [...task.tags, nextTag] })
        await this.callbacks.onRefresh()
      })
    )
  }

  private paintCustomFieldsSection(
    body: HTMLElement,
    project: Project,
    task: Task,
    config: ResolvedProjectConfig
  ): void {
    const sec = body.createDiv('pm-inspector-sec')
    sec.createDiv({ cls: 'pm-inspector-label', text: t('studio.inspectorCustomFields') })
    for (const field of config.customFields) {
      const row = sec.createDiv('pm-inspector-cf-row')
      row.createSpan({ cls: 'pm-inspector-cf-name', text: field.name })
      const val = task.customFields[field.id]
      if (field.type === 'checkbox') {
        const cb = row.createEl('input', { type: 'checkbox', cls: 'pm-checkbox' })
        cb.checked = Boolean(val)
        cb.addEventListener(
          'change',
          safeAsync(async () => {
            await this.plugin.store.updateTask(project, task.id, {
              customFields: { ...task.customFields, [field.id]: cb.checked }
            })
            await this.callbacks.onRefresh()
          })
        )
      } else if (field.type === 'select') {
        const sel = row.createEl('select', { cls: 'pm-inspector-select' })
        sel.createEl('option', { value: '', text: '—' })
        for (const opt of field.options ?? []) {
          sel.createEl('option', { value: opt, text: opt })
        }
        sel.value = typeof val === 'string' ? val : ''
        sel.addEventListener(
          'change',
          safeAsync(async () => {
            await this.plugin.store.updateTask(project, task.id, {
              customFields: { ...task.customFields, [field.id]: sel.value || undefined }
            })
            await this.callbacks.onRefresh()
          })
        )
      } else {
        const type = field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'
        const strVal =
          typeof val === 'string' || typeof val === 'number' ? String(val) : Array.isArray(val) ? val.join(', ') : ''
        const input = row.createEl('input', {
          type,
          cls: 'pm-inspector-inline-input',
          value: strVal
        })
        input.addEventListener(
          'change',
          safeAsync(async () => {
            const raw = input.value.trim()
            const parsed = raw === '' ? undefined : field.type === 'number' ? Number(raw) : raw
            await this.plugin.store.updateTask(project, task.id, {
              customFields: { ...task.customFields, [field.id]: parsed }
            })
            await this.callbacks.onRefresh()
          })
        )
      }
    }
  }
}
