import { expect, test } from 'bun:test'
import { parseGcode } from '../src/gcode'
import { DEFAULT_TOOLS, defaultMachine, type Tool } from '../src/library'
import { simulate } from '../src/sim'

const flat: Tool = { ...DEFAULT_TOOLS.find(t => t.kind === 'flat' && Math.abs(t.diameter - 6.35) < 0.01)!, stickout: 20 }
const run = (g: string, tool = flat, target?: Float32Array, stock: [number, number, number] = [60, 60, 19]) =>
  simulate([[parseGcode(`G21 G90\nM3 S18000\n${g}\nM5\nM30\n`), tool]], stock, 0.5, { machine: defaultMachine(), docs: [2], target: target ?? null })

test('a clean job has no problems', () => {
  const r = run('G0 Z5\nG0 X10 Y10\nG1 Z-1.5 F300\nG1 X40 F1000\nG0 Z5')
  expect(r.events).toEqual([])
})

test('finds fast moves through wood, overloads, plunges, holder hits, spoilboard and travel, with times', () => {
  const r = run([
    'G0 Z5', 'G0 X10 Y10', 'G1 Z-1.5 F300', 'G1 X40 F1000',   // fine
    'G0 X10 Y30',                                           // fast move through wood at Z-1.5
    'G0 Z5', 'G0 X20 Y45', 'G1 Z-6 F300',                   // plunges 6 mm (limit 2)
    'G1 X45 F800',                                          // full-width 6 mm deep: overload
    'G0 Z5'].join('\n'))
  const kinds = r.events!.map(e => e.kind)
  expect(kinds).toEqual(['rapid', 'plunge', 'overload'])
  const [a, b, c] = r.events!
  expect(a!.t).toBeLessThan(b!.t); expect(b!.t).toBeLessThan(c!.t)
  expect(a!.line).toBe(7); expect(b!.value).toBeCloseTo(6, 0); expect(c!.value).toBeGreaterThan(5)
  // short bit: collet reaches the wood cutting 12 mm deep in steps
  const short = { ...flat, stickout: 8 }
  const steps = Array.from({ length: 6 }, (_, k) => `G1 Z${-(k + 1) * 2} F300\nG1 X40 F800\nG1 X10`).join('\n')
  const h = run(`G0 Z5\nG0 X10 Y30\n${steps}\nG0 Z5`, short)
  expect(h.events!.map(e => e.kind)).toEqual(['holder'])
  expect(h.events![0]!.at[2]).toBeLessThanOrEqual(-8)
  // through the spoilboard and off the machine
  const sp = run('G0 Z5\nG0 X10 Y10\nG1 Z-2 F300\nG1 Z-4\nG1 Z-6\nG1 Z-8\nG1 Z-10\nG1 Z-12\nG1 Z-14\nG1 Z-16\nG1 Z-18\nG1 Z-20\nG0 Z5\nG0 X700', { ...flat, stickout: 30, flute_length: 30 })
  expect(sp.events!.map(e => e.kind)).toEqual(['spoilboard', 'travel'])
})

test('a gouge into the design is located and timed', () => {
  const nx = Math.trunc(60 / 0.5) + 2, ny = nx
  const target = new Float32Array(nx * ny).fill(0)                 // design: flat top everywhere
  const r = run('G0 Z5\nG0 X10 Y10\nG1 Z-1 F300\nG1 X30 F800\nG0 Z5', flat, target)
  expect(r.events!.map(e => e.kind)).toEqual(['gouge'])
  const g = r.events![0]!
  expect(g.value).toBeCloseTo(1, 1); expect(g.area_mm2!).toBeGreaterThan(100); expect([5, 6]).toContain(g.line)
  expect(g.severity).toBe('warn')
})
