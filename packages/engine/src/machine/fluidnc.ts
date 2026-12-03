// FluidNC over Wi-Fi: GRBL protocol over WebSocket (ws://host:81) + HTTP upload to the SD card.
// A page served over plain http (the app running locally) connects straight to the machine. A secure (https) page can't
// open ws:// / http:// connections to the local network, so the hosted app goes through the CNC Studio Wi-Fi bridge,
// a small program on the same computer that listens on 127.0.0.1 and relays to the machine (tools/wifi-bridge).
import { Inbox, Lock, MachineClient, MachineError, collectReply, newStatus, parseStatusReport, type MachineStatus } from './base'

const IGNORED = ['PING:', 'CURRENT_ID:', 'ACTIVE_ID:', 'currentID:', 'activeID:']
export const wifiAllowed = () => typeof location === 'undefined' || location.protocol === 'http:'
export const BRIDGE_URL = 'http://127.0.0.1:8765'
/** Whether the Wi-Fi bridge is running on this computer (its version), or null. */
export async function bridgeStatus(url = BRIDGE_URL): Promise<string | null> {
  try {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) })
    const j = await r.json()
    return j?.app === 'cnc-studio-wifi-bridge' ? String(j.version) : null
  } catch { return null }
}
const BRIDGE_MISSING = "The Wi-Fi bridge isn't running on this computer. Open the 'CNC Studio Wi-Fi Bridge' folder and double-click 'Start Wi-Fi Bridge', leave its window open, then tap Connect again."

export class FluidNCClient extends MachineClient {
  override kind = 'fluidnc'
  private ws: WebSocket | null = null
  private st: MachineStatus = newStatus({ state: 'Disconnected', connected: false })
  private inbox = new Inbox()
  private lock = new Lock()
  private waiters: (() => void)[] = []

  constructor(public host: string, public wsPort = 81, public httpPort = 80, public uploadPath = '/upload', public sdDir = '/', public sdRunPrefix = '', public connectTimeoutMs = 5000, public bridge: string | null = wifiAllowed() ? null : BRIDGE_URL) { super() }
  private wsUrl() { return this.bridge ? `${this.bridge.replace(/^http/, 'ws')}/ws?host=${encodeURIComponent(this.host)}&port=${this.wsPort}` : `ws://${this.host}:${this.wsPort}` }

  async connect() {
    if (this.bridge && !(await bridgeStatus(this.bridge))) throw new MachineError(BRIDGE_MISSING)
    await new Promise<void>((res, rej) => {
      const ws = new WebSocket(this.wsUrl())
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
    const url = this.bridge ? `${this.bridge}/upload?host=${encodeURIComponent(this.host)}&port=${this.httpPort}&path=${encodeURIComponent(this.uploadPath)}` : `http://${this.host}:${this.httpPort}${this.uploadPath}`
    try { r = await fetch(url, { method: 'POST', body: form }) } catch (e) { throw new MachineError(`Upload to the machine failed: ${(e as Error).message}`) }
    if (r.status >= 300) throw new MachineError(`The machine rejected the upload (HTTP ${r.status}).`)
    return `${this.sdRunPrefix}${this.sdDir.replace(/\/$/, '')}/${name}`
  }
}
