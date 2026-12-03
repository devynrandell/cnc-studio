// SimulatedMachine: a GRBL/FluidNC-like state machine (no hardware). Time advances via tick() (an auto timer optional).
import { parseGcode, segLength, type Seg } from '../gcode'
import { defaultMachine, type MachineProfile } from '../library'
import { ALARM_TEXT, ERROR_TEXT, MachineClient, MachineError, parseStatusReport, type MachineStatus, type V3 } from './base'

interface SimStock { corner: [number, number]; angle: number; size: [number, number]; top_z: number; r: number }

export class SimulatedMachine extends MachineClient {
  override kind = 'simulator'
  p: MachineProfile
  state = 'Idle'; sub: number | null = null
  pos: V3; wco: V3 = [0, 0, 0]
  homed = false; door_open = false; spindle = 0; feed = 0; alarm: number | null = null
  sd = new Map<string, string>()
  job: { name: string; ends: number[]; segs: Seg[]; total: number; elapsed: number; rpm: number } | null = null
  last_job: { name: string; completed: boolean; total: number } | null = null
  probe_pin = false
  stock: SimStock | null = null
  relative = false
  log: string[] = []
  private target: V3 | null = null
  private moveSpeed = 0
  private homeLeft = 0
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(profile?: MachineProfile, public speed = 1, public auto = false, public plate: V3 = [15, 15, 20]) {
    super()
    this.p = profile ?? defaultMachine()
    this.pos = [0, 0, this.p.travel_mm[2]]
  }
  async connect() { if (this.auto && !this.timer) this.timer = setInterval(() => this.tick(0.05), 50) }
  async disconnect() { if (this.timer) clearInterval(this.timer); this.timer = null }

  statusReport(): string {
    const st = this.state + (this.sub !== null ? `:${this.sub}` : '')
    const pins = (this.door_open ? 'D' : '') + (this.probe_pin ? 'P' : '')
    let out = `<${st}|MPos:${this.pos.map(v => v.toFixed(3)).join(',')}|FS:${this.feed.toFixed(0)},${this.spindle.toFixed(0)}`
    if (pins) out += `|Pn:${pins}`
    out += `|WCO:${this.wco.map(v => v.toFixed(3)).join(',')}`
    if (this.job) out += `|SD:${((100 * this.job.elapsed) / Math.max(this.job.total, 1e-9)).toFixed(2)},${this.job.name}`
    return out + '>'
  }
  async status(): Promise<MachineStatus> {
    const st = parseStatusReport(this.statusReport())
    st.homed = this.homed; st.alarm = this.alarm
    if (this.job) {
      const tot = this.job.total
      st.job = { file: this.job.name, progress: Math.min(1, this.job.elapsed / tot), elapsed_s: Math.round(this.job.elapsed * 10) / 10,
        remaining_s: Math.round(Math.max(0, tot - this.job.elapsed) * 10) / 10 }
    }
    st.message = this.state === 'Alarm' ? ALARM_TEXT[this.alarm ?? -1] ?? '' : ''
    return st
  }

  setDoor(open: boolean) {
    this.door_open = open
    if (open) {
      if (this.state === 'Run') { this.state = 'Door'; this.sub = 1; this.spindle = 0 }
      else if (['Idle', 'Jog', 'Home'].includes(this.state)) { this.state = 'Door'; this.sub = 1; this.target = null }
      else if (this.state === 'Hold') { this.state = 'Door'; this.sub = 1 }
    } else if (this.state === 'Door') {
      this.sub = 0
      if (!this.job) { this.state = 'Idle'; this.sub = null }
    }
  }
  triggerAlarm(code = 1) { this.state = 'Alarm'; this.sub = null; this.alarm = code; this.job = null; this.target = null; this.spindle = 0 }

