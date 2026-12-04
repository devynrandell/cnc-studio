import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildPart } from '../src/design'
import { partStl, chamferedLayers } from '../src/exports'
import { Library, machinePreset } from '../src/library'
import { bedCentre, importModel, layerSlicer, meshBounds, parseObj, parseStl, placeMesh, planPrint, printMesh, printPreview, printToolpath, sliceMesh, PrintError } from '../src/printer'
import { newSpec } from '../src/templates'
import { setFont } from '../src/text'

beforeAll(() => { const b = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url)); setFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) })
const printer = { ...machinePreset('printer'), id: 'p1' }

/** axis-aligned box as triangles (outward winding) */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number[] {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
  return f.flatMap(t => t.flatMap(i => v[i]!))
}
const parsedNums = (g: string, axis: string) => [...g.matchAll(new RegExp(`^G[01] .*${axis}(-?[\\d.]+)`, 'gm'))].map(m => +m[1]!)

test('a 20 mm cube: layers, walls, skins, infill and sane G-code', () => {
  const mesh = placeMesh(Float32Array.from(box(0, 0, 0, 20, 20, 20)), ...bedCentre(printer))
  const s = sliceMesh(mesh, 10)
  expect(s.area).toBeCloseTo(400, 0)
  const plan = printMesh(mesh, printer, { filament: 'pla', project_name: 'cube' })
  expect(plan.ok).toBe(true)
  expect(plan.layers).toBe(100)
  expect(plan.size_mm[2]).toBeCloseTo(20, 1)
  expect(plan.size_mm[0]).toBeGreaterThan(20)                // the skirt sits outside the cube
  const g = plan.gcode
  for (const c of ['M140 S60', 'M104 S205', 'M190 S60', 'M109 S205', 'G28', 'M83', ';LAYER:99', 'M106 S255', 'M104 S0']) expect(g).toContain(c)
  const xs = parsedNums(g, 'X')
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(0); expect(Math.max(...xs)).toBeLessThanOrEqual(220)
  // E per mm of a 0.45 x 0.2 line of 1.75 mm filament ~ 0.0334
  const ex = [...g.matchAll(/^G1 X([\d.]+) Y([\d.]+) E([\d.]+)/gm)]
  expect(ex.length).toBeGreaterThan(1000)
  expect(plan.filament_g).toBeGreaterThan(2); expect(plan.filament_g).toBeLessThan(6)   // ~15% infill 20 mm cube is about 3-4 g
  expect(plan.est_time_s).toBeGreaterThan(600); expect(plan.est_time_s).toBeLessThan(3600)
  const tp = printToolpath(plan, printer)
  expect(tp.programs[0]!.points.length).toBeGreaterThan(100)
  const pv = printPreview(plan)
  expect(pv.width).toBeGreaterThan(100)
})

test('overhangs: warns without supports, prints supports when asked', () => {
  // a T: post 10x10x10 with a 40x10x4 slab on top
  const t = Float32Array.from([...box(15, 0, 0, 25, 10, 10), ...box(0, 0, 10, 40, 10, 14)])
  const mesh = placeMesh(t, 110, 110)
  const bare = printMesh(mesh, printer, { project_name: 't' })
  expect(bare.overhang_mm2).toBeGreaterThan(100)
  expect(bare.checks.find(c => c.id === 'print_overhang')!.status).toBe('warn')
  const sup = printMesh(mesh, printer, { project_name: 't', supports: true })
  expect(sup.checks.find(c => c.id === 'print_overhang')!.status).toBe('pass')
  expect(sup.filament_g).toBeGreaterThan(bare.filament_g)
})

