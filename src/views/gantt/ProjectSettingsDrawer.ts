import { setIcon } from 'obsidian'
import type PMPlugin from '#main'
import { type Project, type ProjectPhase, addDays, displayName, makeId, t, today } from '@ganttra/core'
import { Avatar, renderIconControl, safeAsync } from '@ganttra/ui'
import { matchPersonNotes, personColor } from '#store'
import { confirmDialog } from '#ui/ModalFactory'

export interface ProjectSettingsCallbacks {
  onClose: () => void
  onRefresh: () => Promise<void>
  onDeleted: () => Promise<void>
}

const JEWEL_SWATCHES = [
  '#6366f1',
  '#8b5cf6',
  '#3b82f6',
  '#06b6d4',
  '#10b981',
  '#f59e0b',
  '#f97316',
  '#f43f5e',
  '#ec4899',
  '#64748b'
]

/**
 * Glassmorphic slide-over project settings drawer replacing the legacy ProjectEditView page.
 */
export class ProjectSettingsDrawer {
  readonly el: HTMLElement
  private project: Project | null = null

  constructor(
    parentEl: HTMLElement,
    private plugin: PMPlugin,
    private callbacks: ProjectSettingsCallbacks
  ) {
    this.el = parentEl.createDiv({
      cls: 'pm-inspector pm-proj-drawer',
      attr: { role: 'complementary', 'aria-label': t('studio.projectSettings') }
    })
  }

  get isOpen(): boolean {
    return this.el.hasClass('is-open')
  }

  open(project: Project): void {
    this.project = project
    this.el.addClass('is-open')
    this.paint(project)
  }

  sync(project: Project | null): void {
    if (!this.isOpen || !project) return
    this.project = project
    this.paint(project)
  }

  close(silent = false): void {
    this.project = null
    this.el.removeClass('is-open')
    if (!silent) this.callbacks.onClose()
  }

