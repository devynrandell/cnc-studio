// Machine abstraction: status model, GRBL status-report parsing, errors, MachineClient interface.
import { fmtG } from '../util'

export class MachineError extends Error { constructor(m: string) { super(m); this.name = 'MachineError' } }
export class MachineRefused extends MachineError { constructor(m: string) { super(m); this.name = 'MachineRefused' } }

export const ERROR_TEXT: Record<number, string> = {
  1: 'The controller did not understand a command.', 2: 'A number in the command was invalid.', 8: 'That command needs the machine to be idle.',
  9: 'The machine is locked (alarm or door). Clear the alarm first.', 15: "That move would go past the end of the machine's travel.",
  20: 'The controller does not support that command.', 22: 'A feed rate is missing.', 33: 'An arc in the file is invalid.',
}
export const ALARM_TEXT: Record<number, string> = {
  1: 'Hard limit hit', 2: 'Soft limit: the job would leave the work area', 3: 'Reset while moving - position may be lost, re-home',
  4: 'Probe failed: the touch plate was not reached', 5: 'Probe failed: plate already touching', 8: 'Homing failed', 9: 'Homing failed: no switch found',
}

export type V3 = [number, number, number]
export interface JobProgress { file: string; progress: number; elapsed_s?: number; remaining_s?: number; line?: number; lines?: number }
export interface MachineStatus {
  state: string; sub: number | null; mpos: V3; wco: V3; wpos: V3; feed: number; spindle: number; pins: string; door_open: boolean; probe: boolean
  job: JobProgress | null; message: string; homed: boolean; connected: boolean; alarm: number | null
}

export function newStatus(o: Partial<MachineStatus> = {}): MachineStatus {
  const s: MachineStatus = { state: 'Disconnected', sub: null, mpos: [0, 0, 0], wco: [0, 0, 0], wpos: [0, 0, 0], feed: 0, spindle: 0, pins: '', door_open: false,
    probe: false, job: null, message: '', homed: false, connected: true, alarm: null, ...o }
  return withWpos(s)
}
export function withWpos(s: MachineStatus): MachineStatus {
  s.wpos = s.mpos.map((m, i) => Math.round((m - s.wco[i]!) * 1000) / 1000) as V3
  return s
}

/** Parse '<Idle|MPos:1,2,3|FS:0,0|Pn:PD|WCO:0,0,0|SD:45.5,/job.nc>' (GRBL / FluidNC). */
export function parseStatusReport(line: string, prev?: MachineStatus | null): MachineStatus {
  line = line.trim()
  if (!(line.startsWith('<') && line.endsWith('>'))) throw new Error(`not a status report: ${line}`)
  const parts = line.slice(1, -1).split('|')
  const st = newStatus()
  if (prev) { st.mpos = [...prev.mpos]; st.wco = [...prev.wco]; st.homed = prev.homed }
  const [state, sub] = parts[0]!.split(':')
  st.state = state!
  st.sub = sub && /^\d+$/.test(sub) ? Number(sub) : null
  st.door_open = st.state === 'Door' && [1, 2, 3].includes(st.sub ?? -1)
  const nums = (v: string) => v.split(',').slice(0, 3).map(Number) as V3
  for (const p of parts.slice(1)) {
    const i = p.indexOf(':'), k = i < 0 ? p : p.slice(0, i), v = i < 0 ? '' : p.slice(i + 1)
    if (k === 'MPos') st.mpos = nums(v)
    else if (k === 'WPos') { const w = nums(v); st.mpos = w.map((a, j) => a + st.wco[j]!) as V3 }
    else if (k === 'WCO') st.wco = nums(v)
    else if (k === 'FS') { const f = v.split(','); st.feed = Number(f[0]); st.spindle = f.length > 1 ? Number(f[1]) : 0 }
    else if (k === 'F') st.feed = Number(v)
    else if (k === 'Pn') { st.pins = v; st.door_open = st.door_open || v.includes('D'); st.probe = v.includes('P') }
    else if (k === 'SD') { const c = v.indexOf(','); st.job = { file: c < 0 ? '' : v.slice(c + 1), progress: Number(c < 0 ? v : v.slice(0, c)) / 100 } }
  }
  if (st.state === 'Door' && st.sub === 0 && !st.pins.includes('D')) st.door_open = false
  return withWpos(st)
}

const PRB = /^\[PRB:([-\d.]+),([-\d.]+),([-\d.]+):(\d)\]/
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Everything the app needs from a controller. Implementations: SimulatedMachine, GrblSerialClient, FluidNCClient. */
export abstract class MachineClient {
  kind = 'base'
  abstract connect(): Promise<void>
  abstract disconnect(): Promise<void>
  abstract status(): Promise<MachineStatus>
  /** Send one G-code/$ line; returns response lines ending with 'ok' (throws MachineError on error:N). */
  abstract sendLine(line: string, timeoutMs?: number): Promise<string[]>
  abstract realtime(byte: number): Promise<void>
  /** Put a job on the controller (SD card, or held for streaming); returns the path to run. */
  abstract upload(name: string, data: string): Promise<string>
  /** Optional: advance time (the simulator). */
  tick?(dt: number): void

