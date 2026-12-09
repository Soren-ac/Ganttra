import { type App, FuzzySuggestModal, Notice, TFile, normalizePath } from 'obsidian'
import type PMPlugin from '#main'
import {
  type Project,
  type Task,
  addDays,
  flattenTasks,
  makeTask,
  parseFrontmatter,
  parsePlainDate,
  sanitizeFileName,
  stringifyYaml,
  t,
  Temporal,
  today
} from '@ganttra/core'
import { findIgnoringCase } from '#store'
import { promptText } from '#ui/ModalFactory'

const TEMPLATE_KEY = 'ganttra-template'

interface TemplateTaskNode {
  key: string
  title: string
  type: Task['type']
  priority: Task['priority']
  startOffset?: number
  dueOffset?: number
  dependencies?: string[]
  subtasks?: TemplateTaskNode[]
}

function earliestProjectDate(project: Project): Temporal.PlainDate {
  let min: Temporal.PlainDate | null = null
  for (const { task } of flattenTasks(project.tasks)) {
    for (const raw of [task.start, task.due]) {
      const d = parsePlainDate(raw)
      if (d && (!min || Temporal.PlainDate.compare(d, min) < 0)) min = d
    }
  }
  return min ?? today()
}

function serializeTaskNodes(
  tasks: Task[],
  anchor: Temporal.PlainDate,
  keyById: ReadonlyMap<string, string>
): TemplateTaskNode[] {
  return tasks.map((task) => {
    const key = keyById.get(task.id) ?? task.id
    const start = parsePlainDate(task.start)
    const due = parsePlainDate(task.due)
    const node: TemplateTaskNode = {
      key,
      title: task.title,
      type: task.type,
      priority: task.priority
    }
    if (start) node.startOffset = anchor.until(start, { largestUnit: 'days' }).days
    if (due) node.dueOffset = anchor.until(due, { largestUnit: 'days' }).days
    const deps = task.dependencies.map((id) => keyById.get(id)).filter((k): k is string => Boolean(k))
    if (deps.length) node.dependencies = deps
    if (task.subtasks.length) node.subtasks = serializeTaskNodes(task.subtasks, anchor, keyById)
    return node
  })
}

function templatesFolder(plugin: PMPlugin): string {
  const root = plugin.settings.projectsFolder.trim()
  return normalizePath(root ? `${root}/_templates` : '_templates')
}

async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
  if (!folderPath || app.vault.getAbstractFileByPath(folderPath)) return
  await app.vault.createFolder(folderPath)
}

/** Saves a project structure (relative day offsets & dependencies) into `_templates/<title>.md`. */
export async function saveProjectAsTemplate(plugin: PMPlugin, project: Project): Promise<string> {
  const folder = templatesFolder(plugin)
  await ensureVaultFolder(plugin.app, plugin.settings.projectsFolder.trim())
  await ensureVaultFolder(plugin.app, folder)

  const anchor = earliestProjectDate(project)
  const keyById = new Map<string, string>()
  flattenTasks(project.tasks).forEach(({ task }, idx) => {
    keyById.set(task.id, `t${idx + 1}`)
  })

  const fm: Record<string, unknown> = {
    [TEMPLATE_KEY]: true,
    title: project.title,
    color: project.color,
    icon: project.icon,
    teamMembers: project.teamMembers,
    tasks: serializeTaskNodes(project.tasks, anchor, keyById)
  }

  const content = `---\n${stringifyYaml(fm).trimEnd()}\n---\n`
  const outPath = normalizePath(`${folder}/${sanitizeFileName(project.title)}.md`)
  const existing = plugin.app.vault.getAbstractFileByPath(outPath)
  if (existing instanceof TFile) {
    await plugin.app.vault.modify(existing, content)
  } else {
    await plugin.app.vault.create(outPath, content)
  }
  new Notice(t('template.saved', { path: outPath }))
  return outPath
}

export function listTemplates(plugin: PMPlugin): TFile[] {
  const folder = templatesFolder(plugin)
  const prefix = folder ? `${folder}/` : ''
  return plugin.app.vault
    .getMarkdownFiles()
    .filter((f) => f.path.startsWith(prefix))
    .filter((f) => {
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter
      return fm?.[TEMPLATE_KEY] === true
    })
    .sort((a, b) => a.basename.localeCompare(b.basename))
}

