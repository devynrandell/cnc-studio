// GRBL 1.1 / grblHAL / FluidNC over USB, through the browser's Web Serial API (Chrome, Edge).
// No SD card is assumed: a job is streamed one line at a time, each waiting for its `ok` (GRBL's safe send-response method).
// Hold, resume and stop are the usual real-time bytes and work mid-stream.
import { ALARM_TEXT, Inbox, Lock, MachineClient, MachineError, collectReply, newStatus, parseStatusReport, type MachineStatus } from './base'

/** The bit of Web Serial we use (a stand-in port in tests). */
export interface SerialLike {
  open(o: { baudRate: number }): Promise<void>
  close(): Promise<void>
  readable: ReadableStream<Uint8Array> | null
  writable: WritableStream<Uint8Array> | null
}

export function hasWebSerial(): boolean { return typeof navigator !== 'undefined' && 'serial' in navigator }
/** Ask the person to pick the machine's USB port (must be called from a click). */
export async function requestSerialPort(): Promise<SerialLike> {
  if (!hasWebSerial()) throw new MachineError('This browser cannot talk to USB devices. Use Chrome or Edge on a computer.')
  try { return await (navigator as any).serial.requestPort() } catch { throw new MachineError('No port was chosen.') }
}

const strip = (l: string) => { const s = l.replace(/\([^)]*\)/g, '').split(';')[0]!.trim(); return s === '%' ? '' : s }

export class GrblSerialClient extends MachineClient {
  override kind = 'grbl'
  version = ''
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private inbox = new Inbox()
  private st: MachineStatus = newStatus({ state: 'Disconnected', connected: false })
  private statusWaiters: (() => void)[] = []
  private lock = new Lock()
  private programs = new Map<string, string[]>()
  private streaming = false
  private cancelStream = false
  private job: { file: string; progress: number; line: number; lines: number } | null = null
  last_job: { file: string; completed: boolean; lines: number; sent: number } | null = null
  private enc = new TextEncoder()

  constructor(public port: SerialLike, public baud = 115200, public bannerTimeoutMs = 4000) { super() }

  async connect() {
    try { await this.port.open({ baudRate: this.baud }) } catch (e) {
      throw new MachineError(`Could not open the USB port. Check the cable, and that no other program (like UGS or Candle) has the machine open. (${(e as Error).message})`)
    }
    this.writer = this.port.writable!.getWriter()
    this.reader = this.port.readable!.getReader()
    void this.readLoop()
    await this.write(new Uint8Array([0x18]))
    const end = Date.now() + this.bannerTimeoutMs
    while (Date.now() < end) {
      const l = await this.inbox.get(end - Date.now())
      if (l === null) break
      const m = /^(Grbl|GrblHAL|FluidNC)\s+(\S+)/i.exec(l) ?? /\[VER:([\d.]+\w*)?.*FluidNC/i.exec(l)
      if (m) { this.version = m[0]; break }
    }
    if (!this.version) {
      await this.disconnect()
      throw new MachineError("Something answered on that port, but it isn't a GRBL or FluidNC controller (no greeting). Check the port and that the baud rate is 115200.")
    }
    this.st = newStatus({ state: 'Idle', connected: true })
    await this.status()
  }
  async disconnect() {
    this.cancelStream = true
    try { await this.reader?.cancel() } catch { /* already gone */ }
    try { this.reader?.releaseLock(); this.writer?.releaseLock() } catch { /* */ }
    try { await this.port.close() } catch { /* */ }
    this.reader = null; this.writer = null
    this.st = newStatus({ state: 'Disconnected', connected: false })
  }
  private async write(b: Uint8Array) {
    if (!this.writer) throw new MachineError('The machine is not connected.')
    try { await this.writer.write(b) } catch (e) { throw new MachineError(`Lost the USB connection to the machine (${(e as Error).message}).`) }
  }
  private async readLoop() {
    const dec = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const { value, done } = await this.reader!.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) this.onLine(line) }
      }
    } catch { /* unplugged */ }
    if (this.st.connected) {
      this.st = newStatus({ state: 'Disconnected', connected: false, message: 'The USB connection was lost.' })
      this.cancelStream = true
      this.statusWaiters.splice(0).forEach(f => f())
    }
  }
  private onLine(line: string) {
    if (line.startsWith('<') && line.endsWith('>')) {
      try { this.st = parseStatusReport(line, this.st); this.st.connected = true } catch { return }
      this.statusWaiters.splice(0).forEach(f => f())
      return
    }
    const m = /^ALARM:(\d+)/.exec(line)
    if (m) {
      this.st.state = 'Alarm'; this.st.alarm = Number(m[1])
      this.st.message = `${line} - ${ALARM_TEXT[Number(m[1])] ?? 'alarm'}`
      this.cancelStream = true
    }
    this.inbox.push(line)
  }

  async status(): Promise<MachineStatus> {
    if (!this.writer) return this.st
    const got = new Promise<void>(res => { this.statusWaiters.push(res); setTimeout(res, 2000) })
    try { await this.write(this.enc.encode('?')); await got } catch { /* keep last */ }
    const st = { ...this.st, job: this.job ? { ...this.job } : null }
    if (st.state === 'Alarm') st.message = st.message || 'Machine is in alarm. Check the cause, then unlock.'
    return st
  }
  async realtime(byte: number) {
    await this.write(new Uint8Array([byte]))
    if (byte === 0x18) this.cancelStream = true
  }
  private async sendWait(line: string, timeoutMs: number) {
    await this.write(this.enc.encode(line + '\n'))
    return collectReply(this.inbox, line, timeoutMs)
  }
  async sendLine(line: string, timeoutMs = 10000) {
    if (this.streaming) throw new MachineError('A job is running. Wait for it to finish, or press Stop.')
    return this.lock.run(async () => { this.inbox.clear(); return this.sendWait(line.trim(), timeoutMs) })
  }
  async upload(name: string, data: string) {
    if (!/^[\w.\- ]{1,64}$/.test(name)) throw new MachineError('Bad file name.')
    const lines = data.split(/\r?\n/).map(strip).filter(Boolean)
    const long = lines.find(l => l.length > 70)
    if (long) throw new MachineError(`A line is too long for GRBL's 80-character buffer: ${long.slice(0, 40)}…`)
    this.programs = new Map([[name, lines]])
    return name
  }
  override async runJob(path: string) {
    const lines = this.programs.get(path)
    if (!lines) throw new MachineError("That job isn't loaded. Send it again.")
    if (this.streaming) throw new MachineError('A job is already running.')
    this.job = { file: path, progress: 0, line: 0, lines: lines.length }
    this.streaming = true; this.cancelStream = false
    void this.stream(path, lines)
  }
  private async stream(name: string, lines: string[]) {
    let done = false
    try {
      await this.lock.run(async () => {
        this.inbox.clear()
        for (let i = 0; i < lines.length; i++) {
          if (this.cancelStream) return
          await this.sendWait(lines[i]!, 600000)
          this.job = { file: name, progress: (i + 1) / lines.length, line: i + 1, lines: lines.length }
        }
        done = true
      })
    } catch (e) { this.st.message = (e as Error).message }
    finally {
      this.last_job = { file: name, completed: done, lines: lines.length, sent: this.job?.line ?? 0 }
      this.job = null; this.streaming = false
    }
  }
}
