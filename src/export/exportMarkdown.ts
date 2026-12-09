import { Notice } from 'obsidian'
import {
  type ResolvedProjectConfig,
  type Task,
  Temporal,
  displayName,
  dueUrgency,
  flattenTasks,
  isTerminalStatus,
  t,
  today
} from '@ganttra/core'
import type { ProjectScope } from '#store'

function formatTaskLine(task: Task): string {
  const span = [task.start, task.due].filter(Boolean).join(' → ')
  const metaParts: string[] = []
  if (span) metaParts.push(span)
  if (task.progress > 0) metaParts.push(`${task.progress}%`)
  if (task.assignees.length) metaParts.push(task.assignees.map(displayName).join(', '))
  const suffix = metaParts.length ? ` *(${metaParts.join(' · ')})*` : ''
  const docPart = task.docs?.length ? ` — ${t('report.docs')}: ${task.docs.join(', ')}` : ''
  return `- **${task.title}**${suffix}${docPart}`
}

/** Builds a structured Markdown progress summary suitable for weekly reports or release notes. */
export function buildProgressReportMarkdown(scope: ProjectScope): string {
  const flat = flattenTasks(scope.tasks())
    .map((f) => f.task)
    .filter((task) => !task.archived)
  const total = flat.length
  const doneList: Task[] = []
  const overdueList: Task[] = []
  const activeList: Task[] = []
  const milestoneList: Task[] = []

  const cfgFor = (task: Task): ResolvedProjectConfig => scope.configOf(task.id)

  for (const task of flat) {
    const cfg = cfgFor(task)
    if (task.type === 'milestone') milestoneList.push(task)
    if (isTerminalStatus(task.status, cfg.statuses)) {
      doneList.push(task)
    } else if (dueUrgency(task, cfg.statuses) === 'overdue') {
      overdueList.push(task)
    } else {
      activeList.push(task)
    }
  }

  const pct = total ? Math.round((doneList.length / total) * 100) : 0
  const lines: string[] = [
    `## ${scope.label()} · ${t('report.heading')}`,
    '',
    `- **${t('report.overall')}**: ${pct}% (${doneList.length}/${total})`
  ]

  if (overdueList.length) {
    lines.push('', `### ${t('report.overdue')} (${overdueList.length})`)
    for (const task of overdueList) lines.push(formatTaskLine(task))
  }

  if (activeList.length) {
    lines.push('', `### ${t('report.inProgress')} (${activeList.length})`)
    for (const task of activeList) lines.push(formatTaskLine(task))
  }

  if (milestoneList.length) {
    lines.push('', `### ${t('report.milestones')} (${milestoneList.length})`)
    for (const task of milestoneList) lines.push(formatTaskLine(task))
  }

  if (doneList.length) {
    lines.push('', `### ${t('report.completed')} (${doneList.length})`)
    for (const task of doneList) lines.push(formatTaskLine(task))
  }

  lines.push('')
  return lines.join('\n')
}

export async function copyProgressMarkdown(scope: ProjectScope): Promise<void> {
  const md = buildProgressReportMarkdown(scope)
  await navigator.clipboard.writeText(md)
  new Notice(t('export.markdownCopied'))
}

/** Builds a time-windowed weekly Markdown report (Completed, Risks, In Progress, Next Week, Docs). */
export function buildWeeklyReportMarkdown(scope: ProjectScope, anchor: Temporal.PlainDate = today()): string {
  const weekStart = anchor.subtract({ days: anchor.dayOfWeek - 1 })
  const weekEnd = weekStart.add({ days: 6 })
  const nextWeekEnd = weekEnd.add({ days: 7 })
  const ws = weekStart.toString()
  const we = weekEnd.toString()
  const nwe = nextWeekEnd.toString()

  const flat = flattenTasks(scope.tasks())
    .map((f) => f.task)
    .filter((task) => !task.archived)

  const completedThisWeek: Task[] = []
  const risks: Task[] = []
  const inProgressThisWeek: Task[] = []
  const nextWeekOrMilestones: Task[] = []
  const touchedDocs = new Set<string>()

  const collectDocs = (task: Task) => {
    for (const doc of task.docs ?? []) touchedDocs.add(doc)
  }

  for (const task of flat) {
    const cfg = scope.configOf(task.id)
    const done = isTerminalStatus(task.status, cfg.statuses)
    const doneDate = task.completed || task.due

    if (done) {
      if (doneDate && doneDate >= ws && doneDate <= we) {
        completedThisWeek.push(task)
        collectDocs(task)
      }
      continue
    }

    if (dueUrgency(task, cfg.statuses) === 'overdue' || task.status === 'blocked') {
      risks.push(task)
      collectDocs(task)
    }

    const effStart = task.start || task.due
    const effDue = task.due || task.start
    const overlapsThisWeek = Boolean(effStart && effDue && effStart <= we && effDue >= ws)
    if (overlapsThisWeek) {
      inProgressThisWeek.push(task)
      collectDocs(task)
    }

    const startsOrEndsNextWeek = Boolean(
      (effStart && effStart > we && effStart <= nwe) || (effDue && effDue > we && effDue <= nwe)
    )
    const upcomingMilestone = task.type === 'milestone' && Boolean(effDue && effDue >= ws && effDue <= nwe)
    if (startsOrEndsNextWeek || upcomingMilestone) {
      nextWeekOrMilestones.push(task)
      collectDocs(task)
    }
  }

  const lines: string[] = [`## ${scope.label()} · ${t('report.weeklyHeading', { range: `${ws} ~ ${we}` })}`]

  const appendSection = (heading: string, items: Task[]) => {
    if (!items.length) return
    lines.push('', `### ${heading} (${items.length})`)
    for (const item of items) lines.push(formatTaskLine(item))
  }

  appendSection(t('report.weeklyCompleted'), completedThisWeek)
  appendSection(t('report.weeklyRisks'), risks)
  appendSection(t('report.weeklyProgress'), inProgressThisWeek)
  appendSection(t('report.weeklyNext'), nextWeekOrMilestones)

  if (touchedDocs.size) {
    lines.push('', `### ${t('report.weeklyDocs')} (${touchedDocs.size})`)
    for (const doc of touchedDocs) lines.push(`- ${doc}`)
  }

  lines.push('')
  return lines.join('\n')
}

export async function copyWeeklyReportMarkdown(scope: ProjectScope): Promise<void> {
  const md = buildWeeklyReportMarkdown(scope)
  await navigator.clipboard.writeText(md)
  new Notice(t('export.weeklyCopied'))
}
