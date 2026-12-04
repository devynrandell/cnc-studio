import { beforeAll, expect, test } from 'bun:test'
import * as replicad from 'replicad'
import { GcsWrapper, init_planegcs_module } from '@salusoft89/planegcs'
import { emptyDoc, liveBodies, deleteFeature, type Doc3D, type Feature } from '../src/cad3d/doc'
import { buildDoc, initKernel } from '../src/cad3d/kernel'
import { emptySketch, sketchProfiles, solveSketch, validateSketch, type Gcs, type Sketch } from '../src/cad3d/sketch'

let gcs: Gcs
beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  await initKernel(replicad, (await import(new URL('replicad_single.js', dir).pathname)).default, new URL('replicad_single.wasm', dir).pathname)
  const mod = await init_planegcs_module({ locateFile: () => new URL('../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm', import.meta.url).pathname })
  gcs = new GcsWrapper(new (mod as any).GcsSystem()) as unknown as Gcs
}, 60000)

/** A rough 60 x 40 rectangle (corner on the origin) with a 10 mm radius hole near its middle, dimensioned. */
function plate(): Sketch {
  const s = emptySketch()
  s.points.push({ id: 'a', x: 0.5, y: -0.3 }, { id: 'b', x: 57, y: 2 }, { id: 'c', x: 61, y: 38 }, { id: 'd', x: 1, y: 43 }, { id: 'm', x: 28, y: 21 })
  s.geoms.push({ id: 'l1', kind: 'line', p1: 'a', p2: 'b' }, { id: 'l2', kind: 'line', p1: 'b', p2: 'c' }, { id: 'l3', kind: 'line', p1: 'c', p2: 'd' }, { id: 'l4', kind: 'line', p1: 'd', p2: 'a' },
    { id: 'h', kind: 'circle', c: 'm', r: 8 })
  s.cons.push({ id: 'k0', type: 'coincident', refs: ['a', 'O'] }, { id: 'k1', type: 'horizontal', refs: ['l1'] }, { id: 'k2', type: 'horizontal', refs: ['l3'] },
    { id: 'k3', type: 'vertical', refs: ['l2'] }, { id: 'k4', type: 'vertical', refs: ['l4'] }, { id: 'k5', type: 'distance', refs: ['l1'], value: 60 },
    { id: 'k6', type: 'distance', refs: ['l2'], value: 40 }, { id: 'k7', type: 'radius', refs: ['h'], value: 10 },
    { id: 'k8', type: 'distance_x', refs: ['a', 'm'], value: 30 }, { id: 'k9', type: 'distance_y', refs: ['a', 'm'], value: 20 })
  return s
}

test('FreeCAD solver: dimensions drive the sketch; fully constrained; conflicts named; drag', () => {
  const r = solveSketch(gcs, plate())
  expect(r.ok).toBe(true)
  expect(r.dof).toBe(0)
  const P = Object.fromEntries(r.sketch.points.map(p => [p.id, p]))
  expect(P.c!.x).toBeCloseTo(60, 6); expect(P.c!.y).toBeCloseTo(40, 6); expect(P.a!.x).toBeCloseTo(0, 6)
  expect(P.m!.x).toBeCloseTo(30, 6)
  expect((r.sketch.geoms.find(g => g.id === 'h') as any).r).toBeCloseTo(10, 6)
  const bad = plate(); bad.cons.push({ id: 'kx', type: 'distance', refs: ['a', 'c'], value: 5 })
  const rb = solveSketch(gcs, bad)
  expect(rb.ok).toBe(false)
  expect(rb.conflicting).toContain('kx')
  // under-constrained: drop the height, then drag the top corner
  const free = plate(); free.cons = free.cons.filter(c => c.id !== 'k6')
  const rf = solveSketch(gcs, free, { id: 'c', x: 60, y: 55 })
  expect(rf.dof).toBeGreaterThan(0)
  expect(rf.sketch.points.find(p => p.id === 'c')!.y).toBeCloseTo(55, 3)
  expect(rf.sketch.points.find(p => p.id === 'd')!.y).toBeCloseTo(55, 3)    // the top edge stays horizontal
  expect(() => validateSketch({ ...plate(), cons: [{ id: 'z', type: 'radius', refs: ['l1'], value: 3 }] })).toThrow('circle or arc')
})

