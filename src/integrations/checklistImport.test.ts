import { describe, expect, it } from 'vitest'
import { parseMarkdownChecklist } from './checklistImport'

describe('parseMarkdownChecklist', () => {
  it('parses nested indentation, completion state, and inline due dates cleanly', () => {
    const md = `
# Weekly Notes
- [ ] Prepare release notes 📅 2026-12-18
  - [x] Collect bug fixes @2026-12-15
  - [ ] Verify Chinese copy 2026-12-17
- [ ] Run final smoke suite
`
    const tree = parseMarkdownChecklist(md)
    expect(tree.length).toBe(2)
    expect(tree[0].title).toBe('Prepare release notes')
    expect(tree[0].due).toBe('2026-12-18')
    expect(tree[0].completed).toBe(false)
    expect(tree[0].children.length).toBe(2)
    expect(tree[0].children[0]).toEqual({
      title: 'Collect bug fixes',
      completed: true,
      due: '2026-12-15',
      children: []
    })
    expect(tree[0].children[1].due).toBe('2026-12-17')
    expect(tree[1]).toEqual({ title: 'Run final smoke suite', completed: false, due: '', children: [] })
  })
})