  async realtime(byte: number) {
    if (byte === 0x21 && this.state === 'Run') { this.state = 'Hold'; this.sub = 1 }
    else if (byte === 0x7e) {
      if (this.state === 'Hold' || (this.state === 'Door' && this.sub === 0)) { if (this.door_open) return; this.state = 'Run'; this.sub = null }
    } else if (byte === 0x18) {
      const wasMoving = ['Run', 'Jog', 'Hold', 'Home'].includes(this.state)
      this.job = null; this.target = null; this.spindle = 0; this.feed = 0; this.sub = null
      if (wasMoving && (this.state === 'Run' || this.state === 'Home')) { this.state = 'Alarm'; this.alarm = 3; this.homed = false }
      else if (this.state !== 'Alarm') { this.state = this.door_open ? 'Door' : 'Idle'; if (this.door_open) this.sub = 1 }
    } else if (byte === 0x85 && this.state === 'Jog') { this.target = null; this.state = 'Idle' }
  }

  private err(n: number) { this.log.push(`error:${n}`); return new MachineError(`error:${n} - ${ERROR_TEXT[n] ?? 'command rejected'}`) }
  private limitsOk(p: number[]) { return p.every((v, i) => v >= -1e-6 && v <= this.p.travel_mm[i]! + 1e-6) }

  async sendLine(line: string): Promise<string[]> {
    const raw = line.trim()
    this.log.push(raw)
    const up = raw.toUpperCase()
    if (!up) return ['ok']
    if (up === '?') return [this.statusReport(), 'ok']
    if (up === '$X') { if (this.state === 'Alarm') { this.state = 'Idle'; this.alarm = null } return ['[MSG:Caution: Unlocked]', 'ok'] }
    if (up === '$H') {
      if (this.door_open) throw this.err(9)
      if (this.state === 'Alarm' && ![null, 3, 1].includes(this.alarm)) throw this.err(9)
      this.state = 'Home'; this.alarm = null; this.homeLeft = 1
      return ['ok']
    }
    if (up.startsWith('$SD/RUN=')) return this.startJob(raw.split('=').slice(1).join('=').trim())
    if (up.startsWith('$J=')) return this.jogCmd(up.slice(3))
    if (['$$', '$I', '$G'].includes(up)) return ['ok']
    if (['Alarm', 'Door'].includes(this.state) || this.door_open) throw this.err(9)
    if (['Run', 'Home', 'Jog'].includes(this.state)) throw this.err(8)
    return this.gcode(up)
  }

  private static words(s: string): Record<string, number> {
    const o: Record<string, number> = {}
    for (const m of s.matchAll(/([A-Z])\s*([-+]?\d*\.?\d+)/g)) o[m[1]!] = Number(m[2])
    return o
  }
  private jogCmd(body: string): string[] {
    if (this.door_open || ['Alarm', 'Door'].includes(this.state)) throw this.err(9)
    if (['Run', 'Home'].includes(this.state)) throw this.err(8)
    const w = SimulatedMachine.words(body), rel = body.includes('G91')
    const tgt = [...this.pos] as V3
    ;['X', 'Y', 'Z'].forEach((a, i) => { if (a in w) tgt[i] = rel ? this.pos[i]! + w[a]! : w[a]! + (body.includes('G53') ? 0 : this.wco[i]!) })
    if (!this.limitsOk(tgt)) throw this.err(15)
    this.target = tgt; this.moveSpeed = Math.max(w.F ?? 1000, 1); this.state = 'Jog'; this.feed = w.F ?? 1000
    return ['ok']
  }
  private gcode(up: string): string[] {
    const w = SimulatedMachine.words(up.replace(/\(.*?\)/g, ''))
    const g = [...up.matchAll(/G\s*(\d+\.?\d*)/g)].map(m => Number(m[1]))
    const m = [...up.matchAll(/M\s*(\d+)/g)].map(x => Number(x[1]))
    for (const c of m) { if (c === 3) this.spindle = w.S ?? (this.spindle || 12000); else if (c === 5) this.spindle = 0 }
    if (g.includes(91)) this.relative = true
    if (g.includes(90)) this.relative = false
    if (g.includes(10) && w.L === 2) { ['X', 'Y', 'Z'].forEach((a, i) => { if (a in w) this.wco[i] = w[a]! }); return ['ok'] }
    if (g.includes(10) && w.L === 20) { ['X', 'Y', 'Z'].forEach((a, i) => { if (a in w) this.wco[i] = this.pos[i]! - w[a]! }); return ['ok'] }
    const machine = g.includes(53)
    if (g.includes(38.2) || g.includes(38.3)) return this.probeCmd(w, g)
    if (g.includes(0) || g.includes(1)) {
      const tgt = [...this.pos] as V3
      ;['X', 'Y', 'Z'].forEach((a, i) => { if (a in w) tgt[i] = this.relative ? this.pos[i]! + w[a]! : w[a]! + (machine ? 0 : this.wco[i]!) })
      if (!this.limitsOk(tgt)) { this.triggerAlarm(2); throw new MachineError(`ALARM:2 - ${ALARM_TEXT[2]}`) }
      this.pos = tgt
      if ('F' in w) this.feed = w.F!
    }
    return ['ok']
  }

