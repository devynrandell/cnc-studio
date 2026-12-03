// FluidNC over Wi-Fi: GRBL protocol over WebSocket (ws://host:81) + HTTP upload to the SD card.
// Browsers only allow this from a page that is itself served over plain http (the app running locally): an https site can't
// open ws:// connections to the local network. From the hosted app, connect FluidNC by USB instead (GrblSerialClient).
import { Inbox, Lock, MachineClient, MachineError, collectReply, newStatus, parseStatusReport, type MachineStatus } from './base'

const IGNORED = ['PING:', 'CURRENT_ID:', 'ACTIVE_ID:', 'currentID:', 'activeID:']
export const wifiAllowed = () => typeof location === 'undefined' || location.protocol === 'http:'

export class FluidNCClient extends MachineClient {
  override kind = 'fluidnc'
  private ws: WebSocket | null = null
  private st: MachineStatus = newStatus({ state: 'Disconnected', connected: false })
  private inbox = new Inbox()
  private lock = new Lock()
  private waiters: (() => void)[] = []

  constructor(public host: string, public wsPort = 81, public httpPort = 80, public uploadPath = '/upload', public sdDir = '/', public sdRunPrefix = '', public connectTimeoutMs = 5000) { super() }

  async connect() {
    if (!wifiAllowed()) throw new MachineError("This page is secure (https), so the browser won't let it reach the machine over Wi-Fi. Plug the machine in by USB and choose USB instead.")
    await new Promise<void>((res, rej) => {
      const ws = new WebSocket(`ws://${this.host}:${this.wsPort}`)
      ws.binaryType = 'arraybuffer'
      const t = setTimeout(() => { ws.close(); rej(new MachineError(`Could not reach the machine at ${this.host}. Check it is on and on the same Wi-Fi.`)) }, this.connectTimeoutMs)
      ws.onopen = () => { clearTimeout(t); this.ws = ws; res() }
      ws.onerror = () => { clearTimeout(t); rej(new MachineError(`Could not reach the machine at ${this.host}. Check it is on and on the same Wi-Fi.`)) }
      ws.onmessage = ev => this.onMessage(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data))
      ws.onclose = () => { this.st = newStatus({ state: 'Disconnected', connected: false }); this.waiters.splice(0).forEach(f => f()); this.ws = null }
    })
    this.st = newStatus({ state: 'Idle', connected: true })
    this.ws!.send('?')
  }
  async disconnect() { this.ws?.close(); this.ws = null; this.st = newStatus({ state: 'Disconnected', connected: false }) }
  private onMessage(msg: string) {
    for (const raw of msg.replace(/\r/g, '').split('\n')) {
      const line = raw.trim()
      if (!line || IGNORED.some(p => line.startsWith(p))) continue
      if (line.startsWith('<') && line.endsWith('>')) { try { this.st = parseStatusReport(line, this.st); this.waiters.splice(0).forEach(f => f()) } catch { /* */ } }
      else this.inbox.push(line)
    }
  }
  private need() { if (!this.ws || !this.st.connected) throw new MachineError('The machine is not connected.') }
  async status() {
    if (!this.ws) return this.st
    const got = new Promise<void>(r => { this.waiters.push(r); setTimeout(r, 2000) })
    this.ws.send('?')
    await got
    const st = { ...this.st }
    if (st.state === 'Alarm') st.message = st.message || 'Machine is in alarm. Check the cause, then unlock.'
    return st
  }
  async realtime(byte: number) { this.need(); this.ws!.send(new Uint8Array([byte])) }
  async sendLine(line: string, timeoutMs = 10000) {
    this.need()
    return this.lock.run(async () => { this.inbox.clear(); this.ws!.send(line.trim() + '\n'); return collectReply(this.inbox, line.trim(), timeoutMs) })
  }
  async upload(name: string, data: string) {
    if (!/^[\w.\- ]{1,64}$/.test(name)) throw new MachineError('Bad file name.')
    const form = new FormData()
    form.append('path', this.sdDir)
    form.append(`${this.sdDir.replace(/\/$/, '')}/${name}S`, String(new TextEncoder().encode(data).length))
    form.append('myfile', new Blob([data], { type: 'application/octet-stream' }), name)
    let r: Response
    try { r = await fetch(`http://${this.host}:${this.httpPort}${this.uploadPath}`, { method: 'POST', body: form }) } catch (e) { throw new MachineError(`Upload to the machine failed: ${(e as Error).message}`) }
    if (r.status >= 300) throw new MachineError(`The machine rejected the upload (HTTP ${r.status}).`)
    return `${this.sdRunPrefix}${this.sdDir.replace(/\/$/, '')}/${name}`
  }
}