  private paint(project: Project): void {
    this.el.style.setProperty('--pm-inspector-accent', project.color)
    this.el.empty()

    // Header
    const head = this.el.createDiv('pm-inspector-head')
    const crumb = head.createDiv('pm-inspector-crumb')
    crumb.createSpan({ cls: 'pm-inspector-proj-dot' }).style.setProperty('--pm-chip-color', project.color)
    crumb.createSpan({ cls: 'pm-inspector-proj-name', text: t('studio.projectSettings') })

    const closeBtn = head.createEl('button', {
      cls: 'clickable-icon pm-inspector-close',
      attr: { type: 'button', 'aria-label': t('common.close') }
    })
    setIcon(closeBtn, 'x')
    closeBtn.addEventListener('click', () => this.close())

    // Body
    const body = this.el.createDiv('pm-inspector-body')

    // Title
    const titleInput = body.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-title-input',
      value: project.title
    })
    const commitTitle = safeAsync(async () => {
      const next = titleInput.value.trim()
      if (!next || next === project.title) {
        titleInput.value = project.title
        return
      }
      await this.plugin.store.updateProject(project, { title: next })
      await this.callbacks.onRefresh()
    })
    titleInput.addEventListener('blur', commitTitle)
    titleInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') titleInput.blur()
      if (e.key === 'Escape') {
        titleInput.value = project.title
        titleInput.blur()
      }
    })

    // Icon
    const iconSec = body.createDiv('pm-inspector-sec')
    const iconHead = iconSec.createDiv('pm-inspector-sec-head')
    iconHead.createDiv({ cls: 'pm-inspector-label', text: t('studio.projectIcon') })
    const iconHost = iconSec.createDiv()
    renderIconControl({
      container: iconHost,
      value: project.icon,
      color: project.color,
      onChange: safeAsync(async (icon: string) => {
        await this.plugin.store.updateProject(project, { icon })
        await this.callbacks.onRefresh()
      })
    })

    // Color swatches + native color input
    const colorSec = body.createDiv('pm-inspector-sec')
    colorSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.projectColor') })
    const swatchRow = colorSec.createDiv('pm-proj-swatches')
    for (const hex of JEWEL_SWATCHES) {
      const swatch = swatchRow.createEl('button', {
        cls: `pm-proj-swatch ${project.color.toLowerCase() === hex.toLowerCase() ? 'is-active' : ''}`,
        attr: { type: 'button', title: hex }
      })
      swatch.style.setProperty('--pm-swatch-color', hex)
      swatch.addEventListener(
        'click',
        safeAsync(async () => {
          await this.plugin.store.updateProject(project, { color: hex })
          await this.callbacks.onRefresh()
        })
      )
    }
    const customColor = swatchRow.createEl('input', {
      type: 'color',
      cls: 'pm-color-custom',
      value: project.color
    })
    customColor.addEventListener(
      'change',
      safeAsync(async () => {
        await this.plugin.store.updateProject(project, { color: customColor.value })
        await this.callbacks.onRefresh()
      })
    )

    // Description
    const descSec = body.createDiv('pm-inspector-sec')
    descSec.createDiv({ cls: 'pm-inspector-label', text: t('common.description') })
    const descArea = descSec.createEl('textarea', {
      cls: 'pm-inspector-notes',
      placeholder: t('projectEdit.descriptionPlaceholder')
    })
    descArea.value = project.description
    descArea.addEventListener(
      'blur',
      safeAsync(async () => {
        if (descArea.value === project.description) return
        await this.plugin.store.updateProject(project, { description: descArea.value })
      })
    )

    // Team members
    const teamSec = body.createDiv('pm-inspector-sec')
    teamSec.createDiv({ cls: 'pm-inspector-label', text: t('studio.projectTeam') })
    if (project.teamMembers.length) {
      const pills = teamSec.createDiv('pm-inspector-pills')
      for (const member of project.teamMembers) {
        const name = displayName(member)
        const chip = pills.createDiv('pm-inspector-tag pm-inspector-assignee-chip')
        new Avatar(chip)
          .setName(name)
          .setSize('sm')
          .setColor(personColor(this.plugin.app, member, project.filePath))
        chip.createSpan({ text: name })
        const rm = chip.createEl('button', {
          cls: 'pm-inspector-tag-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': t('common.remove') }
        })
        rm.addEventListener(
          'click',
          safeAsync(async () => {
            await this.plugin.store.updateProject(project, {
              teamMembers: project.teamMembers.filter((m) => m !== member)
            })
            await this.callbacks.onRefresh()
          })
        )
      }
    }
    const teamInput = teamSec.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('studio.projectTeamPlaceholder')
    })
    teamInput.addEventListener(
      'keydown',
      safeAsync(async (e: KeyboardEvent) => {
        if (e.key !== 'Enter') return
        const name = teamInput.value.trim()
        if (!name) return
        teamInput.value = ''
        const matched = matchPersonNotes(this.plugin.app, this.plugin.settings.peopleFolder, [name], project.filePath)
        const stored = matched[0]?.link ?? name
        if (project.teamMembers.includes(stored)) return
        await this.plugin.store.updateProject(project, {
          teamMembers: [...project.teamMembers, stored]
        })
        await this.callbacks.onRefresh()
      })
    )

    // Phases & Sprints
    const phasesSec = body.createDiv('pm-inspector-sec')
    phasesSec.createDiv({ cls: 'pm-inspector-label', text: t('gantt.phasesHeading') })
    const curPhases: ProjectPhase[] = project.phases ?? []
    if (curPhases.length) {
      const pList = phasesSec.createDiv('pm-phase-list')
      for (const ph of curPhases) {
        const row = pList.createDiv('pm-phase-row')
        row.createSpan('pm-inspector-pill-dot').style.setProperty('--pm-pill-color', ph.color)
        row.createSpan({ cls: 'pm-phase-title', text: ph.title })
        row.createSpan({ cls: 'pm-phase-dates', text: `${ph.start} → ${ph.end}` })
        const rm = row.createEl('button', {
          cls: 'pm-inspector-tag-rm',
          text: '×',
          attr: { type: 'button', 'aria-label': t('common.remove') }
        })
        rm.addEventListener(
          'click',
          safeAsync(async () => {
            const next = curPhases.filter((x) => x.id !== ph.id)
            await this.plugin.store.updateProject(project, { phases: next })
            await this.callbacks.onRefresh()
          })
        )
      }
    }
    const phaseForm = phasesSec.createDiv('pm-phase-add')
    const pTitle = phaseForm.createEl('input', {
      type: 'text',
      cls: 'pm-inspector-inline-input',
      placeholder: t('gantt.phaseTitlePlaceholder')
    })
    const pDates = phaseForm.createDiv('pm-inspector-dates')
    const defStart = today().toString()
    const pStart = pDates.createEl('input', { type: 'date', cls: 'pm-inspector-date', value: defStart })
    pDates.createSpan({ cls: 'pm-inspector-date-arrow', text: '→' })
    const pEnd = pDates.createEl('input', { type: 'date', cls: 'pm-inspector-date', value: addDays(defStart, 13) })
    const pActions = phaseForm.createDiv('pm-phase-add-actions')
    const pBtn = pActions.createEl('button', {
      cls: 'pm-inspector-mini-toggle pm-phase-add-btn',
      text: `+ ${t('gantt.phaseAdd')}`,
      attr: { type: 'button' }
    })
    pBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const title = pTitle.value.trim()
        if (!title || !pStart.value || !pEnd.value) return
        const color = JEWEL_SWATCHES[curPhases.length % JEWEL_SWATCHES.length]
        const next: ProjectPhase[] = [
          ...curPhases,
          { id: makeId(), title, start: pStart.value, end: pEnd.value, color }
        ]
        await this.plugin.store.updateProject(project, { phases: next })
        await this.callbacks.onRefresh()
      })
    )

    // Footer
    const foot = this.el.createDiv('pm-inspector-foot')
    const openBtn = foot.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--outline',
      text: t('studio.inspectorOpenNote'),
      attr: { type: 'button' }
    })
    openBtn.addEventListener(
      'click',
      safeAsync(async () => {
        await this.plugin.openAsMarkdown(project.filePath)
      })
    )
    const archBtn = foot.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--outline',
      text: project.archived ? t('studio.projectUnarchive') : t('studio.projectArchive'),
      attr: { type: 'button' }
    })
    archBtn.addEventListener(
      'click',
      safeAsync(async () => {
        await this.plugin.store.updateProject(project, { archived: !project.archived })
        await this.callbacks.onRefresh()
      })
    )
    foot.createDiv('pm-footer-spacer')
    const delBtn = foot.createEl('button', {
      cls: 'pm-chip-btn pm-chip-btn--danger',
      text: t('studio.projectDelete'),
      attr: { type: 'button' }
    })
    delBtn.addEventListener(
      'click',
      safeAsync(async () => {
        const confirmed = await confirmDialog(this.plugin.app, t('project.deleteConfirm', { title: project.title }))
        if (!confirmed) return
        await this.plugin.store.deleteProject(project)
        this.close()
        await this.callbacks.onDeleted()
      })
    )
  }
}
