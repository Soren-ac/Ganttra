import type { GanttGranularity } from '@ganttra/core'

export interface GanttraBlockOptions {
  project?: string
  scale: GanttGranularity
  filter: 'all' | 'active' | 'done' | 'overdue' | 'today' | 'this-week'
  height?: number
}

const VALID_SCALES = new Set<GanttGranularity>(['day', 'week', 'month', 'quarter', 'year'])

/** Parses `key: value` lines inside a ```ganttra Markdown code block. */
export function parseGanttraBlockOptions(source: string): GanttraBlockOptions {
  const opts: GanttraBlockOptions = {
    scale: 'week',
    filter: 'all'
  }
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const sep = line.indexOf(':')
    if (sep === -1) continue
    const key = line.slice(0, sep).trim().toLowerCase()
    const val = line
      .slice(sep + 1)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (!val) continue
    if (key === 'project') {
      opts.project = val
    } else if (key === 'scale' && VALID_SCALES.has(val as GanttGranularity)) {
      opts.scale = val as GanttGranularity
    } else if (
      key === 'filter' &&
      (val === 'all' ||
        val === 'active' ||
        val === 'done' ||
        val === 'overdue' ||
        val === 'today' ||
        val === 'this-week')
    ) {
      opts.filter = val
    } else if (key === 'height') {
      const n = Number(val)
      if (Number.isFinite(n) && n >= 160 && n <= 900) opts.height = Math.round(n)
    }
  }
  return opts
}

/** Formats the active Studio scope/scale/filter as an embeddable ```ganttra Markdown code block. */
export function formatGanttraCodeBlock(opts: {
  project?: string
  scale: GanttGranularity
  filter: GanttraBlockOptions['filter']
}): string {
  const lines = [
    '```ganttra',
    `project: "${opts.project ?? 'all'}"`,
    `scale: ${opts.scale}`,
    `filter: ${opts.filter}`,
    '```'
  ]
  return `${lines.join('\n')}\n`
}
