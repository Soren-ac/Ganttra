import { addIcon } from 'obsidian'

export const GANTTRA_ICON_ID = 'ganttra'

/**
 * Faceted obsidian crystal silhouette with three staggered negative-space Gantt bars
 * (`fill-rule="evenodd"` avoids SVG `<mask>` ID collisions when rendered in multiple UI slots)
 * and a translucent crystal bevel facet on the right.
 */
export const GANTTRA_ICON_SVG = [
  '<path fill="currentColor" fill-rule="evenodd" d="',
  'M62 4 L19 28 L10 59 L55 96 L84 70 L68 38 Z ',
  'M25 31 H58 V41 H25 Z ',
  'M32 47 H66 V57 H32 Z ',
  'M40 63 H72 V73 H40 Z',
  '"/>',
  '<path fill="currentColor" fill-opacity="0.45" d="M62 4 L90 36 L84 70 L68 38 Z"/>'
].join('')

let registered = false

export function registerGanttraIcon(): void {
  if (registered) return
  addIcon(GANTTRA_ICON_ID, GANTTRA_ICON_SVG)
  registered = true
}
