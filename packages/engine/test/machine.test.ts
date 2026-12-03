import { describe, expect, test } from 'bun:test'
import gold from './golden/cam.json'
import { analysisFrom } from './helpers/analysis'
import { camOptions, planCam } from '../src/cam/planner'
import { parseGcode } from '../src/gcode'
import { defaultMachine, Library } from '../src/library'
import { GrblSerialClient, MachineController, MachineRefused, SimulatedMachine, fromBoard, parseStatusReport, rotateGcode, toBoard, type SerialLike } from '../src/machine'

function rng(seed: number) { let s = seed * 9301 + 49297; return () => ((s = (s * 9301 + 49297) % 233280) / 233280) }

async function scan(angle: number, corner: [number, number], size: [number, number], expected: [number, number], r = 1, start: [number, number] = [20, 20]) {
  const prof = defaultMachine()
  const sim = new SimulatedMachine(prof, 1000)
  await sim.connect(); sim.homed = true
  sim.placeStock(corner, angle, size, 19.05, r)
  const mc = new MachineController(sim, prof)
  const p = fromBoard(start, corner, (angle * Math.PI) / 180)
  sim.pos = [p[0], p[1], 45]
  return { res: await mc.scanBoard({ expected, probe_diameter: 2 * r }), sim, mc }
}

describe('board scan', () => {
  for (let seed = 0; seed < 6; seed++) test(`finds a random crooked board (seed ${seed})`, async () => {
    const R = rng(seed)
    const angle = -8 + 16 * R(), corner: [number, number] = [60 + 80 * R(), 60 + 60 * R()], size: [number, number] = [220 + 100 * R(), 160 + 80 * R()]
    const r = [0.5, 1, 3.175][Math.floor(R() * 3)]!
    const { res, sim } = await scan(angle, corner, size, [size[0] - 5, size[1] - 5], r, [12 + 23 * R(), 12 + 23 * R()])
    expect(res.ok && res.applied).toBe(true)
    expect(Math.abs(res.angle_deg - angle)).toBeLessThan(0.01)
    res.corner.forEach((v, i) => expect(Math.abs(v - corner[i]!)).toBeLessThan(0.02))
    expect(Math.abs(res.size[0]! - size[0])).toBeLessThan(0.05)
    expect(Math.abs(res.size[1]! - size[1])).toBeLessThan(0.05)
    expect(Math.abs(sim.wco[0] - corner[0])).toBeLessThan(0.02)
  })
  test('refuses a board that is too small and leaves the origin alone', async () => {
    const { res, sim, mc } = await scan(-4.5, [60, 140], [280, 180], [300, 200])
    expect(res.ok).toBe(false)
    expect(res.problem).toContain('only 280.0 mm wide')
    expect(mc.placement).toBeNull()
    expect(sim.wco.slice(0, 2)).toEqual([0, 0])
  })
  test('needs the probe over the board', async () => {
    const prof = defaultMachine(), sim = new SimulatedMachine(prof, 1000)
    sim.homed = true; sim.placeStock([100, 100], 0, [200, 150], 19.05); sim.pos = [50, 50, 40]
    await expect(new MachineController(sim, prof).scanBoard({ expected: [200, 150] })).rejects.toThrow('No board under the probe')
  })
})

test('rotation moves every point, arcs included', () => {
  const g = 'G21 G90\nG0 X10 Y0\nG1 X20 Y0 F500\nG2 X30 Y10 I0 J10 (arc)\nG1 Y40\n'
  const a = parseGcode(g).segs, b = parseGcode(rotateGcode(g, 7.5)).segs
  const th = (7.5 * Math.PI) / 180
  expect(b.length).toBe(a.length)
  a.forEach((s, i) => {
    const q = toBoard([b[i]!.p1[0], b[i]!.p1[1]], [0, 0], th)
    expect(Math.hypot(q[0] - s.p1[0], q[1] - s.p1[1])).toBeLessThan(1e-3)
  })
  expect(() => rotateGcode('G91\nG1 X1\n', 3)).toThrow('G91')
})