test('binary STL and OBJ round-trip; refusals', () => {
  const lib = new Library()
  const built = buildPart(newSpec({ object_type: 'coaster', shape: 'round', diameter_mm: 90, thickness_mm: 8, text: 'HI', material: 'hardwood' } as any), lib)
  const stl = new Uint8Array(partStl(built.design.part))
  const m = importModel(stl, 'coaster.stl')
  const b = meshBounds(m)
  expect(b[3] - b[0]).toBeCloseTo(90, 0)
  expect(parseStl(new TextEncoder().encode('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid')).length).toBe(9)
  expect(parseObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n').length).toBe(18)
  expect(() => importModel(new Uint8Array(10), 'x.step')).toThrow(PrintError)
  const big = placeMesh(Float32Array.from(box(0, 0, 0, 300, 20, 20)), 110, 110)
  const p = printMesh(big, printer, { project_name: 'big' })
  expect(p.ok).toBe(false)
  expect(p.blocking[0]).toContain('bigger than')
  expect(() => printMesh(big, printer, { layer_height_mm: 0.5 })).toThrow('Layer height')
  expect(() => printMesh(big, { ...machinePreset('router') }, {})).toThrow('not a 3D printer')
  const hot = printMesh(placeMesh(Float32Array.from(box(0, 0, 0, 10, 10, 2)), 110, 110), { ...printer, printer: { ...printer.printer!, hotend_max_c: 240 } }, { filament: 'nylon' })
  expect(hot.ok).toBe(false)
})

test('an app design prints straight from its layers (same as from its mesh)', () => {
  const lib = new Library()
  const built = buildPart(newSpec({ object_type: 'coaster', shape: 'round', diameter_mm: 80, thickness_mm: 6, text: 'A', material: 'hardwood' } as any), lib)
  const [x0, y0, x1, y1] = built.design.part.bounds
  const H = Math.max(...built.design.part.layers.map(l => l.z))
  const plan = planPrint(layerSlicer(chamferedLayers(built.design.part), 110 - (x0 + x1) / 2, 110 - (y0 + y1) / 2), H, printer, { project_name: 'coaster' })
  expect(plan.ok).toBe(true)
  expect(plan.layers).toBe(30)
  const viaMesh = printMesh(placeMesh(importModel(new Uint8Array(partStl(built.design.part)), 'c.stl'), 110, 110), printer, { project_name: 'coaster' })
  expect(Math.abs(viaMesh.filament_g - plan.filament_g) / plan.filament_g).toBeLessThan(0.08)
})

test('Studio: print a project, print an uploaded STL, view it, send it to Klipper', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const { sendToMoonraker } = await import('../src/machine/klipper')
  const s = new Studio(new MemoryStore())
  const pm = await s.addMachine('printer')
  await s.selectMachine(pm.id!)
  const p = await s.projectFromTemplate('coaster', { diameter_mm: 80, thickness_mm: 6 })
  const res = await s.cam(p.id, { filament: 'petg', quality: 'draft', infill_pct: 20 } as any) as any
  expect(res.ok).toBe(true)
  expect(res.printer.settings.filament).toBe('petg')
  expect(res.printer.settings.layer_height_mm).toBe(0.28)
  expect(res.programs[0].file).toMatch(/\.gcode$/)
  const tp = await s.toolpath(res.toolpath_url) as any
  expect(tp.programs[0].points.length).toBeGreaterThan(50)
  const stl = new Uint8Array(new ArrayBuffer(84 + 12 * 50))
  const tris = box(0, 0, 0, 1, 1, 0.5)          // inches -> 25.4 x 25.4 x 12.7 mm
  new DataView(stl.buffer).setUint32(80, 12, true)
  for (let i = 0; i < 12; i++) for (let k = 0; k < 9; k++) new DataView(stl.buffer).setFloat32(84 + i * 50 + 12 + k * 4, tris[i * 9 + k]!, true)
  const f = await s.printFile(stl, 'block.stl', { unit: 'in' }) as any
  expect(f.ok).toBe(true)
  expect(f.printer.size_mm[2]).toBeCloseTo(12.6, 0)
  await expect(s.printFile(new Uint8Array(5), 'x.3mf')).rejects.toThrow('STL or OBJ')
  let sent: FormData | null = null
  const r = await sendToMoonraker('printer.local', 7125, 'a.gcode', 'G28', true, (async (_u: any, init: any) => { sent = init.body; return new Response(JSON.stringify({ item: { path: 'a.gcode' }, print_started: true }), { status: 201 }) }) as any)
  expect(r.started).toBe(true)
  expect((sent as any).get('print')).toBe('true')
  await expect(sendToMoonraker('bad host!', 7125, 'a', 'b', false)).rejects.toThrow('host')
  await s.selectMachine((await s.machines()).machines[0]!.id!)   // put the global part limits back
})
