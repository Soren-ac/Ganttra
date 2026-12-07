// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { Avatar } from './Avatar'

describe('Avatar', () => {
  it('renders two-letter uppercase initials for Latin names', () => {
    const first = 'Alice'
    const full = `${first} Chen`
    const a = new Avatar(document.body.createDiv()).setName(full)
    const b = new Avatar(document.body.createDiv()).setName(first.toLowerCase())
    expect(a.el.textContent).toBe('AC')
    expect(b.el.textContent).toBe('AL')
  })

  it('renders a single glyph for CJK names', () => {
    const a = new Avatar(document.body.createDiv()).setName('林浅')
    const b = new Avatar(document.body.createDiv()).setName('林 浅')
    expect(a.el.textContent).toBe('林')
    expect(b.el.textContent).toBe('林')
  })
})
