import { beforeAll, expect, test } from 'bun:test'
import * as replicad from 'replicad'
import { emptyDoc, type Doc3D, type Feature, type Vec3 } from '../src/cad3d/doc'
import { buildDoc, initKernel } from '../src/cad3d/kernel'
import { emptySketch, type Sketch } from '../src/cad3d/sketch'

beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  await initKernel(replicad, (await import(new URL('replicad_single.js', dir).pathname)).default, new URL('replicad_single.wasm', dir).pathname)
}, 60000)

const P0 = { at: [0, 0, 0] as Vec3, rot: [0, 0, 0] as Vec3 }
const box = (id = 'b', size: Vec3 = [40, 30, 20]): Feature => ({ id, name: 'Box', type: 'primitive', prim: { kind: 'box', size }, place: P0 })
const vol = async (features: Feature[]) => { const r = await buildDoc({ ...emptyDoc(), features }); if (r.errors.length) throw new Error(r.errors.map(e => e.message).join('; ')); return r }
function rectSketch(x0: number, y0: number, x1: number, y1: number): Sketch {
  const s = emptySketch()
  s.points.push({ id: 'a', x: x0, y: y0 }, { id: 'b', x: x1, y: y0 }, { id: 'c', x: x1, y: y1 }, { id: 'd', x: x0, y: y1 })
  s.geoms.push({ id: 'l1', kind: 'line', p1: 'a', p2: 'b' }, { id: 'l2', kind: 'line', p1: 'b', p2: 'c' }, { id: 'l3', kind: 'line', p1: 'c', p2: 'd' }, { id: 'l4', kind: 'line', p1: 'd', p2: 'a' })
  return s
}
const circleSketch = (pts: [number, number][], r = 2): Sketch => { const s = emptySketch(); pts.forEach(([x, y], i) => { s.points.push({ id: `c${i}`, x, y }); s.geoms.push({ id: `g${i}`, kind: 'circle', c: `c${i}`, r }) }); return s }

test('fillet and chamfer picked edges; face and edge maps for picking', async () => {
  const base = await vol([box()])
  const b = base.bodies[0]!
  expect(b.faces.length).toBe(6); expect(b.edgeList.length).toBe(12)
  expect(b.faces.reduce((s, f) => s + f.count, 0)).toBe(b.triangles.length)        // groups cover every triangle index
  const top = b.edgeList.filter(e => Math.abs(e.p[2] - 20) < 1e-6).map(e => ({ p: e.p }))
  expect(top.length).toBe(4)
  const r = 3
  const fil = await vol([box(), { id: 'f', name: 'Round top', type: 'fillet', target: 'b', edges: top, radius: r }])
  // each top edge loses (r² - πr²/4) * length; corners are handled by the kernel, so check within a few mm³
  const loss = (r * r - (Math.PI * r * r) / 4) * (2 * 40 + 2 * 30)
  expect(Math.abs(fil.bodies[0]!.volume_mm3 - (24000 - loss))).toBeLessThan(15)
  const ch = await vol([box(), { id: 'c', name: 'Bevel', type: 'chamfer', target: 'b', edges: [top[0]!], distance: 2 }])
  const len = top[0]!.p[0] === 20 ? 40 : 30
  expect(ch.bodies[0]!.volume_mm3).toBeCloseTo(24000 - 2 * len, 0)
  const lost = await buildDoc({ ...emptyDoc(), features: [box(), { id: 'f', name: 'Round', type: 'fillet', target: 'b', edges: [{ p: [500, 500, 500] }], radius: 1 }] })
  expect(lost.errors[0]!.message).toContain('Pick the edges again')
})

