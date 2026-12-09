import { Notice } from 'obsidian'
import type PMPlugin from '#main'
import { type Project, type Task, addDays, getDefaultStatusId, makeTask, parsePlainDate, t, today } from '@ganttra/core'

export interface SopStep {
  title: string
  durationDays: number
  isMilestone?: boolean
}

export interface SopPreset {
  id: string
  label: string
  steps: SopStep[]
}

/** Returns built-in sequential workflow presets localized for Chinese or English. */
export function getBuiltinSopPresets(lang: string): SopPreset[] {
  const isZh = lang.startsWith('zh')
  if (isZh) {
    return [
      {
        id: 'feature-delivery',
        label: '研发标准流 (设计→开发→测试→上线)',
        steps: [
          { title: '技术方案与评审', durationDays: 2 },
          { title: '核心功能开发', durationDays: 4 },
          { title: '联调与回归测试', durationDays: 2 },
          { title: '发布上线节点', durationDays: 1, isMilestone: true }
        ]
      },
      {
        id: 'design-sprint',
        label: '设计交付流 (拆解→原型→视觉→走查)',
        steps: [
          { title: '需求拆解与信息架构', durationDays: 1 },
          { title: '线框原型交互稿', durationDays: 2 },
          { title: '高保真视觉规范', durationDays: 3 },
          { title: '设计走查验收', durationDays: 1 }
        ]
      },
      {
        id: 'content-launch',
        label: '内容发布流 (大纲→初稿→审校→发布)',
        steps: [
          { title: '选题大纲与资料收集', durationDays: 1 },
          { title: '初稿撰写', durationDays: 3 },
          { title: '交叉审校与配图', durationDays: 1 },
          { title: '正式发布节点', durationDays: 1, isMilestone: true }
        ]
      }
    ]
  }
  return [
    {
      id: 'feature-delivery',
      label: 'Feature Delivery (Spec → Build → QA → Ship)',
      steps: [
        { title: 'Technical spec & review', durationDays: 2 },
        { title: 'Core implementation', durationDays: 4 },
        { title: 'Integration & QA testing', durationDays: 2 },
        { title: 'Production release gate', durationDays: 1, isMilestone: true }
      ]
    },
    {
      id: 'design-sprint',
      label: 'Design Sprint (Brief → Wireframe → Visual → QA)',
      steps: [
        { title: 'Brief & user flow', durationDays: 1 },
        { title: 'Interactive wireframes', durationDays: 2 },
        { title: 'High-fidelity visual polish', durationDays: 3 },
        { title: 'Design review sign-off', durationDays: 1 }
      ]
    },
    {
      id: 'content-launch',
      label: 'Content Launch (Outline → Draft → Edit → Publish)',
      steps: [
        { title: 'Outline & research', durationDays: 1 },
        { title: 'First draft writing', durationDays: 3 },
        { title: 'Copyedit & visuals', durationDays: 1 },
        { title: 'Publish milestone', durationDays: 1, isMilestone: true }
      ]
    }
  ]
}

/** Parses inline custom chain syntax such as `Design -> Build -> QA*`. */
export function parseCustomSopChain(input: string): SopStep[] {
  const rawParts = input
    .split(/->|→|>|,|，|;|；/)
    .map((s) => s.trim())
    .filter(Boolean)

  return rawParts.map((part) => {
    const milestoneMatch = /(\*|\(m\)|【里程碑】)$/i.test(part)
    const title = part.replace(/(\*|\(m\)|【里程碑】)$/i, '').trim() || part
    return {
      title,
      durationDays: milestoneMatch ? 1 : 2,
      ...(milestoneMatch ? { isMilestone: true } : {})
    }
  })
}

/** Builds sequential subtasks wired with Finish-to-Start dependencies starting on `startIso`. */
export function buildChainedSubtasks(steps: SopStep[], startIso: string, defaultStatus: string): Task[] {
  let cursor = parsePlainDate(startIso)?.toString() ?? today().toString()
  let prevId: string | null = null
  const subtasks: Task[] = []

  for (const step of steps) {
    const dur = Math.max(1, step.durationDays)
    const start = step.isMilestone ? cursor : cursor
    const due = step.isMilestone ? cursor : addDays(cursor, dur - 1)
    const sub = makeTask({
      title: step.title,
      type: step.isMilestone ? 'milestone' : 'subtask',
      status: defaultStatus,
      start: step.isMilestone ? '' : start,
      due,
      dependencies: prevId ? [prevId] : []
    })
    subtasks.push(sub)
    prevId = sub.id
    cursor = addDays(due, 1)
  }
  return subtasks
}

/** Inserts chained SOP subtasks under `parentTask`, registers Undo/Redo, and refreshes the studio view. */
export async function applySopStepsToTask(
  plugin: PMPlugin,
  project: Project,
  parentTask: Task,
  steps: SopStep[],
  onRefresh: () => Promise<void>
): Promise<number> {
  if (!steps.length) return 0
  const startIso = parentTask.start || parentTask.due || today().toString()
  const statuses = plugin.store.configFor(project).statuses
  const defaultStatus = getDefaultStatusId(statuses)
  const subtasks = buildChainedSubtasks(steps, startIso, defaultStatus)
  const insertedIds = subtasks.map((s) => s.id)
  const parentId = parentTask.id

  for (const sub of subtasks) {
    await plugin.store.insertTask(project, sub, parentId)
  }

  // Ensure the parent task expands in GanttView so inserted subtasks are immediately visible
  const collapsed = plugin.settings.collapsedTasks[project.filePath] ?? []
  if (collapsed.includes(parentId)) {
    plugin.settings.collapsedTasks[project.filePath] = collapsed.filter((id) => id !== parentId)
    await plugin.saveSettings()
  }

  plugin.pushUndo({
    label: t('sop.applyBtn'),
    undo: async () => {
      await plugin.store.deleteTasks(project, insertedIds)
      await onRefresh()
    },
    redo: async () => {
      for (const sub of subtasks) {
        await plugin.store.insertTask(project, { ...sub }, parentId)
      }
      await onRefresh()
    }
  })

  new Notice(t('sop.applied', { count: subtasks.length }))
  await onRefresh()
  return subtasks.length
}
