import { expect, test } from 'bun:test'
import { Removal } from './removal'
const flat = { kind: 'flat', diameter: 6 }
test('slot volume, partial playback, rewind', () => {
  // plunge to -2 at (10,10) then slot to (40,10): volume ≈ 30*6*2 + π*9*2
  const prog = { points: [[10, 10, 5], [10, 10, -2], [40, 10, -2], [40, 10, 5]], kinds: [0, 2, 1, 0], times: [0, 1, 4, 5], duration_s: 5, bit: flat }
  const r = new Removal([50, 20, 10], [prog])
  r.seek(5)
  const want = 30 * 6 * 2 + Math.PI * 9 * 2
  expect(Math.abs(r.removed() - want) / want).toBeLessThan(0.04)
  r.seek(2.5)                                      // rewind: half the slot
  const half = 15 * 6 * 2 + Math.PI * 9 * 2
  expect(Math.abs(r.removed() - half) / half).toBeLessThan(0.05)
  r.seek(4); expect(Math.abs(r.removed() - want) / want).toBeLessThan(0.04)
  const [, x, , z] = r.toolAt(2.5); expect(x).toBeCloseTo(25, 5); expect(z).toBeCloseTo(-2, 5)
  // ball: groove depth 3 along x, cross-section half circle of r=3: area π·9/2
  const ball = new Removal([50, 20, 10], [{ points: [[5, 10, 0], [45, 10, 0]].map(([x, y]) => [x!, y!, -3]), kinds: [0, 1], times: [0, 1], duration_s: 1, bit: { kind: 'ball', diameter: 6 } }])
  ball.cut([5, 10, -3], [45, 10, -3], { kind: 'ball', diameter: 6 })
  const g = 40 * (Math.PI * 9) / 2
  expect(Math.abs(ball.removed() - g) / g).toBeLessThan(0.12)
  // two programs back to back
  const two = new Removal([50, 20, 10], [prog, { ...prog, points: prog.points.map(p => [p[0]!, p[1]! + 5, p[2]!]) }])
  two.seek(7.5)
  expect(two.toolAt(7.5)[0]).toBe(1)
  expect(Math.abs(two.removed() - (want + half)) / (want + half)).toBeLessThan(0.06)
})
