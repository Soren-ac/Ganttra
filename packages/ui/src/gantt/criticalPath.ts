import { type Task, Temporal, flattenTasks, parsePlainDate } from '@ganttra/core'

function taskDurationDays(task: Task): number {
  if (task.type === 'milestone') return 1
  const s = parsePlainDate(task.start)
  const d = parsePlainDate(task.due)
  if (!s && !d) return 0
  if (!s || !d) return 1
  return Math.max(1, Temporal.PlainDate.compare(d, s) >= 0 ? s.until(d, { largestUnit: 'days' }).days + 1 : 1)
}

/**
 * Computes the critical path (longest cumulative duration chain across valid dated dependencies).
 * Safely guards against dependency cycles and unscheduled tasks.
 */
export function computeCriticalPath(tasks: Task[]): Set<string> {
  const flat = flattenTasks(tasks)
    .map((f) => f.task)
    .filter((t) => !t.archived)

  const durationById = new Map<string, number>()
  const taskById = new Map<string, Task>()
  for (const t of flat) {
    const dur = taskDurationDays(t)
    if (dur <= 0) continue
    durationById.set(t.id, dur)
    taskById.set(t.id, t)
  }
  if (!taskById.size) return new Set()

  const memo = new Map<string, { score: number; prev: string | null }>()
  const visiting = new Set<string>()

  const bestEndingAt = (id: string): { score: number; prev: string | null } => {
    const cached = memo.get(id)
    if (cached) return cached
    if (visiting.has(id)) return { score: durationById.get(id) ?? 0, prev: null }

    visiting.add(id)
    const selfDur = durationById.get(id) ?? 0
    const task = taskById.get(id)
    if (!task) return { score: selfDur, prev: null }
    let bestScore = selfDur
    let bestPrev: string | null = null

    for (const depId of task.dependencies) {
      if (!taskById.has(depId) || visiting.has(depId)) continue
      const depBest = bestEndingAt(depId)
      const candidate = depBest.score + selfDur
      if (candidate > bestScore) {
        bestScore = candidate
        bestPrev = depId
      }
    }
    visiting.delete(id)
    const res = { score: bestScore, prev: bestPrev }
    memo.set(id, res)
    return res
  }

  let topId: string | null = null
  let topScore = -1
  for (const id of taskById.keys()) {
    const cur = bestEndingAt(id)
    if (cur.score > topScore) {
      topScore = cur.score
      topId = id
    }
  }

  const critical = new Set<string>()
  const seen = new Set<string>()
  let cursor = topId
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    critical.add(cursor)
    cursor = memo.get(cursor)?.prev ?? null
  }
  return critical
}
