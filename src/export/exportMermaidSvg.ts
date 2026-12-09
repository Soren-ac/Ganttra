import { Notice, normalizePath } from 'obsidian'
import type PMPlugin from '#main'
import {
  type Project,
  type StatusConfig,
  daysBetween,
  flattenTasks,
  isTerminalStatus,
  sanitizeFileName,
  t,
  today
} from '@ganttra/core'
import { type ProjectScope, folderOf } from '#store'
import type { ProjectView } from '../views/ProjectView'
import { composeGanttSvg } from './exportPng'

function sanitizeMermaidText(text: string): string {
  return text.replace(/[:#\r\n]/g, ' ').trim()
}

function safeMermaidId(id: string): string {
  return `t_${id.replace(/[^a-zA-Z0-9_]/g, '_')}`
}

/** Generates valid Mermaid `gantt` diagram markup across all scheduled tasks in scope. */
export function buildMermaidGantt(
  scopeTitle: string,
  projects: Project[],
  statusesOf: (project: Project) => StatusConfig[]
): string {
  const lines: string[] = [
    '```mermaid',
    'gantt',
    `    title ${sanitizeMermaidText(scopeTitle)}`,
    '    dateFormat YYYY-MM-DD'
  ]

  for (const project of projects) {
    const statuses = statusesOf(project)
    const flat = flattenTasks(project.tasks)
      .map((f) => f.task)
      .filter((task) => !task.archived && (task.start || task.due))
    if (!flat.length) continue

    const visibleIds = new Set(flat.map((t0) => t0.id))
    lines.push(`    section ${sanitizeMermaidText(project.title)}`)

    for (const task of flat) {
      const mId = safeMermaidId(task.id)
      const tags: string[] = []
      if (isTerminalStatus(task.status, statuses)) tags.push('done')
      else if (task.status === 'in-progress') tags.push('active')
      if (task.priority === 'critical') tags.push('crit')
      if (task.type === 'milestone') tags.push('milestone')

      const effStart = task.start || task.due
      const effDue = task.due || task.start
      const depsInView = (task.dependencies ?? []).filter((d) => visibleIds.has(d))
      const dateSpec =
        task.type === 'milestone'
          ? `${effDue}, 0d`
          : depsInView.length && !task.start
            ? `after ${depsInView.map(safeMermaidId).join(' ')}, ${Math.max(1, daysBetween(effStart, effDue) + 1)}d`
            : `${effStart}, ${Math.max(1, daysBetween(effStart, effDue) + 1)}d`

      const tagStr = tags.length ? `${tags.join(', ')}, ` : ''
      lines.push(`    ${sanitizeMermaidText(task.title)} :${tagStr}${mId}, ${dateSpec}`)
    }
  }

  lines.push('```', '')
  return lines.join('\n')
}

export async function copyMermaidGantt(scope: ProjectScope): Promise<void> {
  const code = buildMermaidGantt(scope.label(), scope.projects, (p) =>
    p.tasks[0] ? scope.configOf(p.tasks[0].id).statuses : scope.config.statuses
  )
  await navigator.clipboard.writeText(code)
  new Notice(t('export.mermaidCopied'))
}

/** Saves the rendered Gantt studio view as a lossless standalone `.svg` file beside the project note. */
export async function exportGanttAsSvg(plugin: PMPlugin, view: ProjectView): Promise<string> {
  let composed
  try {
    composed = composeGanttSvg(view)
  } catch (err) {
    new Notice(t('export.svgFailed'))
    throw err
  }
  const { root, scope, primary } = composed
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}`
  const folder = folderOf(primary.filePath)
  const fileName = `${sanitizeFileName(scope.label())}-gantt-${today().toString()}.svg`
  const outPath = normalizePath(`${folder ? `${folder}/` : ''}${fileName}`)
  await plugin.app.vault.adapter.write(outPath, xml)
  new Notice(t('export.svgSaved', { path: outPath }))
  return outPath
}
