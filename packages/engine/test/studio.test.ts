import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { setFont } from '../src/text'
import { MemoryStore, Studio, StudioError } from '../src/studio/studio'
import { loadRgba } from './helpers/rgba'

beforeAll(() => {
  const buf = readFileSync(new URL('../assets/DejaVuSans-Bold.ttf', import.meta.url))
  setFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
})
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('studio (the in-browser back end)', () => {
  const store = new MemoryStore()
  const s = new Studio(store, undefined, undefined, 2000)

  test('template project → design files → toolpaths → G-code', async () => {
    const p = await s.projectFromTemplate('coaster', { diameter_mm: 100, text: 'DR', thickness_mm: 12.7 })
    expect(p.status).toBe('designed')
    expect(p.name).toBe('Coaster - DR')
    expect(Object.keys(p.files).sort()).toEqual(['dxf', 'stl', 'svg'])
    expect(p.params.dims.width_mm).toBeCloseTo(100, 0)
    const cam = await s.cam(p.id, { material: 'walnut' })
    expect(cam.ok).toBe(true)
    expect(cam.programs.length).toBeGreaterThan(0)
    expect(cam.preview_url).toStartWith('data:image/png;base64,')
    const tp = await s.toolpath(cam.toolpath_url)
    expect(tp.programs[0].points.length).toBeGreaterThan(10)
    const g = await s.gcode(cam.job_id, cam.programs[0].file, 'linuxcnc')
    expect(g.name).toEndWith('.ngc')
    const again = await s.project(p.id)
    expect(again.status).toBe('planned')
    expect(again.latest_job.id).toBe(cam.job_id)
    expect(again.thumbnail_url).toStartWith('data:image/png')
    const patched = await s.patchProject(p.id, { params: { diameter_mm: 90 } })
    expect(patched.params.dims.width_mm).toBeCloseTo(90, 0)
    await expect(s.patchProject(p.id, { params: { bogus: 1 } })).rejects.toThrow('Unknown setting')
    const dup = await s.duplicateProject(p.id)
    expect(dup.name).toBe('Coaster - DR (copy)')
    expect((await s.projects('copy')).length).toBe(1)
  }, 60000)

  test('chat builds a part through the offline helper', async () => {
    let r = await s.chat({ message: 'a 6 inch round coaster with DR on it' })
    for (let k = 0; k < 6 && r.status === 'needs_info'; k++) {
      const q = r.questions[0]!
      r = await s.chat({ project_id: r.project_id, answers: { [q.id]: q.chips[0]?.value } })
    }
    expect(r.status).toBe('generated')
    expect(r.files.stl).toBeTruthy()
    expect(r.dimensions!.width_mm).toBeCloseTo(152.4, 0)
  }, 60000)

  test('sketch, CAD and drawing import', async () => {
    const circle = Array.from({ length: 41 }, (_, i) => [60 + 40 * Math.cos((i / 40) * 2 * Math.PI), 60 + 40 * Math.sin((i / 40) * 2 * Math.PI)])
    const sk = await s.sketch({ strokes: [circle], mode: 'cutout', thickness_mm: 12.7 })
    expect(sk.project.status).toBe('designed')
    const cad = await s.newCad({ name: 'Panel' })
    expect(cad.files.stl).toBeTruthy()
    const same = await s.saveCad(cad.id, { ...(cad.spec.cad as any), dimensions: [] })
    expect(same.updated).toBeGreaterThanOrEqual(cad.updated)
    const imp = await s.cadImport(readFileSync(new URL('./golden/drawings/part.svg', import.meta.url)), 'part.svg')
    expect(imp.shapes.length).toBe(6)
    await expect(s.cam(cad.id, { tab_count: 99 })).rejects.toThrow('number of tabs')
  }, 60000)

  test('3D carving from a picture, and its toolpaths', async () => {
    const r = await s.relief(loadRgba('picture'), { width_mm: 120, depth_mm: 4, thickness_mm: 19.05, border_mm: 6, create: true })
    expect(r.preview).toStartWith('data:image/png')
    expect(r.project.files.stl).toBeTruthy()
    await expect(s.patchProject(r.project.id, { params: { thickness_mm: 5 } })).rejects.toThrow('at least')
    const cam = await s.cam(r.project.id, { material: 'hardwood', detail: 'fast' })
    expect(cam.ok).toBe(true)
    expect(cam.relief).toBe(true)
    const tr = await s.photo(loadRgba('picture'), { size_mm: 120, mode: 'filled' })
    expect(tr.shapes).toBeGreaterThan(0)
    expect(tr.project.status).toBe('designed')
  }, 300000)

  test('library edits persist in the store', async () => {
    const tools = await s.tools()
    const t = { ...tools[0]!, active: false }
    await s.saveTool(t)
    expect(store.lib?.tools.find(x => x.key === t.key)?.active).toBe(false)
    const s2 = new Studio(store)
    expect((await s2.tools()).find(x => x.key === t.key)?.active).toBe(false)
    await s.saveTool({ ...t, active: true })
    const f = await s.feeds('hardwood', t.key)
    expect(f.rpm).toBeGreaterThan(0)
  })

  test('simulator: scan a crooked board, refuse a first run, air cut, run to completion', async () => {
    const p = (await s.projects()).find(x => x.name.startsWith('Coaster - DR') && !x.name.includes('copy'))!
    const cam = await s.cam(p.id, { material: 'hardwood' })
    await s.machineConnect('simulator')
    await s.home()
    for (let i = 0; i < 100 && (await s.machineStatus()).state !== 'Idle'; i++) await wait(10)
    const [W, L] = cam.stock_mm
    await s.simStock({ x: 120, y: 90, angle: 4, w: W + 20, l: L + 20, thickness: 12.7 })
    const scan = await s.scanBoard({ job_id: cam.job_id })
    expect(scan.ok).toBe(true)
    expect(Math.abs(scan.angle_deg - 4)).toBeLessThan(0.01)
    const file = cam.programs[0].file
    const refused = await s.startJob({ job_id: cam.job_id, file }).catch(e => e)
    expect(refused).toBeInstanceOf(StudioError)
    expect(refused.refused).toBe(true)
    const r = await s.startJob({ job_id: cam.job_id, file, air_cut: true })
    expect(r.file).toContain('_aircut')
    expect(Math.abs(r.rotated_deg - 4)).toBeLessThan(0.01)
    let st: any
    for (let i = 0; i < 400; i++) { st = await s.machineStatus(); if (!st.run_job_id) break; await wait(10) }
    expect(st.run_job_id).toBeNull()
    expect((await s.getJob(r.run_job_id)).status).toBe('done')
    await expect(s.console('$110=1')).rejects.toThrow("can't be changed")
    await s.machineDisconnect()
  }, 120000)
})

