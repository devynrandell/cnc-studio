// Send a print to a Klipper printer through Moonraker's HTTP API (port 7125, or 80 behind Mainsail/Fluidd).
// Pages served over https can't reach the local network directly, so this goes through the Wi-Fi bridge.
import { BRIDGE_URL, bridgeStatus, wifiAllowed } from './fluidnc'
import { MachineError } from './base'

const BRIDGE_MISSING = 'Start the CNC Studio Wi-Fi Bridge on this computer first (Machine tab → Wi-Fi), then try again.'

export async function sendToMoonraker(host: string, port: number, filename: string, gcode: string, start: boolean, fetcher: typeof fetch = fetch): Promise<{ started: boolean; path: string }> {
  if (!/^[A-Za-z0-9.\-]{1,100}$/.test(host)) throw new MachineError('That does not look like a valid host name or IP address.')
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new MachineError('The port must be a number like 7125 or 80.')
  const form = new FormData()
  form.append('file', new Blob([gcode], { type: 'text/plain' }), filename)
  form.append('root', 'gcodes')
  if (start) form.append('print', 'true')
  const direct = wifiAllowed()
  if (!direct && !(await bridgeStatus())) throw new MachineError(BRIDGE_MISSING)
  const url = direct ? `http://${host}:${port}/server/files/upload` : `${BRIDGE_URL}/upload?host=${encodeURIComponent(host)}&port=${port}&path=/server/files/upload`
  let r: Response
  try { r = await fetcher(url, { method: 'POST', body: form }) } catch { throw new MachineError(`Could not reach the printer at ${host}:${port}. Check it's on and on the same network.`) }
  const text = await r.text()
  if (!r.ok) throw new MachineError(`The printer refused the file (HTTP ${r.status}). ${text.slice(0, 200)}`)
  let j: any = {}
  try { j = JSON.parse(text) } catch { /* not JSON */ }
  return { started: !!(j.print_started ?? j.result?.print_started), path: j.item?.path ?? j.result?.item?.path ?? filename }
}