  async jog(dx = 0, dy = 0, dz = 0, feed = 1000) {
    const words = (['X', 'Y', 'Z'] as const).map((a, i) => [a, [dx, dy, dz][i]!] as const).filter(([, v]) => v).map(([a, v]) => ` ${a}${fmtG(v)}`).join('')
    if (words) await this.sendLine(`$J=G91 G21${words} F${fmtG(feed)}`)
  }
  async home() { await this.sendLine('$H', 60000) }
  async unlock() { await this.sendLine('$X') }
  async hold() { await this.realtime(0x21) }
  async resume() { await this.realtime(0x7e) }
  async reset() { await this.realtime(0x18) }
  async jogCancel() { await this.realtime(0x85) }
  async setWorkZero(o: { x?: number; y?: number; z?: number }) {
    const words = (['x', 'y', 'z'] as const).filter(a => o[a] != null).map(a => ` ${a.toUpperCase()}${fmtG(o[a]!)}`).join('')
    if (words) await this.sendLine(`G10 L20 P1${words}`)
  }
  async runJob(path: string) { await this.sendLine(`$SD/Run=${path}`) }
  async probe(axis: string, travel: number, feed = 150): Promise<V3> {
    let lines: string[] = []
    try { lines = await this.sendLine(`G91 G38.2 ${axis.toUpperCase()}${fmtG(travel)} F${fmtG(feed)}`, 60000) }
    finally { try { await this.sendLine('G90') } catch (e) { if (!(e instanceof MachineError)) throw e } }
    for (const l of lines) {
      const m = PRB.exec(l)
      if (m) { if (m[4] !== '1') throw new MachineError(ALARM_TEXT[4]!); return [Number(m[1]), Number(m[2]), Number(m[3])] }
    }
    throw new MachineError('The controller did not report a probe result.')
  }
  async probeTry(axis: string, travel: number, feed = 150): Promise<V3 | null> {
    const lines = await this.sendLine(`G91 G38.3 ${axis.toUpperCase()}${fmtG(travel)} F${fmtG(feed)}`, 60000)
    try { await this.sendLine('G90') } catch (e) { if (!(e instanceof MachineError)) throw e }
    for (const l of lines) { const m = PRB.exec(l); if (m) return m[4] === '1' ? [Number(m[1]), Number(m[2]), Number(m[3])] : null }
    throw new MachineError('The controller did not report a probe result.')
  }
  /** G10 L2 P1: put the G54 origin at these MACHINE coordinates. */
  async setWorkOffset(o: { x?: number; y?: number; z?: number }) {
    const words = (['x', 'y', 'z'] as const).filter(a => o[a] != null).map(a => `${a.toUpperCase()}${o[a]!.toFixed(4)}`).join(' ')
    if (words) await this.sendLine(`G10 L2 P1 ${words}`)
  }
}

/** Line-oriented reply collector shared by the serial and WebSocket clients. */
export class Inbox {
  private q: string[] = []
  private waiters: ((l: string) => void)[] = []
  push(l: string) { const w = this.waiters.shift(); if (w) w(l); else this.q.push(l) }
  clear() { this.q = [] }
  get(timeoutMs: number): Promise<string | null> {
    if (this.q.length) return Promise.resolve(this.q.shift()!)
    return new Promise(res => {
      const w = (l: string) => { clearTimeout(t); res(l) }
      const t = setTimeout(() => { this.waiters = this.waiters.filter(x => x !== w); res(null) }, Math.max(10, timeoutMs))
      this.waiters.push(w)
    })
  }
}

/** Read replies until 'ok' (error:N and ALARM:N throw; a probe miss returns with its PRB line). */
export async function collectReply(inbox: Inbox, line: string, timeoutMs: number): Promise<string[]> {
  const out: string[] = []
  const end = Date.now() + timeoutMs
  for (;;) {
    const l = await inbox.get(end - Date.now())
    if (l === null) throw new MachineError(`The machine did not answer '${line}' in time.`)
    out.push(l)
    if (/^(Grbl|GrblHAL)\b|^\[MSG:Reset|^\[MSG:'\$H'/i.test(l)) continue
    if (l === 'ok') return out
    let m = /^error:(\d+)/.exec(l)
    if (m) throw new MachineError(`${l} - ${ERROR_TEXT[Number(m[1])] ?? 'command rejected'}`)
    m = /^ALARM:(\d+)/.exec(l)
    if (m) {
      if (out.some(x => x.startsWith('[PRB:'))) return out
      throw new MachineError(`${l} - ${ALARM_TEXT[Number(m[1])] ?? 'alarm'}`)
    }
  }
}

/** A simple async mutex. */
export class Lock {
  private p: Promise<void> = Promise.resolve()
  async run<T>(f: () => Promise<T>): Promise<T> {
    let release!: () => void
    const prev = this.p
    this.p = new Promise(r => (release = r))
    await prev
    try { return await f() } finally { release() }
  }
}
