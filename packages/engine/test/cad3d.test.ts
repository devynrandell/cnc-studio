import { beforeAll, expect, test } from 'bun:test'
import * as replicad from 'replicad'
import { deleteFeature, emptyDoc, liveBodies, validateDoc, Cad3DError, type Doc3D, type Feature } from '../src/cad3d/doc'
import { buildDoc, exportDoc, initKernel } from '../src/cad3d/kernel'
import { importModel, meshBounds } from '../src/printer'

beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  const factory = (await import(new URL('replicad_single.js', dir).pathname)).default
  await initKernel(replicad, factory, new URL('replicad_single.wasm', dir).pathname)
}, 60000)

const P = (at: [number, number, number] = [0, 0, 0], rot: [number, number, number] = [0, 0, 0]) => ({ at, rot })
function plate(): Doc3D {
  const f: Feature[] = [
    { id: 'b1', name: 'Plate', type: 'primitive', prim: { kind: 'box', size: [60, 40, 10] }, place: P() },
    { id: 'c1', name: 'Hole', type: 'primitive', prim: { kind: 'cylinder', r: 8, h: 30 }, place: P([30, 20, -10]) },
    { id: 'k1', name: 'Cut hole', type: 'boolean', op: 'cut', target: 'b1', tools: ['c1'] },
    { id: 'n1', name: 'Knob', type: 'primitive', prim: { kind: 'cone', r1: 10, r2: 4, h: 15 }, place: P([0, 0, 10], [0, 0, 45]) },
    { id: 't1', name: 'Tube', type: 'primitive', prim: { kind: 'tube', r: 10, wall: 2, h: 20 }, place: P([100, 0, 0]) },
  ]
  return { ...emptyDoc(), features: f }
}

test('validation and dependency handling', () => {
  const d = plate()
  expect(liveBodies(d)).toEqual(['b1', 'n1', 't1'])
  expect(() => validateDoc({ ...d, features: [...d.features, { id: 'x', name: 'bad', type: 'boolean', op: 'cut', target: 'b1', tools: ['c1'] }] })).toThrow('no longer exists')
  expect(() => validateDoc({ ...d, features: [{ ...d.features[0]!, prim: { kind: 'box', size: [0, 1, 1] } } as Feature] })).toThrow(Cad3DError)
  expect(deleteFeature(d, 'c1').features.map(f => f.id)).toEqual(['b1', 'n1', 't1'])   // the cut goes too
})

test('builds solids: the hole takes volume out; cone and tube are right', async () => {
  const r = await buildDoc(plate())
  expect(r.errors).toEqual([])
  const by = Object.fromEntries(r.bodies.map(b => [b.id, b]))
  expect(by.b1!.volume_mm3).toBeCloseTo(60 * 40 * 10 - Math.PI * 64 * 10, 0)
  expect(by.n1!.volume_mm3).toBeCloseTo((Math.PI * 15 / 3) * (100 + 40 + 16), 0)
  expect(by.t1!.volume_mm3).toBeCloseTo(Math.PI * (100 - 64) * 20, 0)
  expect(by.t1!.bbox[0]).toBeCloseTo(90, 3)
  expect(by.b1!.triangles.length).toBeGreaterThan(30)
  expect(by.b1!.edges.length).toBeGreaterThan(20)
})

test('STEP and STL round trip, a failing feature does not stop the rest', async () => {
  const step = await exportDoc(plate(), 'step', ['b1'])
  expect(new TextDecoder().decode(step.slice(0, 20))).toContain('ISO-10303')
  const b64 = Buffer.from(step).toString('base64')
  const d2: Doc3D = { ...emptyDoc(), features: [{ id: 'i1', name: 'plate.step', type: 'import', format: 'step', filename: 'plate.step', data: b64, place: P([0, 0, 5]) }] }
  const r = await buildDoc(d2)
  expect(r.bodies[0]!.volume_mm3).toBeCloseTo(60 * 40 * 10 - Math.PI * 64 * 10, 0)
  expect(r.bodies[0]!.bbox[2]).toBeCloseTo(5, 3)
  const stl = await exportDoc(plate(), 'stl')
  const mesh = importModel(stl, 'x.stl')
  const b = meshBounds(mesh)
  expect(b[3] - b[0]).toBeCloseTo(120, 0)            // plate starts at x=-10 (cone) … tube ends at 110
  const bad: Doc3D = { ...emptyDoc(), features: [...plate().features, { id: 'i2', name: 'junk.step', type: 'import', format: 'step', filename: 'junk.step', data: btoa('not a step file'), place: P() }] }
  const rb = await buildDoc(bad)
  expect(rb.errors.length).toBe(1)
  expect(rb.errors[0]!.message).toContain('junk.step')
  expect(rb.bodies.length).toBe(3)
}, 60000)

test('Studio stores 3D CAD parts', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const p = await s.createCad3d('Bracket') as any
  expect(p.cad3d.features).toEqual([])
  await s.saveCad3d(p.id, plate())
  const back = await s.project(p.id) as any
  expect(back.cad3d.features.length).toBe(5)
  await expect(s.saveCad3d(p.id, { version: 2 } as any)).rejects.toThrow('not a CNC Studio 3D')
  const copy = await s.duplicateProject(p.id) as any
  expect(copy.cad3d.features.length).toBe(5)
  const list = await s.projects() as any[]
  expect(list.some(x => x.object_type === 'cad3d')).toBe(true)
})