test('a job on a crooked board cuts exactly the planned part, on the board', async () => {
  const g = Object.values(gold as Record<string, any>).sort((a, b) => a.result.stock[0] * a.result.stock[1] - b.result.stock[0] * b.result.stock[1])[0]
  const plan = planCam(analysisFrom(g.analysis), g.meta, new Library(), camOptions(g.opts))
  const [W, L] = plan.stock
  const prof = defaultMachine(), sim = new SimulatedMachine(prof, 1000)
  sim.homed = true; sim.placeStock([80, 60], 5, [W + 20, L + 20], 12.7)
  const mc = new MachineController(sim, prof)
  const s0 = fromBoard([20, 20], [80, 60], (5 * Math.PI) / 180); sim.pos = [s0[0], s0[1], 45]
  const res = await mc.scanBoard({ expected: [W, L] })
  expect(res.ok).toBe(true)
  const prog = plan.programs[0]!
  const r = await mc.startJob(prog.filename, prog.gcode, { checks_ok: true, confirm_first_run: true })
  expect(Math.abs(r.rotated_deg - 5)).toBeLessThan(0.01)
  const a = parseGcode(prog.gcode).segs, b = parseGcode(sim.sd.get(prog.filename)!).segs
  let worst = 0
  a.forEach((s, i) => {
    const q = toBoard([b[i]!.p1[0] + sim.wco[0], b[i]!.p1[1] + sim.wco[1]], res.corner as [number, number], (res.angle_deg * Math.PI) / 180)
    worst = Math.max(worst, Math.hypot(q[0] - s.p1[0], q[1] - s.p1[1]))
  })
  expect(worst).toBeLessThan(0.02)
  for (let k = 0; k < 20000 && sim.state === 'Run'; k++) sim.tick(1)
  expect(sim.last_job?.completed).toBe(true)
})

describe('safety refusals', () => {
  const setup = () => { const prof = defaultMachine(), sim = new SimulatedMachine(prof, 1000); sim.homed = true; return { sim, mc: new MachineController(sim, prof) } }
  test('job refused when rotation runs off the bed', async () => {
    const { sim, mc } = setup()
    mc.placement = { corner: [5, 5], angle_deg: 10, top_z: 19, size: [null, null], expected: null, size_min: [false, false], notes: [], ok: true, problem: null }
    sim.wco = [5, 5, 0]
    await expect(mc.startJob('a.nc', 'G21 G90\nG0 X0 Y0\nG1 X0 Y300 F500\n', { checks_ok: true, confirm_first_run: true })).rejects.toThrow("past the machine's travel")
  })
  test('door, checks, first run, travel and console rules', async () => {
    const { sim, mc } = setup()
    await expect(mc.startJob('a.nc', 'G0 X1\n', { checks_ok: false })).rejects.toThrow('safety checks')
    await expect(mc.startJob('a.nc', 'G0 X1\n', { checks_ok: true, first_run: true })).rejects.toThrow('air cut')
    await expect(mc.jog(-5)).rejects.toThrow('past the end of its travel')
    await expect(mc.console('$110=5000')).rejects.toThrow("can't be changed")
    sim.setDoor(true)
    await expect(mc.jog(5)).rejects.toThrow('door is open')
    await expect(mc.unlock()).rejects.toBeInstanceOf(MachineRefused)
    sim.setDoor(false)
    const r = await mc.startJob('a.nc', 'G21 G90\nG0 Z5\nG1 X10 Y10 Z-1 F500\n', { checks_ok: true, air_cut: true })
    expect(r.file).toBe('a_aircut.nc')
    expect(sim.sd.get('a_aircut.nc')).toContain('Z30')
    expect(sim.sd.get('a_aircut.nc')).toContain('Z24')
  })
  test('touch plate zero sets work Z to the plate thickness', async () => {
    const { sim, mc } = setup()
    sim.pos = [100, 100, 80]
    const r = await mc.zeroWithTouchPlate({ plate_thickness: 10 })
    expect(r.contact_z).toBe(20)
    expect((await sim.status()).wpos[2]).toBeCloseTo(20, 3)
  })
})

