import { SuggestModal, TFile, type App } from 'obsidian'
import { type Task, displayName, t } from '@ganttra/core'
import type { ProjectRef } from '#store'
import { renderGlyph } from '@ganttra/ui'

/** Lists projects from the index, so picking one doesn't load every project in the vault. */
export class ProjectPickerModal extends SuggestModal<ProjectRef> {
  constructor(
    app: App,
    private projects: ProjectRef[],
    private onChoose: (project: ProjectRef) => void
  ) {
    super(app)
    this.setPlaceholder(t('picker.pickProject'))
  }

  getSuggestions(query: string): ProjectRef[] {
    const q = query.toLowerCase()
    return this.projects.filter((p) => p.title.toLowerCase().includes(q))
  }

  renderSuggestion(project: ProjectRef, el: HTMLElement): void {
    const row = el.createSpan({ cls: 'pm-picker-suggestion' })
    renderGlyph(row, { icon: project.icon, color: project.color })
    row.createSpan({ text: project.title })
  }

  onChooseSuggestion(project: ProjectRef): void {
    this.onChoose(project)
  }
}

export class TaskPickerModal extends SuggestModal<Task> {
  constructor(
    app: App,
    private tasks: Task[],
    private onChoose: (task: Task) => void,
    placeholder = t('picker.pickParentTask')
  ) {
    super(app)
    this.setPlaceholder(placeholder)
  }

  getSuggestions(query: string): Task[] {
    const q = query.toLowerCase()
    return this.tasks.filter((task) => task.title.toLowerCase().includes(q))
  }

  renderSuggestion(task: Task, el: HTMLElement): void {
    el.createSpan({ text: task.title })
  }

  onChooseSuggestion(task: Task): void {
    this.onChoose(task)
  }
}

/** Lists the people already assigned somewhere, for the command that shows their tasks. */
export class PersonLookupModal extends SuggestModal<string> {
  constructor(
    app: App,
    private people: string[],
    private onChoose: (person: string) => void
  ) {
    super(app)
    this.setPlaceholder(t('picker.pickPerson'))
  }

  getSuggestions(query: string): string[] {
    const q = query.toLowerCase()
    return this.people.filter((person) => displayName(person).toLowerCase().includes(q))
  }

  renderSuggestion(person: string, el: HTMLElement): void {
    el.createSpan({ text: displayName(person) })
  }

  onChooseSuggestion(person: string): void {
    this.onChoose(person)
  }
}

/** Fuzzy note picker ordered by modification time for attaching existing docs to a task. */
export class NotePickerModal extends SuggestModal<TFile> {
  constructor(
    app: App,
    private files: TFile[],
    private onChoose: (file: TFile) => void
  ) {
    super(app)
    this.setPlaceholder(t('studio.pickDocPlaceholder'))
  }

  getSuggestions(query: string): TFile[] {
    const q = query.trim().toLowerCase()
    if (!q) return this.files
    return this.files.filter((file) => file.basename.toLowerCase().includes(q) || file.path.toLowerCase().includes(q))
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    const row = el.createDiv({ cls: 'pm-picker-suggestion pm-note-picker-row' })
    row.createSpan({ cls: 'pm-note-picker-name', text: file.basename })
    const dir = file.parent?.path
    if (dir && dir !== '/') {
      row.createSpan({ cls: 'pm-picker-sub', text: dir })
    }
  }

  onChooseSuggestion(file: TFile): void {
    this.onChoose(file)
  }
}
