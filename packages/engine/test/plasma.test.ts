import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildPart } from '../src/design'
import { parseGcode } from '../src/gcode'
import { Region, ringArea } from '../src/geom'
import { Library, machinePreset } from '../src/library'
import { plasmaDryRunGcode, plasmaPreview, plasmaRecipe, planPlasma, resolvePlasmaMaterial, PlasmaError } from '../src/plasma'
import { newSpec } from '../src/templates'
import { setFont } from '../src/text'

beforeAll(() => { const b = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url)); setFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) })
const table = { ...machinePreset('plasma'), id: 't1' }

/** 100 x 60 plate, a 20 mm hole, a 3 mm hole */
const plate = (T = 3) => ({
  outline: Region.rect(0, 0, 100, 60), holes: [Region.circle(30, 30, 10, 64), Region.circle(70, 30, 1.5, 32)], engrave: [] as Region[], thickness: T,
})

test('cut chart: thicker is slower, more amps is faster', () => {
  const ms = resolvePlasmaMaterial('mild steel')
  const r3 = plasmaRecipe(ms, table, 3), r10 = plasmaRecipe(ms, table, 10)
  expect(r3.feed).toBe(3800)
  expect(r10.feed).toBeLessThan(r3.feed)
  expect(r10.pierce_delay_s).toBeGreaterThan(r3.pierce_delay_s)
  const big = plasmaRecipe(ms, { ...table, plasma: { ...table.plasma!, amps: 85 } }, 10)
  expect(big.feed).toBeGreaterThan(r10.feed)
  expect(() => resolvePlasmaMaterial('plywood')).toThrow('only cuts metal')
})

test('a plate: holes first, outline last, kerf offsets, directions, lead-ins, safe G-code', () => {
  const p = planPlasma(plate(3), table, { material: 'mild_steel', project_name: 'Plate', thickness_mm: 3 })
  expect(p.ok).toBe(true)
  expect(p.pierces).toBe(2)                                       // the 3 mm hole in 3 mm plate is left out (drill it)
  expect(p.small_holes.skipped).toBe(1)
  const g = p.gcode
  expect(parseGcode(g, 'plasma').unknown).toEqual([])
  expect((g.match(/^M3 /gm) ?? []).length).toBe(2)
  expect((g.match(/^G4 P/gm) ?? []).length).toBe(2)
  for (const l of g.split('\n')) if (l.startsWith('G0 X')) expect(g.split('\n')[g.split('\n').indexOf(l) - 1]).not.toMatch(/^M3/)
  // the outline is cut half a kerf outside the plate: 100 + kerf wide
  const cuts = []
  for (let i = 0; i < p.segs.length; i += 5) if (p.segs[i + 4] === 1) cuts.push(p.segs.slice(i, i + 5))
  const xs = cuts.flatMap(c => [c[0]!, c[2]!])
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100 + p.recipe.kerf_mm, 1)
  // the hole's cut path is half a kerf inside it
  const holeCut = cuts.filter(c => Math.hypot(c[0]! - (30 + 10 + p.recipe.kerf_mm / 2), 0) < 30)
  expect(holeCut.length).toBeGreaterThan(10)
  // outline cut clockwise, hole counter-clockwise
  const lines = g.split('\n')
  const blocks = g.split('M3 S1000').slice(1).map(b => b.split('M5')[0]!)
  const ringOf = (b: string) => [...b.matchAll(/^G1 X([-\d.]+) Y([-\d.]+) F/gm)].map(m => [+m[1]!, +m[2]!] as [number, number])
  expect(ringArea(ringOf(blocks[0]!))).toBeGreaterThan(0)   // hole: CCW
  expect(ringArea(ringOf(blocks[1]!))).toBeLessThan(0)      // outline: CW
  void lines
  expect(plasmaPreview(p).width).toBeGreaterThan(100)
  const dry = plasmaDryRunGcode(g)
  expect(dry).not.toMatch(/^M3/m)
})

test('copies are nested on the sheet; too thick / too big are blocked', () => {
  const p = planPlasma(plate(3), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 3, copies: 12 })
  expect(p.pierces).toBe(24)
  expect(p.ok).toBe(true)
  expect(p.sheet_mm[0]).toBeLessThanOrEqual(1220)
  const many = planPlasma(plate(3), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 3, copies: 200 })
  expect(many.ok).toBe(false)
  const thick = planPlasma(plate(30), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 30 })
  expect(thick.ok).toBe(false)
  const edge = planPlasma(plate(16), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 16 })
  expect(edge.checks.find(c => c.id === 'plasma_thickness')!.status).toBe('warn')
  const galv = planPlasma(plate(2), table, { material: 'galvanized', project_name: 'x', thickness_mm: 2 })
  expect(galv.warnings.join(' ')).toContain('zinc')
  expect(() => planPlasma(plate(3), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 3, overrides: { feed: 99999 } })).toThrow(PlasmaError)
  const touch = planPlasma(plate(3), table, { material: 'mild_steel', project_name: 'x', thickness_mm: 3, touch_off: true, switch_offset_mm: 1.2 })
  expect(touch.gcode).toContain('G38.2')
  expect(parseGcode(touch.gcode, 'plasma').unknown).toEqual([])
})

test('a sign with text: letters cut through, the middle of an O drops out', () => {
  const lib = new Library()
  const b = buildPart(newSpec({ object_type: 'sign', shape: 'rect', width_mm: 200, length_mm: 80, thickness_mm: 6, text: 'OK', material: 'hardwood' } as any), lib)
  const a = b.analysis
  const p = planPlasma({ outline: a.outline, holes: a.through_holes, engrave: a.pockets.map(([, r]) => r), thickness: 3 }, table, { material: 'mild_steel', project_name: 'sign', thickness_mm: 3 })
  expect(p.ok).toBe(true)
  expect(p.warnings.join(' ')).toContain('fall out')
  expect(p.pierces).toBe(3)                                     // O, K, outline
})

test('Studio makes a plasma job when a plasma table is selected', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const t = await s.addMachine('plasma')
  await s.selectMachine(t.id!)
  const p = await s.projectFromTemplate('coaster', { diameter_mm: 90, thickness_mm: 6 })
  const res = await s.cam(p.id, { material: 'mild_steel', copies: 4 } as any) as any
  expect(res.ok).toBe(true)
  expect(res.plasma.copies).toBe(4)
  expect(res.programs[0].tool).toContain('Plasma')
  expect(await s.toolpath(res.toolpath_url)).toBeTruthy()
  await expect(s.cam(p.id, { material: 'hardwood' })).rejects.toThrow('metal')
  await s.selectMachine((await s.machines()).machines[0]!.id!)
})
