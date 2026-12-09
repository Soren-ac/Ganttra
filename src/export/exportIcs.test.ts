import { describe, expect, it } from 'vitest'
import { makeTask } from '@ganttra/core'
import { buildProjectIcs } from './exportIcs'

describe('buildProjectIcs', () => {
  it('returns empty string when no task has start or due dates', () => {
    const ics = buildProjectIcs('Empty Project', [
      { projectTitle: 'Empty Project', task: makeTask({ id: 't1', title: 'Backlog', start: '', due: '' }) }
    ])
    expect(ics).toBe('')
  })

  it('emits RFC 5545 VEVENT entries with exclusive DTEND, escaping, and CRLF endings', () => {
    const ics = buildProjectIcs('Alpha, Launch', [
      {
        projectTitle: 'Alpha, Launch',
        task: makeTask({
          id: 'task-1',
          title: 'Design; Review, v1',
          description: 'Line 1\nLine 2',
          start: '2026-12-10',
          due: '2026-12-12',
          progress: 50
        })
      },
      {
        projectTitle: 'Alpha, Launch',
        task: makeTask({
          id: 'ms-1',
          title: 'Release Gate',
          type: 'milestone',
          start: '',
          due: '2026-12-15',
          progress: 100
        })
      }
    ])

    expect(ics.includes('\r\n')).toBe(true)
    expect(ics).toContain('X-WR-CALNAME:Alpha\\, Launch')
    expect(ics).toContain('UID:task-1@ganttra')
    expect(ics).toContain('SUMMARY:Design\\; Review\\, v1')
    expect(ics).toContain('DTSTART;VALUE=DATE:20261210')
    expect(ics).toContain('DTEND;VALUE=DATE:20261213')
    expect(ics).toContain('DESCRIPTION:Line 1\\nLine 2')
    expect(ics).toContain('STATUS:CONFIRMED')
    expect(ics).toContain('UID:ms-1@ganttra')
    expect(ics).toContain('DTSTART;VALUE=DATE:20261215')
    expect(ics).toContain('DTEND;VALUE=DATE:20261216')
    expect(ics).toContain('STATUS:COMPLETED')
  })
})
