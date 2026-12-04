// Printing over USB to a Marlin 3D printer (Ender-3 V3 SE, older Enders, Anycubic, Artillery…) through Web Serial.
// Each line goes with a line number and checksum (N…*cs) and waits for "ok"; "Resend: n" makes it send again from n,
// and "busy" / "echo:busy" just means wait. Temperatures from auto-reports (M155) are passed on for the screen.
import { MachineError } from './base'
import type { SerialLike } from './grbl'

export interface MarlinProgress { line: number; lines: number; pct: number; hotend?: number; hotend_target?: number; bed?: number; bed_target?: number; state: 'printing' | 'paused' | 'done' | 'stopped' | 'error'; message?: string }

const clean = (l: string) => l.split(';')[0]!.trim()
export const marlinChecksum = (s: string) => { let c = 0; for (let i = 0; i < s.length; i++) c ^= s.charCodeAt(i); return c & 0xff }
/** Line number + checksum, as Marlin expects for reliable host printing. */
export const numbered = (n: number, cmd: string) => { const s = `N${n} ${cmd}`; return `${s}*${marlinChecksum(s)}` }

export function parseTemps(l: string): Partial<MarlinProgress> | null {
  const t = /T:\s*(-?[\d.]+)\s*\/\s*(-?[\d.]+)/.exec(l), b = /B:\s*(-?[\d.]+)\s*\/\s*(-?[\d.]+)/.exec(l)
  if (!t && !b) return null
  return { ...(t ? { hotend: Number(t[1]), hotend_target: Number(t[2]) } : {}), ...(b ? { bed: Number(b[1]), bed_target: Number(b[2]) } : {}) }
}

export class MarlinPrinter {
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private buf = ''
  private oks = 0
  private resend: number | null = null
  private waiters: (() => void)[] = []
  private paused = false
  private stopped = false
  private last: Partial<MarlinProgress> = {}
  private errorText: string | null = null
  firmware = ''

  constructor(private port: SerialLike, private baud = 115200) {}

  async open() {
    try { await this.port.open({ baudRate: this.baud }) } catch (e) { throw new MachineError(`Couldn't open the printer's USB port: ${(e as Error).message}. Close other apps (slicers, OctoPrint) that may be using it.`) }
    this.writer = this.port.writable!.getWriter()
    this.reader = this.port.readable!.getReader()
    void this.readLoop()
    await new Promise(r => setTimeout(r, 2000))                  // most boards reset when the port opens
    await this.raw('M110 N0')                                     // line numbers start again from 0
    await this.raw('M115')
  }
  async close() {
    try { this.reader?.cancel() } catch { /* */ }
    try { this.writer?.releaseLock() } catch { /* */ }
    try { await this.port.close() } catch { /* */ }
  }

  private async readLoop() {
    const dec = new TextDecoder()
    for (;;) {
      let v: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>
      try { v = await this.reader!.read() } catch { return }
      if (v.done) return
      this.buf += dec.decode(v.value, { stream: true })
      let i
      while ((i = this.buf.indexOf('\n')) >= 0) { const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); this.onLine(line) }
    }
  }
  private onLine(l: string) {
    if (!l) return
    const temps = parseTemps(l); if (temps) this.last = { ...this.last, ...temps }
    if (l.startsWith('FIRMWARE_NAME:')) this.firmware = l.slice(14).split(' SOURCE')[0]!.trim()
    const rs = /^(?:Resend|rs)[: ]\s*N?:?\s*(\d+)/i.exec(l)
    if (rs) this.resend = Number(rs[1])
    if (/^Error:/i.test(l) && !/checksum|line number|Resend/i.test(l)) {
      if (/kill|halted|thermal|heating failed|MINTEMP|MAXTEMP|runaway/i.test(l)) this.errorText = l.replace(/^Error:/i, '').trim()
    }
    if (l.startsWith('ok')) { this.oks++; const w = this.waiters.shift(); w?.() }
  }
  private send(text: string) { return this.writer!.write(new TextEncoder().encode(text + '\n')) }
  private waitOk(ms: number) {
    return new Promise<boolean>(res => {
      const t = setTimeout(() => { const i = this.waiters.indexOf(done); if (i >= 0) this.waiters.splice(i, 1); res(false) }, ms)
      const done = () => { clearTimeout(t); res(true) }
      this.waiters.push(done)
    })
  }
  /** A command without line numbering (setup only). */
  private async raw(cmd: string) { await this.send(cmd); await this.waitOk(4000) }

  pause() { this.paused = true }
  resume() { this.paused = false }
  stop() { this.stopped = true }

  /** Print a G-code file; calls back with progress. Heating waits (M109/M190) can take minutes, so those wait longer. */
  async print(gcode: string, onProgress: (p: MarlinProgress) => void): Promise<MarlinProgress> {
    if (!this.writer) throw new MachineError('Connect to the printer first.')
    const cmds = gcode.split(/\r?\n/).map(clean).filter(Boolean)
    const total = cmds.length
    let n = 1, sent = 0, lastReport = 0
    const report = (state: MarlinProgress['state'], message?: string): MarlinProgress => {
      const p: MarlinProgress = { ...this.last, line: sent, lines: total, pct: total ? Math.round((1000 * sent) / total) / 10 : 100, state, ...(message ? { message } : {}) }
      onProgress(p); return p
    }
    await this.raw('M110 N0')
    await this.raw('M155 S2')                                     // temperatures every 2 s (no 'ok' to count)
    while (sent < total) {
      if (this.stopped) {
        await this.send('M108').catch(() => undefined)            // break out of a heating wait
        for (const c of ['M104 S0', 'M140 S0', 'M107', 'G91', 'G1 Z10 F600', 'G90', 'M84']) await this.raw(c)
        return report('stopped', 'Stopped. Heaters are off.')
      }
      if (this.errorText) return report('error', `The printer reported a problem: ${this.errorText}`)
      if (this.paused) { report('paused'); await new Promise(r => setTimeout(r, 300)); continue }
      const cmd = cmds[sent]!
      this.resend = null
      await this.send(numbered(n, cmd))
      const slow = /^M(109|190|191|303)\b|^G(28|29)\b/.test(cmd)
      const ok = await this.waitOk(slow ? 15 * 60_000 : 60_000)
      if (this.resend !== null) {                                   // the printer missed a line: go back to it
        const back = n - this.resend
        if (back > 0 && back <= sent) { sent -= back; n = this.resend }
        continue
      }
      if (!ok) return report('error', 'The printer stopped answering. Check the USB cable and that the printer is on.')
      sent++; n++
      if (n > 99_000) { await this.raw('M110 N0'); n = 1 }
      if (performance.now() - lastReport > 250) { lastReport = performance.now(); report('printing') }
    }
    return report('done', 'Print finished.')
  }
}