  /** Put a (possibly crooked) board on the bed; XY probes then stop at its edges and Z probes at its top. */
  placeStock(corner: [number, number], angleDeg: number, size: [number, number], thickness: number, probeRadius = 1) {
    this.stock = { corner, angle: angleDeg, size, top_z: thickness, r: probeRadius }
  }
  private inStock(x: number, y: number, grow: number): boolean {
    const st = this.stock!, th = (st.angle * Math.PI) / 180
    const dx = x - st.corner[0], dy = y - st.corner[1]
    const bx = dx * Math.cos(th) + dy * Math.sin(th), by = -dx * Math.sin(th) + dy * Math.cos(th)
    return bx > -grow && bx < st.size[0] + grow && by > -grow && by < st.size[1] + grow
  }
  private stockContact(i: number, start: number, tgt: number, tolerant: boolean): number | null {
    const st = this.stock
    if (!st) return null
    if (i === 2) {
      const inside = this.inStock(this.pos[0], this.pos[1], tolerant ? st.r : 0)
      const top = st.top_z + (tolerant ? 0 : this.p.probe_plate_thickness_mm)
      return inside && Math.min(start, tgt) <= top && top <= Math.max(start, tgt) ? top : null
    }
    if (this.pos[2] >= st.top_z) return null
    const a: [number, number] = [this.pos[0], this.pos[1]], b: [number, number] = [this.pos[0], this.pos[1]]
    a[i] = start; b[i] = tgt
    if (this.inStock(a[0], a[1], st.r)) return start
    // edges of the grown (mitred) rectangle
    const th = (st.angle * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th), g = st.r
    const corners = [[-g, -g], [st.size[0] + g, -g], [st.size[0] + g, st.size[1] + g], [-g, st.size[1] + g]].map(([x, y]) => [st.corner[0] + x! * c - y! * s, st.corner[1] + x! * s + y! * c] as [number, number])
    const hits: number[] = []
    for (let k = 0; k < 4; k++) {
      const p = corners[k]!, q = corners[(k + 1) % 4]!
      const d1 = [b[0] - a[0], b[1] - a[1]], d2 = [q[0] - p[0], q[1] - p[1]]
      const den = d1[0]! * d2[1]! - d1[1]! * d2[0]!
      if (Math.abs(den) < 1e-12) continue
      const t = ((p[0] - a[0]) * d2[1]! - (p[1] - a[1]) * d2[0]!) / den, u = ((p[0] - a[0]) * d1[1]! - (p[1] - a[1]) * d1[0]!) / den
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) hits.push(a[i]! + t * (b[i]! - a[i]!))
    }
    if (!hits.length) return null
    return hits.reduce((m, v) => (Math.abs(v - start) < Math.abs(m - start) ? v : m))
  }
  private prb(ok: boolean) { return `[PRB:${this.pos.map(v => v.toFixed(3)).join(',')}:${ok ? 1 : 0}]` }
  private probeCmd(w: Record<string, number>, g: number[]): string[] {
    const tolerant = g.includes(38.3)
    const axis = ['X', 'Y', 'Z'].find(a => a in w) ?? 'Z'
    const i = 'XYZ'.indexOf(axis)
    const tgt = this.relative ? this.pos[i]! + w[axis]! : w[axis]! + this.wco[i]!
    const start = this.pos[i]!
    const sc = this.stockContact(i, start, tgt, tolerant)
    if (sc !== null) {
      if (sc === start) {
        if (tolerant) { this.probe_pin = true; return [this.prb(true), 'ok'] }
        this.triggerAlarm(5); throw new MachineError(`ALARM:5 - ${ALARM_TEXT[5]}`)
      }
      this.pos[i] = Math.round(sc * 1e4) / 1e4; this.probe_pin = true
      return [this.prb(true), 'ok']
    }
    if (this.stock && tolerant) { this.pos[i] = tgt; this.probe_pin = false; return [this.prb(false), 'ok'] }
    const contact = this.plate[i]!
    let hit = (start >= contact && contact >= tgt) || (start <= contact && contact <= tgt)
    if (this.stock) hit = false
    if (start === contact) { this.triggerAlarm(5); throw new MachineError(`ALARM:5 - ${ALARM_TEXT[5]}`) }
    if (hit) { this.pos[i] = contact; this.probe_pin = true; return [this.prb(true), 'ok'] }
    this.pos[i] = tgt; this.probe_pin = false
    if (tolerant) return [this.prb(false), 'ok']
    this.triggerAlarm(4)
    return [this.prb(false), 'ALARM:4']
  }

  async upload(name: string, data: string): Promise<string> {
    if (!/^[\w.\- ]{1,64}$/.test(name)) throw new MachineError('Bad file name.')
    this.sd.set(name, data)
    return `/${name}`
  }
  private startJob(path: string): string[] {
    const name = path.replace(/^\/+/, '').replace(/^sd\//, '').replace(/^\/+/, '')
    if (this.door_open || ['Alarm', 'Door'].includes(this.state)) throw this.err(9)
    if (this.state !== 'Idle') throw this.err(8)
    const text = this.sd.get(name)
    if (text === undefined) throw new MachineError('error:60 - File not found on the SD card.')
    const parsed = parseGcode(text)
    const ends: number[] = []
    let t = 0
    for (const s of parsed.segs) { t += segLength(s) / ((s.kind === 'rapid' ? this.p.rapid_mm_min : Math.max(s.feed, 1)) / 60); ends.push(t) }
    const total = t + (parsed.spindleOnLine !== null ? this.p.spindle_wait_s : 0)
    this.job = { name, ends, segs: parsed.segs, total: Math.max(total, 0.01), elapsed: 0, rpm: parsed.spindleRpms[0] ?? 0 }
    this.state = 'Run'; this.sub = null; this.spindle = this.job.rpm
    return ['ok']
  }

  override tick(dt: number) {
    dt *= this.speed
    if (this.state === 'Home') {
      this.homeLeft -= dt
      if (this.homeLeft <= 0) { this.pos = [0, 0, this.p.travel_mm[2]]; this.homed = true; this.state = 'Idle' }
    } else if (this.state === 'Jog' && this.target) {
      const d = this.target.map((t, k) => t - this.pos[k]!)
      const dist = Math.hypot(...d), step = (this.moveSpeed / 60) * dt
      if (dist <= step || dist < 1e-9) { this.pos = [...this.target]; this.target = null; this.state = 'Idle'; this.feed = 0 }
      else this.pos = this.pos.map((p, k) => p + (d[k]! / dist) * step) as V3
    } else if (this.state === 'Run' && this.job) {
      const j = this.job
      j.elapsed += dt
      const e = j.elapsed
      if (e >= j.total) {
        const last = j.segs.length ? j.segs[j.segs.length - 1]!.p1 : [0, 0, 0]
        this.pos = [0, 1, 2].map(k => last[k]! + this.wco[k]!) as V3
        this.last_job = { name: j.name, completed: true, total: j.total }
        this.job = null; this.state = 'Idle'; this.spindle = 0; this.feed = 0
        return
      }
      const te = Math.max(0, e - this.p.spindle_wait_s)
      let i = j.ends.findIndex(v => v >= te)
      if (i < 0) i = j.ends.length - 1
      if (i < 0) return
      const seg = j.segs[i]!, t0 = i ? j.ends[i - 1]! : 0
      const f = j.ends[i]! <= t0 ? 0 : Math.min(1, Math.max(0, (te - t0) / (j.ends[i]! - t0)))
      this.pos = [0, 1, 2].map(k => seg.p0[k]! + (seg.p1[k]! - seg.p0[k]!) * f + this.wco[k]!) as V3
      this.feed = seg.feed
    }
  }
}
