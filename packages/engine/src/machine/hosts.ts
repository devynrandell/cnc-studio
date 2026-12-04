// Sending a finished job to a machine over the local network: OctoPrint, PrusaLink, Moonraker (Klipper) and the
// Buildbotics/Onefinity controller. An https page can't reach the local network, so requests go through the CNC Studio
// Wi-Fi bridge on this computer (tools/wifi-bridge, /http relay). Passwords and API keys go only to the bridge on this
// computer and on to the machine — never to any server.
import { MachineError } from './base'
import { BRIDGE_URL, bridgeStatus, wifiAllowed } from './fluidnc'
import { sendToMoonraker } from './klipper'
import type { Connection } from '../library'

/** The bridge version that has the general /http relay (with digest sign-in). */
export const BRIDGE_HTTP_VERSION = '1.1.0'
const newer = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) } return true }

export interface SendResult { started: boolean; where: string; note?: string }
const validHost = (h?: string) => !!h && /^[A-Za-z0-9.\-]{1,100}$/.test(h)

/** One HTTP request to a machine on the local network, through the bridge (or directly when the page itself is local). */
export async function lanRequest(host: string, port: number, path: string, init: { method: 'GET' | 'POST' | 'PUT'; headers?: Record<string, string>; body?: BodyInit; digest?: [string, string] },
  fetcher: typeof fetch = fetch): Promise<{ status: number; text: string }> {
  if (!validHost(host)) throw new MachineError('That does not look like a valid host name or IP address.')
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new MachineError('The port must be a number like 80.')
  const direct = wifiAllowed() && !init.digest
  const headers: Record<string, string> = { ...(init.headers ?? {}) }
  let url = `http://${host}:${port}${path}`
  if (!direct) {
    const v = await bridgeStatus()
    if (!v) throw new MachineError("The Wi-Fi bridge isn't running on this computer. Open the 'CNC Studio Wi-Fi Bridge' folder and double-click 'Start Wi-Fi Bridge', leave its window open, then try again.")
    if (!newer(v, BRIDGE_HTTP_VERSION)) throw new MachineError(`Your Wi-Fi bridge (version ${v}) is too old for this machine. Close it and start the new one (version ${BRIDGE_HTTP_VERSION} or later) from the CNC Studio folder.`)
    url = `${BRIDGE_URL}/http?host=${encodeURIComponent(host)}&port=${port}&path=${encodeURIComponent(path)}`
    headers['X-Bridge-Method'] = init.method
    if (init.digest) headers['X-Bridge-Digest'] = btoa(unescape(encodeURIComponent(`${init.digest[0]}:${init.digest[1]}`)))
  }
  let r: Response
  try { r = await fetcher(url, { method: direct ? init.method : 'POST', headers, body: init.body }) }
  catch { throw new MachineError(`Could not reach the machine at ${host}:${port}. Check it's switched on and on the same network as this computer.`) }
  return { status: r.status, text: await r.text() }
}

const fail = (what: string, s: number, t: string) => {
  if (s === 401 || s === 403) return new MachineError(`The ${what} turned the file down: the ${what === 'printer' ? 'password or API key' : 'sign-in'} isn't right.`)
  if (s === 409) return new MachineError(`The ${what} is busy (printing or has a file with that name open). Try again when it's idle.`)
  if (s === 507 || s === 413) return new MachineError(`The ${what} has no room for this file.`)
  return new MachineError(`The ${what} refused the file (HTTP ${s}). ${t.slice(0, 160)}`)
}

/** OctoPrint: POST /api/files/local (multipart "file", "print"), X-Api-Key. */
export async function sendToOctoPrint(c: Connection, filename: string, gcode: string, start: boolean, fetcher?: typeof fetch): Promise<SendResult> {
  if (!c.api_key) throw new MachineError('Add the OctoPrint API key (OctoPrint → Settings → Application Keys).')
  const form = new FormData()
  form.append('file', new Blob([gcode], { type: 'text/plain' }), filename)
  form.append('select', start ? 'true' : 'false'); form.append('print', start ? 'true' : 'false')
  const r = await lanRequest(c.host ?? '', c.port ?? 80, '/api/files/local', { method: 'POST', headers: { 'X-Api-Key': c.api_key }, body: form }, fetcher)
  if (r.status !== 201 && r.status !== 200) throw fail('printer', r.status, r.text)
  return { started: start, where: `OctoPrint: ${filename}` }
}

/** PrusaLink: PUT /api/v1/files/usb/<name> with Print-After-Upload; signs in with HTTP digest (user "maker"). */
export async function sendToPrusaLink(c: Connection, filename: string, gcode: string, start: boolean, fetcher?: typeof fetch): Promise<SendResult> {
  if (!c.password) throw new MachineError('Add the PrusaLink password (on the printer: Settings → Network → PrusaLink).')
  const name = filename.replace(/[^\w.\-]+/g, '_').slice(0, 60)
  const r = await lanRequest(c.host ?? '', c.port ?? 80, `/api/v1/files/usb/${encodeURIComponent(name)}`, {
    method: 'PUT', body: gcode, digest: [c.user || 'maker', c.password],
    headers: { 'Content-Type': 'text/x.gcode', 'Print-After-Upload': start ? '?1' : '?0', 'Overwrite': '?1' },
  }, fetcher)
  if (r.status !== 201 && r.status !== 200 && r.status !== 204) throw fail('printer', r.status, r.text)
  return { started: start, where: `the printer's USB drive: ${name}` }
}

/** Buildbotics / Onefinity: multipart PUT of field "gcode" to /api/file (beta — the controller's API isn't documented). */
export async function sendToBuildbotics(c: Connection, filename: string, gcode: string, fetcher?: typeof fetch): Promise<SendResult> {
  const form = new FormData()
  form.append('gcode', new Blob([gcode], { type: 'text/plain' }), filename)
  const r = await lanRequest(c.host ?? 'onefinity.local', c.port ?? 80, '/api/file', { method: 'PUT', body: form }, fetcher)
  if (r.status >= 300) throw new MachineError(`The controller didn't take the file (HTTP ${r.status}). Open http://${c.host ?? 'onefinity.local'} in your browser and upload it there instead.`)
  return { started: false, where: `the controller (${filename})`, note: 'Select it on the controller and press Start there.' }
}

/** Send a finished job by the machine's network connection. */
export async function sendJobTo(c: Connection, filename: string, gcode: string, start: boolean, fetcher?: typeof fetch): Promise<SendResult> {
  switch (c.method) {
    case 'octoprint': return sendToOctoPrint(c, filename, gcode, start, fetcher)
    case 'prusalink': return sendToPrusaLink(c, filename, gcode, start, fetcher)
    case 'buildbotics': return sendToBuildbotics(c, filename, gcode, fetcher)
    case 'moonraker': {
      if (!validHost(c.host)) throw new MachineError("Add the printer's IP address under Machines → Connection.")
      const r = await sendToMoonraker(c.host!, c.port ?? 7125, filename, gcode, start, fetcher)
      return { started: r.started, where: `the printer: ${r.path}` }
    }
    default: throw new MachineError("This machine isn't connected over the network. Download the file and load it on the machine.")
  }
}
