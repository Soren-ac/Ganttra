import { Notice, normalizePath } from 'obsidian'
import type PMPlugin from '#main'
import { type Task, addDays, flattenTasks, sanitizeFileName, t } from '@ganttra/core'
import { type ProjectScope, folderOf } from '#store'

export interface IcsTaskEntry {
  projectTitle: string
  task: Task
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\n|\r/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function compactIsoDate(iso: string): string {
  return iso.replace(/-/g, '')
}

/** Builds an RFC 5545 iCalendar payload for all tasks carrying at least one date. */
export function buildProjectIcs(scopeTitle: string, entries: IcsTaskEntry[]): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ganttra//Obsidian//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${escapeIcsText(scopeTitle)}`
  ]

  let eventCount = 0
  for (const { projectTitle, task } of entries) {
    const effStart = task.start || task.due
    const effDue = task.due || task.start
    if (!effStart || !effDue) continue

    const dtStart = compactIsoDate(effStart)
    const dtEnd = compactIsoDate(addDays(effDue, 1))
    const status = task.progress >= 100 || task.completed ? 'COMPLETED' : 'CONFIRMED'

    lines.push('BEGIN:VEVENT')
    lines.push(`UID:${escapeIcsText(task.id)}@ganttra`)
    lines.push(`SUMMARY:${escapeIcsText(task.title)}`)
    lines.push(`DTSTART;VALUE=DATE:${dtStart}`)
    lines.push(`DTEND;VALUE=DATE:${dtEnd}`)
    lines.push(`CATEGORIES:${escapeIcsText(projectTitle)}`)
    lines.push(`STATUS:${status}`)
    if (task.description?.trim()) {
      lines.push(`DESCRIPTION:${escapeIcsText(task.description.trim())}`)
    }
    lines.push('END:VEVENT')
    eventCount += 1
  }

  if (eventCount === 0) return ''
  lines.push('END:VCALENDAR', '')
  return lines.join('\r\n')
}

/** Exports scheduled tasks in the active scope to `<folder>/<slug>-schedule.ics`. */
export async function exportScopeAsIcs(plugin: PMPlugin, scope: ProjectScope): Promise<string | null> {
  const entries: IcsTaskEntry[] = []
  for (const project of scope.projects) {
    for (const { task } of flattenTasks(project.tasks)) {
      entries.push({ projectTitle: project.title, task })
    }
  }

  const payload = buildProjectIcs(scope.label(), entries)
  if (!payload) {
    new Notice(t('export.icsEmpty'))
    return null
  }

  const baseFolder = scope.primary ? folderOf(scope.primary.filePath) : plugin.settings.projectsFolder.trim()
  const fileName = `${sanitizeFileName(scope.label())}-schedule.ics`
  const outPath = normalizePath(`${baseFolder ? `${baseFolder}/` : ''}${fileName}`)
  await plugin.app.vault.adapter.write(outPath, payload)
  new Notice(t('export.icsSaved', { path: outPath }))
  return outPath
}
