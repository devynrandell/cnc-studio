import { beforeAll, expect, test } from 'bun:test'
import * as replicad from 'replicad'
import { emptyDoc, deleteFeature, type Doc3D, type Feature, type Vec3 } from '../src/cad3d/doc'
import { billOfMaterials, bomCsv } from '../src/cad3d/assembly'
import { composeSheet, DEFAULT_DRAWING } from '../src/cad3d/drawing'
import { buildDoc, initKernel, projectDoc } from '../src/cad3d/kernel'

beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  await initKernel(replicad, (await import(new URL('replicad_single.js', dir).pathname)).default, new URL('replicad_single.wasm', dir).pathname)
}, 60000)
const P = (at: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0]) => ({ at, rot })
// two parts in their own projects: a base plate with a hole, and a pin (r 5, h 30)
const base: Doc3D = { ...emptyDoc(), drawing: { ...DEFAULT_DRAWING, material: 'Steel' }, features: [
  { id: 'b', name: 'Plate', type: 'primitive', prim: { kind: 'box', size: [60, 40, 10] }, place: P() },
  { id: 'h', name: 'H', type: 'primitive', prim: { kind: 'cylinder', r: 5, h: 30 }, place: P([30, 20, -5]) },
  { id: 'k', name: 'Hole', type: 'boolean', op: 'cut', target: 'b', tools: ['h'] }] }
const pin: Doc3D = { ...emptyDoc(), features: [{ id: 'p', name: 'Pin', type: 'primitive', prim: { kind: 'cylinder', r: 5, h: 30 }, place: P() }] }
const refs = { base, pin }

test('components, a joint that puts the pin in the hole, BOM, explode', async () => {
  const f: Feature[] = [
    { id: 'c1', name: 'Base', type: 'component', source: 'base', source_name: 'Base plate', place: P() },
    { id: 'c2', name: 'Pin 1', type: 'component', source: 'pin', source_name: 'Pin', place: P([200, 0, 0], [90, 0, 0]) },
    { id: 'c3', name: 'Pin 2', type: 'component', source: 'pin', source_name: 'Pin', place: P([300, 0, 0]) },
  ]
  // pick like the 3D view does: the plate's top hole rim, and the rim at the pin's base
  const before = await buildDoc({ ...emptyDoc(), features: f }, 'draft', refs)
  const rimTop = before.bodies.find(b => b.id === 'c1')!.edgeList.find(e => Math.abs(e.p[2] - 10) < 1e-6 && Math.abs(Math.hypot(e.p[0] - 30, e.p[1] - 20) - 5) < 1e-6)!
  const pinBase = before.bodies.find(b => b.id === 'c2')!.edgeList.find(e => Math.abs(Math.hypot(e.p[0] - 200, e.p[1], e.p[2]) - 5) < 1e-6)!
  expect(rimTop && pinBase).toBeTruthy()
  // pin base rim onto the hole's top rim, then pushed 10 mm down into the hole (the axis points out of the plate)
  f.push({ id: 'j1', name: 'Pin in hole', type: 'joint', kind: 'revolute', parent: 'c1', child: 'c2', pc: { p: rimTop.p }, cc: { p: pinBase.p }, offset: -10, angle: 30 })
  const doc: Doc3D = { ...emptyDoc(), features: f }
  const r = await buildDoc(doc, 'draft', refs)
  expect(r.errors).toEqual([])
  const by = Object.fromEntries(r.bodies.map(b => [b.id, b]))
  expect(by.c1!.volume_mm3).toBeCloseTo(24000 - Math.PI * 25 * 10, 0)
  // the pin now stands in the hole: centred on (30, 20), from z = 0 to 30
  const pb = by.c2!.bbox
  expect((pb[0] + pb[3]) / 2).toBeCloseTo(30, 3); expect((pb[1] + pb[4]) / 2).toBeCloseTo(20, 3)
  // rims point out of their parts, so the pin stands on the plate and the -10 offset pushes it down through the hole
  expect(pb[2]).toBeCloseTo(0, 3); expect(pb[5]).toBeCloseTo(30, 3); expect(pb[3] - pb[0]).toBeCloseTo(10, 3)
  const bom = billOfMaterials(doc, r.bodies, refs)
  expect(bom.map(x => [x.name, x.qty])).toEqual([['Base plate', 1], ['Pin', 2]])
  expect(bom[0]!.material).toBe('Steel')
  expect(bom[1]!.size).toEqual([30, 10, 10])
  expect(bomCsv(bom).split('\n')[2]).toBe('2,Pin,2,30,10,10,2.36,')
  const ex = await buildDoc({ ...doc, explode: 1 }, 'draft', refs)
  expect(Math.abs(ex.bodies.find(b => b.id === 'c2')!.bbox[0] - pb[0]) + Math.abs(ex.bodies.find(b => b.id === 'c2')!.bbox[2] - pb[2])).toBeGreaterThan(5)
  const sheet = composeSheet(await projectDoc(doc, undefined, refs), { ...DEFAULT_DRAWING, bom: true }, new Date(), bom)
  expect(sheet.texts.map(t => t.text)).toEqual(expect.arrayContaining(['PART', 'Base plate', 'Pin', '2']))
  // missing part, loops, deleting a component removes its joint
  const missing = await buildDoc(doc, 'draft', { pin })
  expect(missing.errors[0]!.message).toContain("couldn't be loaded")
  const loop = await buildDoc({ ...emptyDoc(), features: [{ id: 'x', name: 'Me', type: 'component', source: 'self', source_name: 'Self', place: P() }] }, 'draft',
    { self: { ...emptyDoc(), features: [{ id: 'y', name: 'Me again', type: 'component', source: 'self', source_name: 'Self', place: P() }] } })
  expect(loop.errors[0]!.message).toContain('loop')
  expect(deleteFeature(doc, 'c2').features.map(x => x.id)).toEqual(['c1', 'c3'])
}, 60000)
