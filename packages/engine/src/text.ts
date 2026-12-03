// Text as geometry: glyph outlines from a TrueType font (DejaVu Sans Bold, as the Python engine used), flattened to rings.
import opentype from 'opentype.js'
import { Region, type Ring } from './geom'
import { pyRound } from './util'

let FONT: opentype.Font | null = null

/** Load the font once (an ArrayBuffer of the .ttf). Without it, text falls back to an estimate and cannot be cut. */
export function setFont(buf: ArrayBuffer) { FONT = opentype.parse(buf) }
export const hasFont = () => FONT !== null

function flatten(cmds: opentype.PathCommand[], tol: number): Ring[] {
  const rings: Ring[] = []
  let cur: Ring = []
  let x = 0, y = 0
  const push = (px: number, py: number) => { cur.push([px, -py]); x = px; y = py } // y-down font space -> y-up
  for (const c of cmds) {
    if (c.type === 'M') { if (cur.length > 2) rings.push(cur); cur = []; push(c.x, c.y) }
    else if (c.type === 'L') push(c.x, c.y)
    else if (c.type === 'Q') {
      const n = Math.max(2, Math.ceil(Math.sqrt(Math.hypot(c.x - 2 * c.x1 + x, c.y - 2 * c.y1 + y) / (8 * tol)) * 2))
      const x0 = x, y0 = y
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t
        push(u * u * x0 + 2 * u * t * c.x1 + t * t * c.x, u * u * y0 + 2 * u * t * c.y1 + t * t * c.y)
      }
    } else if (c.type === 'C') {
      const n = Math.max(3, Math.ceil(Math.sqrt((Math.hypot(c.x - 2 * c.x2 + c.x1, c.y - 2 * c.y2 + c.y1) + Math.hypot(c.x2 - 2 * c.x1 + x, c.y2 - 2 * c.y1 + y)) / (4 * tol)) * 2))
      const x0 = x, y0 = y
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t
        push(u * u * u * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          u * u * u * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y)
      }
    } else if (c.type === 'Z') { if (cur.length > 2) rings.push(cur); cur = [] }
  }
  if (cur.length > 2) rings.push(cur)
  return rings
}

/** Glyph outlines of `text` at font size `size` mm (the em size, as CadQuery's text() takes it), baseline at y=0. */
export function textRegionRaw(text: string, size: number): Region {
  if (!FONT) throw new Error('No font loaded: text cannot be cut.')
  const path = FONT.getPath(text, 0, 0, size)
  return Region.fromRingsNonZero(flatten(path.commands, Math.max(0.005, size * 0.0008)))
}

/** Text centred on (cx, cy) by its ink box (halign/valign 'center'). */
export function textRegion(text: string, size: number, cx = 0, cy = 0): Region {
  const r = textRegionRaw(text, size)
  if (r.isEmpty) return r
  const [x0, y0, x1, y1] = r.bounds
  return r.translate(cx - (x0 + x1) / 2, cy - (y0 + y1) / 2)
}

/** Ink (width, height) of `text` at font size `size`. Without a font: the same rough estimate the Python engine used. */
export function textInkSize(text: string, size = 100): [number, number] {
  if (FONT && text.trim()) {
    const bb = FONT.getPath(text, 0, 0, 200).getBoundingBox()
    // measured from the pen origin (left side bearing included) like Pillow, which the Python engine sized text with
    return [(Math.ceil(bb.x2 - Math.min(0, bb.x1)) * size) / 200, (Math.ceil(bb.y2) - Math.floor(bb.y1)) * size / 200]
  }
  return [0.62 * text.length * size, 0.73 * size]
}

/** Largest font size <= want such that the text's ink box fits in maxW x maxH (rounded to 0.1). */
export function fitTextHeight(text: string, maxW: number, maxH: number, want?: number | null): number {
  const [w100, h100] = textInkSize(text, 100)
  const s = Math.min(maxW / Math.max(w100, 1e-6), maxH / Math.max(h100, 1e-6)) * 100
  return pyRound(want ? Math.min(s, want) : s, 1)
}
