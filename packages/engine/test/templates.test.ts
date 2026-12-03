import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import gold from './golden/templates.json'
import { setFont } from '../src/text'
import { buildDesign, newSpec } from '../src/templates'
import { analyzePart } from '../src/part'

const buf = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url))
setFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1)
for (const [name, g] of Object.entries(gold as Record<string, any>)) {
  test(`template matches CadQuery: ${name}`, () => {
    const spec = newSpec({ ...g.spec, sketch_paths: (g.spec.sketch_paths ?? []).map((p: any) => ({ points: p.points, closed: p.closed })) })
    const d = buildDesign(spec)
    const a = analyzePart(d.part)
    const bb = [a.bbox[3] - a.bbox[0], a.bbox[4] - a.bbox[1], a.bbox[5] - a.bbox[2]]
    bb.forEach((v, i) => expect(Math.abs(v - g.bbox[i])).toBeLessThan(0.3))
    expect(rel(a.outline.area, g.outline_area)).toBeLessThan(0.004)
    expect(a.through_holes.length).toBe(g.holes.length)
    a.through_holes.map(h => h.area).sort((x, y) => x - y).forEach((v, i) => expect(rel(v, g.holes[i])).toBeLessThan(0.01))
    // pockets: same depths, same total area per depth (letters may split differently)
    const byZ = (ps: [number, number][]) => { const m: Record<string, number> = {}; for (const [z, ar] of ps) m[z.toFixed(2)] = (m[z.toFixed(2)] ?? 0) + ar; return m }
    const got = byZ(a.pockets.map(([z, r]) => [z, r.area])), want = byZ(g.pockets)
    expect(Object.keys(got).sort()).toEqual(Object.keys(want).sort())
    // lettering is sized from the true glyph outline here and from Pillow's hinted raster in Python: allow ~2% size (5% area)
    for (const k of Object.keys(want)) expect(rel(got[k]!, want[k]!)).toBeLessThan(g.spec.text ? 0.06 : 0.02)
    expect(d.summary).toBe(g.summary)
    expect(d.engrave_paths.length).toBe(g.engrave_paths)
    for (const f of ['text_height_mm', 'text_depth_mm', 'width_mm', 'length_mm', 'corner_radius_mm', 'hole_diameter_mm', 'groove_depth_mm', 'arm_mm'])
      if (g.norm[f] != null) expect(Math.abs((d.spec as any)[f] - g.norm[f])).toBeLessThan(f === 'text_height_mm' ? 0.03 * g.norm[f] : 0.11)
  })
}