test('shell, draft, holes', async () => {
  const b = (await vol([box()])).bodies[0]!
  const topFace = b.faces.find(f => f.n[2] > 0.9)!
  const sh = await vol([box(), { id: 's', name: 'Hollow', type: 'shell', target: 'b', faces: [{ p: topFace.p, n: topFace.n }], thickness: 2 }])
  expect(sh.bodies[0]!.volume_mm3).toBeCloseTo(24000 - 36 * 26 * 18, 0)
  const sides = b.faces.filter(f => Math.abs(f.n[2]) < 0.1).map(f => ({ p: f.p, n: f.n }))
  const dr = await vol([box(), { id: 'd', name: 'Taper', type: 'draft', target: 'b', faces: sides, angle: 5, pull: 'Z', neutral: 0 }])
  expect(dr.bodies[0]!.volume_mm3).toBeLessThan(24000)
  expect(dr.bodies[0]!.volume_mm3).toBeGreaterThan(18000)
  const top = (pts: [number, number][]): Feature => ({ id: 'hs', name: 'Hole points', type: 'sketch', plane: 'XY', offset: 20, sketch: circleSketch(pts) })
  const simple = await vol([box(), top([[10, 10], [30, 20]]), { id: 'h', name: 'Holes', type: 'hole', target: 'b', sketch: 'hs', diameter: 5, depth: 8, kind: 'simple' }])
  expect(simple.bodies[0]!.volume_mm3).toBeCloseTo(24000 - 2 * Math.PI * 6.25 * 8, 0)
  const through = await vol([box(), top([[20, 15]]), { id: 'h', name: 'Through', type: 'hole', target: 'b', sketch: 'hs', diameter: 6, depth: 1, through: true, kind: 'counterbore', cb_diameter: 10, cb_depth: 4 }])
  expect(through.bodies[0]!.volume_mm3).toBeCloseTo(24000 - Math.PI * 25 * 4 - Math.PI * 9 * 16, 0)
  const sink = await vol([box(), top([[20, 15]]), { id: 'h', name: 'Sink', type: 'hole', target: 'b', sketch: 'hs', diameter: 6, depth: 10, kind: 'countersink', cs_diameter: 12, cs_angle: 90 }])
  // cone frustum 6 -> 3 radius over 3 mm, then a 3 mm radius cylinder for the remaining 7 mm
  expect(sink.bodies[0]!.volume_mm3).toBeCloseTo(24000 - (Math.PI * 3 / 3) * (36 + 18 + 9) - Math.PI * 9 * 7, 0)
}, 60000)

test('patterns, mirror, loft, sweep, sketch on a face', async () => {
  const peg: Feature = { id: 'p', name: 'Peg', type: 'primitive', prim: { kind: 'cylinder', r: 2, h: 10 }, place: P0 }
  const lin = await vol([peg, { id: 'lp', name: 'Row', type: 'linear_pattern', target: 'p', dir: [1, 0, 0], count: 5, spacing: 10 }])
  expect(lin.bodies[0]!.volume_mm3).toBeCloseTo(5 * Math.PI * 4 * 10, 0)
  const pol = await vol([{ ...peg, place: { at: [20, 0, 0], rot: [0, 0, 0] } } as Feature, { id: 'pp', name: 'Ring', type: 'polar_pattern', target: 'p', axis: 'Z', center: [0, 0, 0], count: 6, angle: 360 }])
  expect(pol.bodies[0]!.volume_mm3).toBeCloseTo(6 * Math.PI * 4 * 10, 0)
  const mir = await vol([{ ...box(), place: { at: [5, 0, 0], rot: [0, 0, 0] } } as Feature, { id: 'm', name: 'Mirror', type: 'mirror', target: 'b', plane: 'YZ', offset: 0 }])
  expect(mir.bodies[0]!.volume_mm3).toBeCloseTo(48000, 0)
  expect(mir.bodies[0]!.bbox[0]).toBeCloseTo(-45, 3)
  // loft from a 20x20 square at z=0 to a 10x10 square at z=10: a frustum of a pyramid
  const loft = await vol([
    { id: 's1', name: 'Bottom', type: 'sketch', plane: 'XY', offset: 0, sketch: rectSketch(-10, -10, 10, 10) },
    { id: 's2', name: 'Top', type: 'sketch', plane: 'XY', offset: 10, sketch: rectSketch(-5, -5, 5, 5) },
    { id: 'lf', name: 'Loft', type: 'loft', sketches: ['s1', 's2'], ruled: true, mode: 'new' }])
  expect(loft.bodies[0]!.volume_mm3).toBeCloseTo((10 / 3) * (400 + 100 + 200), 0)
  // sweep a 4x4 square along a 50 mm straight path in X: a 4x4x50 bar
  const path = emptySketch(); path.points.push({ id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 0 }); path.geoms.push({ id: 'l', kind: 'line', p1: 'a', p2: 'b' })
  const sw = await vol([
    { id: 'pa', name: 'Path', type: 'sketch', plane: 'XY', offset: 0, sketch: path },
    { id: 'pr', name: 'Profile', type: 'sketch', plane: 'YZ', offset: 0, sketch: rectSketch(-2, -2, 2, 2) },
    { id: 'sw', name: 'Sweep', type: 'sweep', profile: 'pr', path: 'pa', mode: 'new' }])
  expect(sw.bodies[0]!.volume_mm3).toBeCloseTo(4 * 4 * 50, 0)
  // a sketch on the box's top face, padded up 5 mm
  const onFace = await vol([box(),
    { id: 'sf', name: 'On top', type: 'sketch', plane: 'custom', basis: { o: [20, 15, 20], x: [1, 0, 0], z: [0, 0, 1] }, offset: 0, sketch: rectSketch(-5, -5, 5, 5) },
    { id: 'pd', name: 'Boss', type: 'pad', sketch: 'sf', length: 5, mode: 'join', target: 'b' }])
  expect(onFace.bodies[0]!.volume_mm3).toBeCloseTo(24000 + 500, 0)
  expect(onFace.bodies[0]!.bbox[5]).toBeCloseTo(25, 3)
}, 60000)
