import { Notice, type TFile } from 'obsidian'
import type PMPlugin from '#main'
import {
  type Project,
  addDays,
  getCompleteStatusId,
  getDefaultStatusId,
  makeTask,
  parsePlainDate,
  t,
  today,
  tn
} from '@ganttra/core'
import { fileToWikilink } from '#store'

export interface ParsedChecklistItem {
  title: string
  completed: boolean
  due: string
  children: ParsedChecklistItem[]
}

const CHECKBOX_RE = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.+)$/
const DATE_MARKER_RE = /(?:📅\s*|@|\b)(\d{4}-\d{2}-\d{2})\b/

/** Parses nested Markdown checklist items (`- [ ]` / `- [x]`) preserving indent hierarchy and inline dates. */
export function parseMarkdownChecklist(markdown: string): ParsedChecklistItem[] {
  const roots: ParsedChecklistItem[] = []
  const stack: Array<{ indent: number; item: ParsedChecklistItem }> = []

  for (const line of markdown.split(/\r?\n/)) {
    const match = CHECKBOX_RE.exec(line)
    if (!match) continue
    const indent = match[1].replace(/\t/g, '  ').length
    const completed = match[2].toLowerCase() === 'x'
    let rawTitle = match[3].trim()
    let due = ''
    const dateMatch = DATE_MARKER_RE.exec(rawTitle)
    if (dateMatch && parsePlainDate(dateMatch[1])) {
      due = dateMatch[1]
      rawTitle = rawTitle
        .replace(dateMatch[0], '')
        .replace(/\s{2,}/g, ' ')
        .trim()
    }
    if (!rawTitle) continue

    const item: ParsedChecklistItem = { title: rawTitle, completed, due, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop()
    }
    if (stack.length > 0) {
      stack[stack.length - 1].item.children.push(item)
    } else {
      roots.push(item)
    }
    stack.push({ indent, item })
  }

  return roots
}

/** Imports checklist items from `sourceFile` into `project`, linking `sourceFile` inside every created task's `docs`. */
export async function importChecklistFromActiveNote(
  plugin: PMPlugin,
  project: Project,
  sourceFile: TFile,
  content: string
): Promise<number> {
  const items = parseMarkdownChecklist(content)
  if (!items.length) {
    new Notice(t('checklist.noneFound'))
    return 0
  }

  const statuses = plugin.store.configFor(project).statuses
  const defaultStatus = getDefaultStatusId(statuses)
  const completeStatus = getCompleteStatusId(statuses)
  const fallbackStart = today().toString()
  let count = 0

  const insertRecursive = async (list: ParsedChecklistItem[], parentId: string | null) => {
    for (const entry of list) {
      const due = entry.due || addDays(fallbackStart, 2)
      const start = entry.due ? addDays(entry.due, -2) : fallbackStart
      const task = makeTask({
        title: entry.title,
        type: parentId ? 'subtask' : 'task',
        status: entry.completed ? completeStatus : defaultStatus,
        progress: entry.completed ? 100 : 0,
        start,
        due
      })
      await plugin.store.insertTask(project, task, parentId)
      const docLink = fileToWikilink(plugin.app, sourceFile, task.filePath ?? project.filePath)
      await plugin.store.updateTask(project, task.id, { docs: [docLink] })
      count += 1
      if (entry.children.length) await insertRecursive(entry.children, task.id)
    }
  }

  await insertRecursive(items, null)
  new Notice(tn('checklist.imported', count))
  return count
}
