import { describe, expect, it } from 'vitest'
import { buildChainedSubtasks, getBuiltinSopPresets, parseCustomSopChain } from './sopPresets'

describe('sopPresets', () => {
  it('provides localized built-in workflow presets for zh and en', () => {
    const zh = getBuiltinSopPresets('zh')
    const en = getBuiltinSopPresets('en')
    expect(zh.length).toBe(3)
    expect(en.length).toBe(3)
    expect(zh[0].steps.length).toBeGreaterThanOrEqual(3)
    expect(en[0].steps.length).toBeGreaterThanOrEqual(3)
  })

  it('parses custom arrow and comma chains including milestone markers', () => {
    const steps = parseCustomSopChain('Design -> Build → QA, Ship*')
    expect(steps).toEqual([
      { title: 'Design', durationDays: 2 },
      { title: 'Build', durationDays: 2 },
      { title: 'QA', durationDays: 2 },
      { title: 'Ship', durationDays: 1, isMilestone: true }
    ])
  })

  it('builds sequential subtasks with linear finish-to-start dependencies', () => {
    const tasks = buildChainedSubtasks(
      [
        { title: 'Spec', durationDays: 2 },
        { title: 'Dev', durationDays: 3 },
        { title: 'Launch', durationDays: 1, isMilestone: true }
      ],
      '2026-12-01',
      'todo'
    )
    expect(tasks.length).toBe(3)
    expect(tasks[0].start).toBe('2026-12-01')
    expect(tasks[0].due).toBe('2026-12-02')
    expect(tasks[0].dependencies).toEqual([])

    expect(tasks[1].start).toBe('2026-12-03')
    expect(tasks[1].due).toBe('2026-12-05')
    expect(tasks[1].dependencies).toEqual([tasks[0].id])

    expect(tasks[2].type).toBe('milestone')
    expect(tasks[2].due).toBe('2026-12-06')
    expect(tasks[2].dependencies).toEqual([tasks[1].id])
  })
})