function hydrateTemplateNodes(raw: unknown): TemplateTaskNode[] {
  if (!Array.isArray(raw)) return []
  const nodes: TemplateTaskNode[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim() : t('common.untitled')
    const key = typeof r.key === 'string' && r.key ? r.key : title
    const type: Task['type'] = r.type === 'milestone' ? 'milestone' : r.type === 'subtask' ? 'subtask' : 'task'
    const priority: Task['priority'] =
      r.priority === 'critical' || r.priority === 'high' || r.priority === 'low' ? r.priority : 'medium'
    nodes.push({
      key,
      title,
      type,
      priority,
      startOffset: typeof r.startOffset === 'number' ? r.startOffset : undefined,
      dueOffset: typeof r.dueOffset === 'number' ? r.dueOffset : undefined,
      dependencies: Array.isArray(r.dependencies)
        ? r.dependencies.filter((d): d is string => typeof d === 'string')
        : undefined,
      subtasks: hydrateTemplateNodes(r.subtasks)
    })
  }
  return nodes
}

/** Instantiates a saved project template starting at `startDateIso`. */
export async function createProjectFromTemplate(
  plugin: PMPlugin,
  templateFile: TFile,
  title: string,
  startDateIso: string
): Promise<Project> {
  const raw = await plugin.app.vault.read(templateFile)
  const parsed = parseFrontmatter(raw)
  const fm = parsed.kind === 'frontmatter' ? parsed.frontmatter : {}

  const rootFolder = plugin.settings.projectsFolder.trim() || ''
  let finalTitle = title.trim() || templateFile.basename
  let suffix = 2
  while (
    findIgnoringCase(
      plugin.app,
      normalizePath(
        `${rootFolder ? `${rootFolder}/` : ''}${sanitizeFileName(finalTitle)}/${sanitizeFileName(finalTitle)}.md`
      )
    )
  ) {
    finalTitle = `${title.trim() || templateFile.basename} ${suffix}`
    suffix += 1
  }

  const project = await plugin.store.createProject(finalTitle, rootFolder, {
    color: typeof fm.color === 'string' ? fm.color : undefined,
    icon: typeof fm.icon === 'string' ? fm.icon : undefined,
    teamMembers: Array.isArray(fm.teamMembers)
      ? fm.teamMembers.filter((m): m is string => typeof m === 'string')
      : undefined
  })

  const nodes = hydrateTemplateNodes(fm.tasks)
  const idByKey = new Map<string, string>()
  const plannedTasks = new Map<TemplateTaskNode, Task>()

  const buildTasks = (list: TemplateTaskNode[]) => {
    for (const node of list) {
      const start = node.startOffset !== undefined ? addDays(startDateIso, node.startOffset) : ''
      const due = node.dueOffset !== undefined ? addDays(startDateIso, node.dueOffset) : ''
      const task = makeTask({
        title: node.title,
        type: node.type,
        priority: node.priority,
        start,
        due
      })
      idByKey.set(node.key, task.id)
      plannedTasks.set(node, task)
      if (node.subtasks?.length) buildTasks(node.subtasks)
    }
  }
  buildTasks(nodes)

  const insertRecursive = async (list: TemplateTaskNode[], parentId: string | null) => {
    for (const node of list) {
      const task = plannedTasks.get(node)
      if (!task) continue
      task.dependencies = (node.dependencies ?? [])
        .map((key) => idByKey.get(key))
        .filter((id): id is string => Boolean(id))
      await plugin.store.insertTask(project, task, parentId)
      if (node.subtasks?.length) await insertRecursive(node.subtasks, task.id)
    }
  }
  await insertRecursive(nodes, null)
  return project
}

class TemplatePickerModal extends FuzzySuggestModal<TFile> {
  private picked = false

  constructor(
    app: App,
    private files: TFile[],
    private onResolve: (file: TFile | null) => void
  ) {
    super(app)
    this.setPlaceholder(t('template.pickTemplate'))
  }

  getItems(): TFile[] {
    return this.files
  }

  getItemText(item: TFile): string {
    return item.basename
  }

  onChooseItem(item: TFile): void {
    this.picked = true
    this.onResolve(item)
  }

  onClose(): void {
    window.setTimeout(() => {
      if (!this.picked) this.onResolve(null)
    }, 10)
  }
}

export async function promptCreateProjectFromTemplate(plugin: PMPlugin): Promise<Project | null> {
  const files = listTemplates(plugin)
  if (!files.length) {
    new Notice(t('template.empty'))
    return null
  }
  const chosen = await new Promise<TFile | null>((resolve) => {
    new TemplatePickerModal(plugin.app, files, resolve).open()
  })
  if (!chosen) return null

  const title = await promptText(plugin.app, t('template.promptName'), chosen.basename, `${chosen.basename}`)
  if (!title) return null

  const startRaw = await promptText(plugin.app, t('template.promptStart'), today().toString(), today().toString())
  if (!startRaw) return null
  const validStart = parsePlainDate(startRaw.trim()) ? startRaw.trim() : today().toString()

  const project = await createProjectFromTemplate(plugin, chosen, title, validStart)
  new Notice(t('template.createdProject', { title: project.title }))
  return project
}
