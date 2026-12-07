import { setTooltip } from '#platform'
import { displayName, stringToColor } from '@ganttra/core'
import { makeActivatable } from '#dom'

const WIDE_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

function initialsFor(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return ''
  const parts = trimmed.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    const first = [...parts[0]][0] ?? ''
    const second = [...parts[1]][0] ?? ''
    if (WIDE_CHAR.test(first) || WIDE_CHAR.test(second)) return first
    return (first + second).toUpperCase()
  }
  const chars = [...trimmed]
  if (WIDE_CHAR.test(chars[0] ?? '')) return chars[0]
  return chars.slice(0, 2).join('').toUpperCase()
}

export class Avatar {
  el: HTMLSpanElement
  private color: string | undefined

  constructor(parentEl: HTMLElement) {
    this.el = parentEl.createSpan({ cls: 'pm-avatar' })
  }

  setName(name: string): this {
    const display = displayName(name)
    this.el.setText(initialsFor(display))
    this.el.setCssProps({ '--pm-avatar-color': this.color ?? stringToColor(display) })
    setTooltip(this.el, display)
    return this
  }

  /** Replaces the color derived from the name; `undefined` keeps it. */
  setColor(color: string | undefined): this {
    if (!color) return this
    this.color = color
    this.el.setCssProps({ '--pm-avatar-color': color })
    return this
  }

  setSize(size: 'md' | 'sm'): this {
    this.el.toggleClass('pm-avatar--sm', size === 'sm')
    return this
  }

  setUnresolved(unresolved: boolean): this {
    this.el.toggleClass('pm-avatar--unresolved', unresolved)
    return this
  }

  onClick(handler: () => void): this {
    this.el.addClass('pm-avatar--link')
    makeActivatable(this.el, handler)
    return this
  }
}