/** A fake USB GRBL controller: a simulator behind byte streams, answering like real firmware. */
function fakePort(opts: { banner?: string; alarmAfter?: number } = {}) {
  const sim = new SimulatedMachine(defaultMachine(), 1000); sim.homed = true
  const enc = new TextEncoder(), sent: string[] = []
  let ctl!: ReadableStreamDefaultController<Uint8Array>, buf = '', n = 0
  const say = (s: string) => ctl.enqueue(enc.encode(s + '\r\n'))
  const port: SerialLike = {
    async open() {}, async close() {},
    readable: new ReadableStream({ start(c) { ctl = c } }),
    writable: new WritableStream({
      async write(chunk) {
        for (const b of chunk) {
          if (b === 0x18) { say(opts.banner ?? "Grbl 1.1h ['$' for help]"); continue }
          if (b === 0x3f && !buf) { say(sim.statusReport()); continue }
          if (b === 0x21 || b === 0x7e || b === 0x85) { await sim.realtime(b); continue }
          if (b !== 0x0a) { buf += String.fromCharCode(b); continue }
          const line = buf; buf = ''; sent.push(line); n++
          if (opts.alarmAfter && n === opts.alarmAfter) { sim.triggerAlarm(1); say('ALARM:1'); continue }
          try { for (const l of await sim.sendLine(line)) if (!l.startsWith('<')) say(l) } catch (e) { say(String((e as Error).message).split(' ')[0]!) }
          sim.tick(100)
        }
      },
    }),
  }
  return { port, sim, sent }
}

describe('GRBL over USB', () => {
  test('connects, reads status, sends lines and reports errors', async () => {
    const { port } = fakePort()
    const c = new GrblSerialClient(port, 115200, 500)
    await c.connect()
    expect(c.version).toContain('Grbl 1.1h')
    expect((await c.status()).state).toBe('Idle')
    expect(await c.sendLine('G0 X10')).toEqual(['ok'])
    await expect(c.sendLine('$J=G91 X-50 F100')).rejects.toThrow('error:15')
  })
  test('streams a job without comments and finishes', async () => {
    const { port, sent } = fakePort()
    const c = new GrblSerialClient(port, 115200, 500)
    await c.connect()
    const path = await c.upload('job.nc', '(hello)\nG21 G90 ; units\n\nG0 X5 Y5\nG1 X10 F300\n%\n')
    await c.runJob(path)
    for (let i = 0; i < 100 && !c.last_job; i++) await new Promise(r => setTimeout(r, 5))
    expect(c.last_job).toEqual({ file: 'job.nc', completed: true, lines: 3, sent: 3 })
    expect(sent.slice(-3)).toEqual(['G21 G90', 'G0 X5 Y5', 'G1 X10 F300'])
  })
  test('an alarm stops the stream', async () => {
    const { port } = fakePort({ alarmAfter: 3 })
    const c = new GrblSerialClient(port, 115200, 500)
    await c.connect()
    await c.runJob(await c.upload('job.nc', 'G0 X1\nG0 X2\nG0 X3\nG0 X4\n'))
    for (let i = 0; i < 100 && !c.last_job; i++) await new Promise(r => setTimeout(r, 5))
    expect(c.last_job?.completed).toBe(false)
    expect((await c.status()).state).toBe('Alarm')
  })
  test('refuses something that is not GRBL', async () => {
    const { port } = fakePort({ banner: 'hello modem' })
    await expect(new GrblSerialClient(port, 115200, 200).connect()).rejects.toThrow("isn't a GRBL")
  })
  test('status report parsing', () => {
    const s = parseStatusReport('<Door:1|MPos:1,2,3|FS:500,12000|Pn:PD|WCO:1,1,1|SD:45.5,/job.nc>')
    expect([s.state, s.sub, s.door_open, s.probe, s.wpos, s.job]).toEqual(['Door', 1, true, true, [0, 1, 2], { file: '/job.nc', progress: 0.455 }])
  })
})
