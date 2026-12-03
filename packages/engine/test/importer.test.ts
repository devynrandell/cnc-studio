import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { importDrawing } from '../src/importer'
import { cleanupStrokes } from '../src/sketch'

const dir = new URL('./golden/drawings/', import.meta.url)
const G = JSON.parse(readFileSync(new URL('golden.json', dir), 'utf8'))
const shoelace = (p: number[][]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!; return s + a[0]! * b[1]! - b[0]! * a[1]! }, 0) / 2)

for (const [f, u] of [['part.dxf', null], ['part.svg', null]] as const) {
  test(`import ${f} matches Python`, () => {
    const r = importDrawing(readFileSync(new URL(f, dir)), f, u)
    const g = G.res[`${f}|${u ?? "None"}`]
    const areas = r.shapes.map(s => s.shape === 'circle' ? Math.PI * s.d ** 2 / 4 : shoelace(s.points))
    console.log(f, r.shapes.map(s => s.shape), areas.map(a => a.toFixed(1)), g.areas.map((a: number) => a.toFixed(1)), r.notes)
    expect(r.shapes.map(s => s.shape)).toEqual(g.kinds)
    expect(r.outer).toEqual(g.outer)
    expect(r.unit).toBe(g.unit)
    expect(r.notes).toEqual(g.notes)
    r.size_mm.forEach((v, i) => expect(Math.abs(v - g.size[i])).toBeLessThan(0.05))
    areas.forEach((a, i) => expect(Math.abs(a - g.areas[i]) / g.areas[i]).toBeLessThan(0.01))
  })
}
test('svg read as inches: each user unit is an inch', () => {
  const r = importDrawing(readFileSync(new URL('part.svg', dir)), 'part.svg', 'in')
  expect(r.size_mm).toEqual([2540, 1524])
})

for (const sym of [null, 'auto'] as const) {
  test(`sketch cleanup matches Python (symmetry ${sym})`, () => {
    const r = cleanupStrokes(G.strokes, { symmetry: sym })
    const g = G.res[`sketch|${sym ?? "None"}`]
    expect(r.notes).toEqual(g.notes)
    expect(r.paths.map(p => p.closed)).toEqual(g.closed)
    r.paths.forEach((p, i) => { if (p.closed) expect(Math.abs(shoelace(p.points) - g.areas[i]) / g.areas[i]).toBeLessThan(0.02) })
    r.bounds.forEach((v, i) => expect(Math.abs(v - g.bounds[i])).toBeLessThan(0.5))
  })
}
