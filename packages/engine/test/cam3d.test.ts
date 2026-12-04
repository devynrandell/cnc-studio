import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as replicad from 'replicad'
import { emptyDoc, type Doc3D, type Vec3 } from '../src/cad3d/doc'
import { buildDoc, exportDoc, initKernel } from '../src/cad3d/kernel'
import { solidRelief } from '../src/cam/solid'
import { parseStl } from '../src/printer'
import { setFont } from '../src/text'

beforeAll(async () => {
  const dir = new URL('../node_modules/replicad-opencascadejs/dist/', import.meta.url)
  await initKernel(replicad, (await import(new URL('replicad_single.js', dir).pathname)).default, new URL('replicad_single.wasm', dir).pathname)
  const b = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url)); setFont(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}, 60000)
const P = (at: Vec3) => ({ at, rot: [0, 0, 0] as Vec3 })
// a 60 x 40 x 12 block with a dome (sphere r 10 centred on the top) on top and a 10 mm hole
const part: Doc3D = { ...emptyDoc(), features: [
  { id: 'b', name: 'Block', type: 'primitive', prim: { kind: 'box', size: [60, 40, 12] }, place: P([0, 0, 0]) },
  { id: 's', name: 'Dome', type: 'primitive', prim: { kind: 'sphere', r: 10 }, place: P([30, 20, 12]) },
  { id: 'u', name: 'Join', type: 'boolean', op: 'union', target: 'b', tools: ['s'] },
  { id: 'h', name: 'H', type: 'primitive', prim: { kind: 'cylinder', r: 5, h: 40 }, place: P([8, 8, -5]) },
  { id: 'k', name: 'Hole', type: 'boolean', op: 'cut', target: 'b', tools: ['h'] }] }

test('solid -> height map: size, heights, overhang report', async () => {
  const stl = await exportDoc(part, 'stl')
  const vol = (await buildDoc(part)).bodies[0]!.volume_mm3
  const r = solidRelief(parseStl(stl), vol, { margin_mm: 8, base_mm: 3 })
  expect(r.part_mm).toEqual([60, 40, 22])              // dome top at 12 + 10 = 22
  expect(r.relief.thickness).toBeCloseTo(25, 3)
  expect(r.relief.width).toBeCloseTo(76, 0)
  const at = (x: number, y: number) => { const R = r.relief; return R.depth[Math.round((y + 8) / R.res) * R.nx + Math.round((x + 8) / R.res)]! }
  expect(at(30, 20)).toBeCloseTo(0, 1)                   // dome top: nothing removed
  expect(at(55, 35)).toBeCloseTo(10, 1)                  // block top, 10 below the dome top
  expect(at(-5, 20)).toBeCloseTo(22, 3)                  // margin: cut down to the part's bottom
  expect(at(8, 8)).toBeCloseTo(22, 3)                    // the hole goes all the way
  expect(r.undercut_pct).toBeLessThan(1)                 // nothing hidden from the top
  // a T: the overhang hides material below it
  const T: Doc3D = { ...emptyDoc(), features: [
    { id: 'a', name: 'Post', type: 'primitive', prim: { kind: 'box', size: [10, 10, 20] }, place: P([15, 0, 0]) },
    { id: 'b', name: 'Bar', type: 'primitive', prim: { kind: 'box', size: [40, 10, 5] }, place: P([0, 0, 20]) },
    { id: 'u', name: 'J', type: 'boolean', op: 'union', target: 'a', tools: ['b'] }] }
  const tv = (await buildDoc(T)).bodies[0]!.volume_mm3
  const tr = solidRelief(parseStl(await exportDoc(T, 'stl')), tv)
  expect(tr.undercut_pct).toBeGreaterThan(50)
}, 60000)

test('Studio: 3D part -> carving project -> 3D roughing + finishing G-code', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const vol = (await buildDoc(part)).bodies[0]!.volume_mm3
  const made = await s.solidToCam(await exportDoc(part, 'stl'), { name: 'Domed block', material: 'hardwood', volume_mm3: vol, base_mm: 4 }) as any
  expect(made.project.name).toBe('Domed block (3D toolpaths)')
  expect(made.notes[0]).toContain('4 mm base')
  const cam = await s.cam(made.project.id, { material: 'hardwood', detail: 'fast' }) as any
  expect(cam.ok).toBe(true)
  expect(cam.relief).toBe(true)
  const kinds = cam.operations.map((o: any) => o.kind)
  expect(kinds).toContain('rough3d')
  // the toolpaths reach the part's bottom in the margin (22 mm below the top) but never below the base
  const g = Object.values((await s.getJob(cam.job_id)) as any).length ? cam : cam
  void g
  const tp = await s.toolpath(cam.toolpath_url) as any
  const zs = tp.programs.flatMap((p: any) => p.points.map((q: number[]) => q[2]))
  expect(Math.min(...zs)).toBeGreaterThan(-22.5); expect(Math.min(...zs)).toBeLessThan(-21)
}, 120000)

test('G-code for other controllers', async () => {
  const { convertPost, postExtension, POSTS } = await import('../src/cam/post')
  const g = '(job: shelf)\nG21 G90 G17 G94\nG54\nM3 S18000\nG0 Z5\nG1 Z-1 F300\nM5\nM30\n'
  expect(Object.keys(POSTS).length).toBeGreaterThanOrEqual(8)
  const f = convertPost(g, 'fanuc', 2).split('\n')
  expect(f[0]).toBe('%'); expect(f[1]).toBe('O1000 (CNC STUDIO)'); expect(f.at(-2)).toBe('%')
  expect(f).toContain('(JOB: SHELF)'); expect(f.some((l) => /^N\d+ T2 M6$/.test(l))).toBe(true); expect(f.some((l) => /^N\d+ M30$/.test(l))).toBe(true)
  const m = convertPost(g, 'masso', 1)
  expect(m).toContain('T1 M6\nM3 S18000'); expect(m.startsWith('%')).toBe(false)
  expect(convertPost(g, 'buildbotics')).toContain('G21 G90 G17 G94\nG64 P0.02')
  expect(postExtension('linuxcnc')).toBe('ngc'); expect(postExtension('uccnc')).toBe('tap')
  expect(convertPost(g, 'grbl')).toBe(g)
})

test('a part with tall vertical walls passes every safety check (no strip left along the walls, no diagonal cut through the edge)', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const box: Doc3D = { ...emptyDoc(), features: [{ id: 'b', name: 'Box', type: 'primitive', prim: { kind: 'box', size: [40, 30, 20] }, place: P([0, 0, 0]) }] }
  const m = await s.solidToCam(await exportDoc(box, 'stl'), { volume_mm3: 24000 }) as any
  for (const detail of ['fast', 'normal'] as const) {
    const cam = await s.cam(m.project.id, { material: 'hardwood', detail }) as any
    expect(cam.blocking_reasons).toEqual([])
    expect(cam.ok).toBe(true)
  }
}, 300000)
