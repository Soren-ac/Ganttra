import { describe, expect, it } from 'vitest'
import { formatGanttraCodeBlock, parseGanttraBlockOptions } from './ganttBlockOptions'

describe('parseGanttraBlockOptions', () => {
  it('parses project, scale, filter, and height cleanly', () => {
    const opts = parseGanttraBlockOptions(`
      # inline block settings
      project: "星辰设计系统升级"
      scale: day
      filter: active
      height: 360
    `)
    expect(opts).toEqual({
      project: '星辰设计系统升级',
      scale: 'day',
      filter: 'active',
      height: 360
    })
  })

  it('falls back to safe defaults for missing or invalid values', () => {
    const opts = parseGanttraBlockOptions(`
      scale: unknown
      filter: bad
      height: 50
    `)
    expect(opts).toEqual({
      scale: 'week',
      filter: 'all'
    })
  })

  it('supports today and this-week filter modes', () => {
    expect(parseGanttraBlockOptions('filter: today').filter).toBe('today')
    expect(parseGanttraBlockOptions('filter: this-week').filter).toBe('this-week')
  })

  it('formats a round-trippable ganttra Markdown code block', () => {
    const snippet = formatGanttraCodeBlock({ project: '星辰设计', scale: 'month', filter: 'active' })
    expect(snippet).toContain('```ganttra')
    const parsed = parseGanttraBlockOptions(snippet.replace(/```ganttra|```/g, ''))
    expect(parsed).toEqual({ project: '星辰设计', scale: 'month', filter: 'active' })
  })
})
