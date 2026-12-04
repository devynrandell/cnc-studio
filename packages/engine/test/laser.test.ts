import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildPart } from '../src/design'
import { parseGcode } from '../src/gcode'
import { laserPreview, laserTestGrid, planLaserDesign, planLaserPhoto, resolveLaserMaterial, LaserError } from '../src/laser'
import { Library, machinePreset } from '../src/library'
import { laserDryRunGcode } from '../src/machine'
import { newSpec } from '../src/templates'
import { setFont } from '../src/text'

beforeAll(() => { const b = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url)); setFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) })
const laser = { ...machinePreset('laser'), id: 'l1' }

function signDesign() {
  const lib = new Library()
  const b = buildPart(newSpec({ object_type: 'sign', shape: 'rect', width_mm: 150, length_mm: 60, thickness_mm: 6, text: 'HI', hanging_holes: true, hole_diameter_mm: 5, material: 'plywood' } as any), lib)
  const a = b.analysis
  return { outline: a.outline, holes: a.through_holes, engrave: a.pockets.map(([, r]) => r), thickness: 3 }
}

test('a sign on a 10 W diode: engrave, then holes, then the outline; laser-safe G-code', () => {
  const plan = planLaserDesign(signDesign(), laser, { material: 'plywood', project_name: 'Shop sign' })
  expect(plan.ok).toBe(true)
  expect(plan.ops.map(o => o.id)).toEqual(['engrave1', 'holes1', 'outline1'])
  expect(plan.ops[2]!.passes).toBe(2)                       // 3 mm ply at 1.5 mm per pass
  const g = plan.gcode
  expect(g).toContain('M4 S0'); expect(g).toContain('M8'); expect(g.trim().endsWith('M2')).toBe(true)
  const parsed = parseGcode(g, true)
  expect(parsed.unknown).toEqual([])
  for (const line of g.split('\n')) if (line.startsWith('G0')) expect(line).not.toMatch(/S[1-9]/)
  const iEngrave = g.indexOf('(Engrave the design)'), iHoles = g.indexOf('(Cut the holes)'), iOutline = g.indexOf('(Cut out the part)')
  expect(iEngrave).toBeLessThan(iHoles); expect(iHoles).toBeLessThan(iOutline)
  expect(plan.stock[0]).toBeCloseTo(154, 0)
  expect(plan.est_time_s).toBeGreaterThan(10)
  // the cut path sits half a kerf outside the part
  const xs = plan.segs.map(s => s.x1)
  expect(Math.max(...xs)).toBeCloseTo(152 + 0.05, 1)
  const pv = laserPreview(plan, laser)
  expect(pv.width).toBeGreaterThan(100)
})

test('overrides, skipping, and refusing dangerous or impossible jobs', () => {
  const plan = planLaserDesign(signDesign(), laser, { material: 'plywood', project_name: 'x', overrides: { outline1: { passes: 3, power_pct: 90 } }, skip_ops: ['engrave1'] })
  expect(plan.ops.find(o => o.id === 'outline1')!.passes).toBe(3)
  expect(plan.gcode).not.toContain('(Engrave the design)')
  expect(() => resolveLaserMaterial('PVC sheet')).toThrow('chlorine')
  expect(() => resolveLaserMaterial('aluminium')).toThrow(LaserError)
  const thick = planLaserDesign({ ...signDesign(), thickness: 25 }, laser, { material: 'hardwood', project_name: 'x' })
  expect(thick.ok).toBe(false)
  expect(thick.blocking[0]).toContain('too thick')
  const slate = planLaserDesign(signDesign(), laser, { material: 'slate', project_name: 'x' })
  expect(slate.ops.map(o => o.kind)).toEqual(['engrave'])
  expect(() => planLaserDesign(signDesign(), { ...laser, max_feed_mm_min: 6000 }, { material: 'plywood', project_name: 'x', overrides: { outline1: { feed: 99999 } } })).toThrow('Speed')
})

test('photo engraving: dithered rows, power only where dark, fits the bed', () => {
  const w = 120, h = 80, data = new Uint8Array(w * h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = Math.round((i / w) * 255)  // dark left -> white right
  for (const mode of ['dither', 'grayscale'] as const) {
    const plan = planLaserPhoto({ w, h, data }, laser, { material: 'hardwood', project_name: 'photo', width_mm: 60, line_interval_mm: 0.2, mode })
    expect(plan.ok).toBe(true)
    expect(parseGcode(plan.gcode, true).unknown).toEqual([])
    const burns = plan.segs
    const wt = (b: { x0: number; x1: number; s: number }) => Math.abs(b.x1 - b.x0) * b.s
    const avgX = burns.reduce((s, b) => s + (b.x0 + b.x1) / 2 * wt(b), 0) / burns.reduce((s, b) => s + wt(b), 0)
    expect(avgX).toBeLessThan(26)                       // most burning on the dark (left) side
    expect(plan.stock[1]).toBeCloseTo(44, 0)
  }
  expect(() => planLaserPhoto({ w, h, data }, laser, { material: 'hardwood', project_name: 'p', width_mm: 5000 })).toThrow('Width')
})

test('material test grid and the laser-off dry run', () => {
  const t = laserTestGrid(laser, 'plywood')
  expect(t.ok).toBe(true)
  expect((t.gcode.match(/\(\d+% at \d+ mm\/min\)/g) ?? []).length).toBe(25)
  const dry = laserDryRunGcode(t.gcode)
  expect(dry).not.toMatch(/S[1-9]/)
  expect(dry).not.toContain('M8')
})

test('Studio makes a laser job for a project when a laser is selected', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const l = await s.addMachine('laser')
  await s.selectMachine(l.id!)
  const p = await s.projectFromTemplate('coaster', { diameter_mm: 90, text: 'OK', thickness_mm: 6 })
  const res = await s.cam(p.id, { material: 'plywood' }) as any
  expect(res.ok).toBe(true)
  expect(res.laser.material).toBe('plywood')
  expect(res.programs[0].tool).toContain('Laser')
  const tp = await s.toolpath(res.toolpath_url) as any
  expect(tp).toBeTruthy()
  const t = await s.laserTest('cardboard') as any
  expect(t.ok).toBe(true)
  await expect(s.cam(p.id, { material: 'pvc' })).rejects.toThrow('chlorine')
  await s.selectMachine((await s.machines()).machines[0]!.id!)   // put the global part limits back
})