test('profiles: outline with a hole; an open outline is explained', () => {
  const s = solveSketch(gcs, plate()).sketch
  const pr = sketchProfiles(s)
  expect(pr.length).toBe(1); expect(pr[0]!.holes.length).toBe(1)
  const open = { ...s, geoms: s.geoms.filter(g => g.id !== 'l3') }
  expect(() => sketchProfiles(open)).toThrow("isn't closed")
})

test('pad, pocket, revolve (part and full) with the right volumes', async () => {
  const sk = solveSketch(gcs, plate()).sketch
  const sq = emptySketch()       // 10 x 10 square centred on (30, 20)
  sq.points.push({ id: 'p1', x: 25, y: 15 }, { id: 'p2', x: 35, y: 15 }, { id: 'p3', x: 35, y: 25 }, { id: 'p4', x: 25, y: 25 })
  sq.geoms.push({ id: 's1', kind: 'line', p1: 'p1', p2: 'p2' }, { id: 's2', kind: 'line', p1: 'p2', p2: 'p3' }, { id: 's3', kind: 'line', p1: 'p3', p2: 'p4' }, { id: 's4', kind: 'line', p1: 'p4', p2: 'p1' })
  // a 20 x 10 rectangle 10..30 from the Y axis, in the XZ plane, revolved about the sketch's vertical axis -> a ring
  const ring = emptySketch()
  ring.points.push({ id: 'r1', x: 10, y: 0 }, { id: 'r2', x: 30, y: 0 }, { id: 'r3', x: 30, y: 10 }, { id: 'r4', x: 10, y: 10 })
  ring.geoms.push({ id: 'q1', kind: 'line', p1: 'r1', p2: 'r2' }, { id: 'q2', kind: 'line', p1: 'r2', p2: 'r3' }, { id: 'q3', kind: 'line', p1: 'r3', p2: 'r4' }, { id: 'q4', kind: 'line', p1: 'r4', p2: 'r1' })
  const f: Feature[] = [
    { id: 'sk1', name: 'Plate sketch', type: 'sketch', plane: 'XY', offset: 0, sketch: sk },
    { id: 'pad1', name: 'Plate', type: 'pad', sketch: 'sk1', length: 8, mode: 'new' },
    { id: 'sk2', name: 'Boss sketch', type: 'sketch', plane: 'XY', offset: 8, sketch: { ...sk, geoms: sk.geoms.filter(g => g.id === 'h'), cons: sk.cons.filter(c => ['k7', 'k8', 'k9'].includes(c.id)) } },
    { id: 'pad2', name: 'Boss', type: 'pad', sketch: 'sk2', length: 5, mode: 'join', target: 'pad1' },
    { id: 'sk3', name: 'Square', type: 'sketch', plane: 'XY', offset: 13, sketch: sq },
    { id: 'pk1', name: 'Square pocket', type: 'pocket', sketch: 'sk3', depth: 3, target: 'pad1' },
    { id: 'sk4', name: 'Ring profile', type: 'sketch', plane: 'XZ', offset: 0, sketch: ring },
    { id: 'rv1', name: 'Ring', type: 'revolve', sketch: 'sk4', axis: 'v', angle: 360, mode: 'new' },
    { id: 'rv2', name: 'Half ring', type: 'revolve', sketch: 'sk4', axis: 'v', angle: 180, mode: 'new' },
  ]
  const doc: Doc3D = { ...emptyDoc(), features: f }
  expect(liveBodies(doc)).toEqual(['pad1', 'rv1', 'rv2'])
  const r = await buildDoc(doc)
  expect(r.errors).toEqual([])
  const by = Object.fromEntries(r.bodies.map(b => [b.id, b]))
  // plate with hole (60*40 - pi*100)*8, the boss fills the hole and stands 5 mm (pi*100*5), minus the 10x10x3 pocket in the boss top
  const plateV = (2400 - Math.PI * 100) * 8, bossV = Math.PI * 100 * 5
  expect(by.pad1!.volume_mm3).toBeCloseTo(plateV + bossV - 300, 0)
  const ringV = Math.PI * (30 * 30 - 10 * 10) * 10
  expect(by.rv1!.volume_mm3).toBeCloseTo(ringV, 0)
  expect(by.rv2!.volume_mm3).toBeCloseTo(ringV / 2, 0)
  expect(r.sketches.length).toBe(4)
  expect(r.sketches[0]!.lines.length).toBeGreaterThan(20)
  // deleting the plate sketch removes everything built on it
  expect(deleteFeature(doc, 'sk1').features.map(x => x.id)).toEqual(['sk2', 'sk3', 'sk4', 'rv1', 'rv2'])
}, 60000)
