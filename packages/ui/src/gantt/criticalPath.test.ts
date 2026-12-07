import { describe, expect, it } from 'vitest'
import { makeTask } from '@ganttra/core'
import { computeCriticalPath } from './criticalPath'

describe('computeCriticalPath', () => {
  it('returns empty set when there are no dated tasks', () => {
    expect(computeCriticalPath([])).toEqual(new Set())
    expect(computeCriticalPath([makeTask({ id: 'u', start: '', due: '' })])).toEqual(new Set())
  })

  it('picks the longest cumulative dependency branch in a diamond DAG', () => {
    const start = makeTask({ id: 'a', start: '2026-12-01', due: '2026-12-02' }) // 2d
    const shortBranch = makeTask({ id: 'b', start: '2026-12-03', due: '2026-12-03', dependencies: ['a'] }) // 1d
    const longBranch = makeTask({ id: 'c', start: '2026-12-03', due: '2026-12-07', dependencies: ['a'] }) // 5d
    const end = makeTask({
      id: 'd',
      type: 'milestone',
      start: '2026-12-08',
      due: '2026-12-08',
      dependencies: ['b', 'c']
    }) // 1d

    const critical = computeCriticalPath([start, shortBranch, longBranch, end])
    expect(critical).toEqual(new Set(['a', 'c', 'd']))
  })

  it('terminates safely on cyclic dependencies', () => {
    const t1 = makeTask({ id: 't1', start: '2026-12-01', due: '2026-12-03', dependencies: ['t2'] })
    const t2 = makeTask({ id: 't2', start: '2026-12-04', due: '2026-12-05', dependencies: ['t1'] })
    const critical = computeCriticalPath([t1, t2])
    expect(critical.has('t1')).toBe(true)
    expect(critical.has('t2')).toBe(true)
  })
})
