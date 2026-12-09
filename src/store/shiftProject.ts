import { Notice } from 'obsidian'
import type PMPlugin from '#main'
import { type Project, addDays, findTaskById, flattenTasks, t, tn } from '@ganttra/core'
import { promptText } from '#ui/ModalFactory'
import { resolveProjectShiftDays } from './shiftDays'

export { resolveProjectShiftDays }

/** Shifts every scheduled task and baseline date across a project atomically with Undo/Redo. */
export async function promptAndShiftProject(
  plugin: PMPlugin,
  project: Project,
  onRefresh: () => Promise<void>
): Promise<void> {
  const flat = flattenTasks(project.tasks).map((f) => f.task)
  let earliest: string | null = null
  for (const item of flat) {
    const candidate = item.start || item.due
    if (candidate && (!earliest || candidate < earliest)) earliest = candidate
  }

  const raw = await promptText(plugin.app, t('gantt.shiftPrompt'), '+5', earliest ?? '')
  if (!raw) return
  const days = resolveProjectShiftDays(raw, earliest)
  if (days === null) {
    new Notice(t('gantt.shiftInvalid'))
    return
  }

  const datedIds = flat.filter((item) => Boolean(item.start || item.due)).map((item) => item.id)
  if (!datedIds.length) return

  const before = new Map<string, { start: string; due: string; baselineStart?: string; baselineDue?: string }>()
  for (const id of datedIds) {
    const cur = findTaskById(project, id)
    if (!cur) continue
    before.set(id, {
      start: cur.start,
      due: cur.due,
      ...(cur.baselineStart ? { baselineStart: cur.baselineStart } : {}),
      ...(cur.baselineDue ? { baselineDue: cur.baselineDue } : {})
    })
  }

  const applyShift = async (delta: number) => {
    await plugin.store.updateTasks(project, datedIds, (task) => ({
      ...(task.start ? { start: addDays(task.start, delta) } : {}),
      ...(task.due ? { due: addDays(task.due, delta) } : {}),
      ...(task.baselineStart ? { baselineStart: addDays(task.baselineStart, delta) } : {}),
      ...(task.baselineDue ? { baselineDue: addDays(task.baselineDue, delta) } : {})
    }))
  }

  await applyShift(days)
  plugin.pushUndo({
    label: `${t('commands.shiftProject')} (${days > 0 ? `+${days}` : days}d)`,
    undo: async () => {
      await plugin.store.updateTasks(project, datedIds, (cur) => before.get(cur.id) ?? null)
      await onRefresh()
    },
    redo: async () => {
      await applyShift(days)
      await onRefresh()
    }
  })

  new Notice(tn('gantt.shiftDone', datedIds.length, { days: days > 0 ? `+${days}` : String(days) }))
  await onRefresh()
}
