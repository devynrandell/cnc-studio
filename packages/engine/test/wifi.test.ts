import { afterAll, expect, test } from 'bun:test'
import { startBridge } from '../../../tools/wifi-bridge/bridge'
import { FluidNCClient, MachineError } from '../src/machine'

// the browser sends the page's Origin on every request; do the same here
const ORIGIN = 'https://cnc-studio--studio.devyn-randell.kinotic.io'
const RealWS = globalThis.WebSocket, realFetch = globalThis.fetch
globalThis.WebSocket = class extends RealWS { constructor(u: string | URL) { super(u, { headers: { Origin: ORIGIN } } as any) } } as any
globalThis.fetch = ((u: any, init: any = {}) => realFetch(u, { ...init, headers: { ...(init.headers ?? {}), Origin: ORIGIN } })) as any

let uploaded = ''
const fluidnc = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(req, srv) {
    if (new URL(req.url).pathname === '/upload') { const f = (await req.formData()).get('myfile') as File; uploaded = `${f.name}:${await f.text()}`; return new Response('ok') }
    srv.upgrade(req); return undefined as unknown as Response
  },
  websocket: {
    message(ws, m) {
      const s = String(m)
      if (s === '?') ws.send('<Idle|MPos:1.000,2.000,3.000|FS:0,0|WCO:0,0,0>\n')
      else if (s.startsWith('$SD/Run=')) ws.send('ok\n')
      else ws.send('PING:1\nok\n')
    },
  },
})
const bridge = startBridge(0, () => {})
afterAll(() => { fluidnc.stop(true); bridge.stop(true); globalThis.WebSocket = RealWS; globalThis.fetch = realFetch })

test('FluidNC over Wi-Fi through the bridge: status, commands, SD upload and run', async () => {
  const c = new FluidNCClient('localhost', fluidnc.port, fluidnc.port, '/upload', '/', '', 3000, `http://127.0.0.1:${bridge.port}`)
  await c.connect()
  const st = await c.status()
  expect([st.state, st.mpos]).toEqual(['Idle', [1, 2, 3]])
  expect(await c.sendLine('G0 X5')).toEqual(['ok'])
  const path = await c.upload('job.nc', 'G21\nG0 X1\n')
  expect(uploaded).toBe('job.nc:G21\nG0 X1\n')
  await c.runJob(path)
  await c.disconnect()
})

test('a clear message when the bridge is not running', async () => {
  const c = new FluidNCClient('fluidnc.local', 81, 80, '/upload', '/', '', 1000, 'http://127.0.0.1:1')
  await expect(c.connect()).rejects.toBeInstanceOf(MachineError)
  await expect(c.connect()).rejects.toThrow("Wi-Fi bridge isn't running")
})