test('the bed size follows the machine profile', async () => {
  const s = new Studio(new MemoryStore())
  await expect(s.projectFromTemplate('cutting_board', { width_mm: 800, length_mm: 300, thickness_mm: 19 })).rejects.toThrow('too big')
  await expect(s.putMachineProfile({ travel_mm: [40, 300, 100] })).rejects.toThrow('Work area X')
  const m = await s.putMachineProfile({ name: 'Big table', travel_mm: [1220, 610, 100] })
  expect(m.travel_mm).toEqual([1220, 610, 100])
  expect((await s.limits()).max_part_mm).toEqual([1190, 580])
  const p = await s.projectFromTemplate('cutting_board', { width_mm: 800, length_mm: 300, thickness_mm: 19 })
  expect(p.status).toBe('designed')
  expect((await s.templates()).find(t => t.key === 'sign')!.params.find(q => q.name === 'width_mm')!.max).toBe(1190)
  await s.putMachineProfile({ travel_mm: [610, 460, 100] })
}, 60000)

test('back up, delete everything, restore', async () => {
  const store = new MemoryStore()
  const s = new Studio(store)
  const p = await s.projectFromTemplate('coaster', { diameter_mm: 100 })
  await s.cam(p.id, {})
  await s.putMachineProfile({ name: 'Garage router', travel_mm: [800, 600, 90] })
  const backup = JSON.parse(JSON.stringify(await s.exportData()))
  expect(backup.projects.length).toBe(1)
  expect(JSON.stringify(backup)).not.toContain('ai_key')
  const del = await s.deleteAllData()
  expect(del.projects).toBe(1)
  expect((await s.projects()).length).toBe(0)
  expect((await s.machineProfile()).travel_mm).toEqual([610, 460, 100])
  await expect(s.importData({ hello: 1 })).rejects.toThrow("isn't a CNC Studio backup")
  const r = await s.importData(backup)
  expect(r.projects).toBe(1)
  expect((await s.project(p.id)).status).toBe('planned')
  expect((await s.machineProfile()).name).toBe('Garage router')
  await s.putMachineProfile({ travel_mm: [610, 460, 100] })
}, 60000)

test('several machines of different types; the active one drives everything', async () => {
  const store = new MemoryStore()
  const s = new Studio(store)
  const first = await s.machines()
  expect(first.machines.length).toBe(1)
  expect(first.machines[0]!.kind).toBe('router')
  const laser = await s.addMachine('laser', 'Shop laser')
  expect(laser.laser!.s_max).toBe(1000)
  const printer = await s.addMachine('printer')
  await expect(s.putMachineProfile({ laser: { power_w: 999 } as any }, laser.id)).rejects.toThrow('Laser power')
  await s.putMachineProfile({ laser: { power_w: 20 } as any, travel_mm: [600, 400, 50] }, laser.id)
  await s.selectMachine(laser.id!)
  expect((await s.machineProfile()).name).toBe('Shop laser')
  expect((await s.limits()).max_part_mm).toEqual([594, 394])
  const p = await s.projectFromTemplate('coaster', { diameter_mm: 100 })
  const lc = await s.cam(p.id, { material: 'plywood' })
  expect(lc.laser.material).toBe('plywood')
  await s.selectMachine(printer.id!)
  await expect(s.machineConnect('simulator')).rejects.toThrow('3D printers')
  // persisted and restored
  const s2 = new Studio(store)
  const again = await s2.machines()
  expect(again.machines.map(m => m.kind)).toEqual(['router', 'laser', 'printer'])
  expect(again.active_id).toBe(printer.id)
  expect(again.machines[1]!.laser!.power_w).toBe(20)
  await s2.selectMachine(first.machines[0]!.id!)
  await expect(s2.deleteMachine('nope')).rejects.toThrow('not found')
  await s2.deleteMachine(printer.id!)
  expect((await s2.machines()).machines.length).toBe(2)
  expect((await s2.cam(p.id, {})).ok).toBe(true)
}, 60000)
