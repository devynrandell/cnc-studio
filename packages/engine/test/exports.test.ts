import { expect, test } from 'bun:test'
import { compileModel } from '../src/cad'
import { chamferedLayers, partTriangles } from '../src/exports'

const volume = (tris: number[][]) => tris.reduce((s, t) => s + (t[0]! * (t[4]! * t[8]! - t[5]! * t[7]!) - t[1]! * (t[3]! * t[8]! - t[5]! * t[6]!) + t[2]! * (t[3]! * t[7]! - t[4]! * t[6]!)) / 6, 0)

test('a chamfer shows in the 3D model as the bevel the V-bit cuts', () => {
  const base = { version: 1, material: 'hardwood', features: [{ id: 'b', type: 'extrude', shapes: [{ shape: 'rect', x: 0, y: 0, w: 200, h: 100, r: 0 }], height: 19 }] } as any
  const plain = compileModel(base)
  const ch = compileModel({ ...base, features: [...base.features, { id: 'c', type: 'chamfer', size: 3, bit_angle: 90 }] })
  expect(chamferedLayers(plain.part)).toBe(plain.part.layers)
  const layers = chamferedLayers(ch.part)
  expect(layers.length).toBeGreaterThan(6)
  expect(Math.min(...layers.map(l => l.z))).toBeCloseTo(16 + 3 / 12, 2)  // the outermost step sits near the bottom of the bevel
  // a 45° chamfer of 3 mm removes ~ perimeter * 3 * 3 / 2 = 600 * 4.5 = 2700 mm³ (steps leave a little more)
  const removed = volume(partTriangles(plain.part)) - volume(partTriangles(ch.part))
  expect(removed).toBeGreaterThan(2700 * 0.85)
  expect(removed).toBeLessThan(2700 * 1.05)
})
