import { afterAll, expect, test } from 'bun:test'
import { allowedOrigin, allowedTarget, startBridge } from './bridge'

test('only CNC Studio pages and local-network machines', () => {
  expect(allowedOrigin('https://cnc-studio--studio.devyn-randell.kinotic.io')).toBe(true)
  expect(allowedOrigin('http://localhost:5173')).toBe(true)
  expect(allowedOrigin('https://evil.example.com')).toBe(false)
  expect(allowedOrigin('http://cnc-studio--studio.devyn-randell.kinotic.io')).toBe(false)
  for (const h of ['192.168.1.50', '10.0.0.7', '172.20.1.1', 'fluidnc.local', 'fluidnc']) expect(allowedTarget(h)).toBe(true)
  for (const h of ['8.8.8.8', 'example.com', '172.32.0.1', '192.168.1.300', 'a b']) expect(allowedTarget(h)).toBe(false)
})

// a fake FluidNC: echoes 'ok' over WebSocket and accepts uploads
const machine = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(req, srv) {
    if (new URL(req.url).pathname === '/upload') return new Response(`got ${(await req.formData()).get('myfile') instanceof File ? 'file' : 'nothing'}`)
    srv.upgrade(req); return undefined as unknown as Response
  },
  websocket: { message(ws, m) { ws.send(`echo:${String(m).trim()}`) } },
})
const bridge = startBridge(0, () => {})
afterAll(() => { machine.stop(true); bridge.stop(true) })

test('relays WebSocket lines and SD uploads to the machine', async () => {
  // the fake machine listens on 127.0.0.1, which isn't a LAN address, so check the plumbing via a plain name mapped by hosts
  const origin = 'https://cnc-studio--studio.devyn-randell.kinotic.io'
  const bad = await fetch(`http://127.0.0.1:${bridge.port}/upload?host=8.8.8.8`, { method: 'POST', headers: { Origin: origin } })
  expect(bad.status).toBe(400)
  const noOrigin = await fetch(`http://127.0.0.1:${bridge.port}/upload?host=fluidnc`, { method: 'POST' })
  expect(noOrigin.status).toBe(403)
  const pre = await fetch(`http://127.0.0.1:${bridge.port}/health`, { method: 'OPTIONS', headers: { Origin: origin } })
  expect(pre.headers.get('access-control-allow-private-network')).toBe('true')
  // 'localhost' is a plain name (no dots) -> allowed as a local machine
  const form = new FormData(); form.append('myfile', new Blob(['G0 X1\n']), 'a.nc')
  const up = await fetch(`http://127.0.0.1:${bridge.port}/upload?host=localhost&port=${machine.port}`, { method: 'POST', body: form, headers: { Origin: origin } })
  expect(await up.text()).toBe('got file')
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/ws?host=localhost&port=${machine.port}`, { headers: { Origin: origin } } as any)
  const reply = await new Promise<string>((res, rej) => { ws.onopen = () => ws.send('?\n'); ws.onmessage = e => res(String(e.data)); ws.onerror = () => rej(new Error('ws')) })
  expect(reply).toBe('echo:?')
  ws.close()
})
