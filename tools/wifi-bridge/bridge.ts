// CNC Studio Wi-Fi bridge: lets the CNC Studio website talk to a FluidNC machine on your local network.
// Browsers stop a secure (https) site from opening plain ws:// or http:// connections to your network, but they do let it
// reach this computer's own "localhost". This small program listens on localhost and relays to the machine.
//
// Safety: it only listens on this computer (127.0.0.1), only relays to local-network machines (192.168.x.x, 10.x.x.x,
// 172.16-31.x.x, *.local or a plain name like "fluidnc"), and only for pages of CNC Studio (or a local copy).
//
// Run:  ./cnc-studio-wifi-bridge        (or: bun bridge.ts)
export const VERSION = '1.1.0'
const PORT = Number(process.env.CNC_BRIDGE_PORT ?? 8765)

export function allowedOrigin(origin: string | null): boolean {
  if (!origin) return false
  try {
    const u = new URL(origin)
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true
    return u.protocol === 'https:' && /^cnc-studio--[a-z0-9-]+\.[a-z0-9-]+\.kinotic\.io$/.test(u.hostname)
  } catch { return false }
}

export function allowedTarget(host: string): boolean {
  const h = host.toLowerCase()
  if (!/^[a-z0-9.\-]{1,100}$/.test(h)) return false
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    if ([m[1], m[2], m[3], m[4]].some(x => Number(x) > 255)) return false
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)
  }
  return h.endsWith('.local') || !h.includes('.')
}

const cors = (origin: string | null): Record<string, string> => ({
  'Access-Control-Allow-Origin': origin ?? '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Api-Key, X-Bridge-Method, X-Bridge-Digest, Print-After-Upload, Overwrite',
  'Access-Control-Allow-Private-Network': 'true',
  'Vary': 'Origin',
})
const port = (v: string | null, d: number) => { const n = Number(v ?? d); return Number.isInteger(n) && n > 0 && n < 65536 ? n : d }

interface Up { url: string; target: WebSocket | null; queue: (string | Uint8Array)[] }

// headers passed on to the machine by the /http relay
const PASS = ['content-type', 'x-api-key', 'print-after-upload', 'overwrite']
const md5 = (s: string) => new Bun.CryptoHasher('md5').update(s).digest('hex')
/** The Authorization header for HTTP digest sign-in (RFC 7616, MD5, qop=auth) — PrusaLink uses it. */
export function digestHeader(www: string, user: string, pass: string, method: string, uri: string, cnonce = crypto.randomUUID().replace(/-/g, '').slice(0, 16), nc = '00000001'): string | null {
  if (!/^Digest\s/i.test(www)) return null
  const f: Record<string, string> = {}
  for (const m of www.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)) f[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? ''
  if (!f.realm || !f.nonce) return null
  const ha1 = md5(`${user}:${f.realm}:${pass}`), ha2 = md5(`${method}:${uri}`)
  const qop = (f.qop ?? '').split(',').map(x => x.trim()).includes('auth') ? 'auth' : ''
  const resp = qop ? md5(`${ha1}:${f.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${f.nonce}:${ha2}`)
  let h = `Digest username="${user}", realm="${f.realm}", nonce="${f.nonce}", uri="${uri}", response="${resp}"`
  if (f.algorithm) h += `, algorithm=${f.algorithm}`
  if (f.opaque) h += `, opaque="${f.opaque}"`
  if (qop) h += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`
  return h
}

export function startBridge(listenPort = PORT, log: (s: string) => void = console.log) {
  const server = Bun.serve<Up, never>({
    hostname: '127.0.0.1',
    port: listenPort,
    async fetch(req, srv) {
      const url = new URL(req.url)
      const origin = req.headers.get('origin')
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: allowedOrigin(origin) ? cors(origin) : {} })
      if (url.pathname === '/health') return Response.json({ ok: true, app: 'cnc-studio-wifi-bridge', version: VERSION }, { headers: allowedOrigin(origin) ? cors(origin) : {} })
      if (!allowedOrigin(origin)) return new Response('Only CNC Studio may use this bridge.', { status: 403 })
      const host = url.searchParams.get('host') ?? ''
      if (!allowedTarget(host)) return new Response('Only machines on your local network can be reached through the bridge.', { status: 400, headers: cors(origin) })
      if (url.pathname === '/ws') {
        const target = `ws://${host}:${port(url.searchParams.get('port'), 81)}`
        const ok = srv.upgrade(req, { data: { url: target, target: null, queue: [] } as Up, headers: cors(origin) })
        if (!ok) return new Response('Expected a WebSocket.', { status: 400, headers: cors(origin) })
        return undefined as unknown as Response
      }
      if (url.pathname === '/http' && req.method === 'POST') {
        // general relay: method from X-Bridge-Method, a few safe headers passed on, optional digest sign-in
        const path = url.searchParams.get('path') ?? '/'
        if (!/^\/[\w\-/.%~]{0,200}$/.test(path)) return new Response('Bad path.', { status: 400, headers: cors(origin) })
        const method = (req.headers.get('x-bridge-method') ?? 'POST').toUpperCase()
        if (!['GET', 'POST', 'PUT'].includes(method)) return new Response('Bad method.', { status: 400, headers: cors(origin) })
        const target = `http://${host}:${port(url.searchParams.get('port'), 80)}${path}`
        const headers: Record<string, string> = {}
        for (const k of PASS) { const v = req.headers.get(k); if (v) headers[k] = v }
        const body = method === 'GET' ? undefined : await req.arrayBuffer()
        let cred: [string, string] | null = null
        const dg = req.headers.get('x-bridge-digest')
        if (dg) { try { const t = atob(dg); const i = t.indexOf(':'); cred = [decodeURIComponent(escape(t.slice(0, i))), decodeURIComponent(escape(t.slice(i + 1)))] } catch { /* bad header */ } }
        try {
          let r = await fetch(target, { method, headers, body, signal: AbortSignal.timeout(120_000) })
          if (r.status === 401 && cred) {
            const h = digestHeader(r.headers.get('www-authenticate') ?? '', cred[0], cred[1], method, path)
            if (h) r = await fetch(target, { method, headers: { ...headers, Authorization: h }, body, signal: AbortSignal.timeout(120_000) })
          }
          log(`${method} ${host}${path}: HTTP ${r.status}`)
          return new Response(await r.arrayBuffer(), { status: r.status, headers: cors(origin) })
        } catch (e) {
          return new Response(`Could not reach ${host}: ${(e as Error).message}`, { status: 502, headers: cors(origin) })
        }
      }
      if (url.pathname === '/upload' && req.method === 'POST') {
        const path = url.searchParams.get('path') ?? '/upload'
        if (!/^\/[\w\-/.]{0,100}$/.test(path)) return new Response('Bad path.', { status: 400, headers: cors(origin) })
        try {
          const r = await fetch(`http://${host}:${port(url.searchParams.get('port'), 80)}${path}`, {
            method: 'POST', body: await req.arrayBuffer(), headers: { 'Content-Type': req.headers.get('content-type') ?? 'application/octet-stream' },
            signal: AbortSignal.timeout(60000),
          })
          log(`upload to ${host}: HTTP ${r.status}`)
          return new Response(await r.arrayBuffer(), { status: r.status, headers: cors(origin) })
        } catch (e) {
          return new Response(`Could not reach ${host}: ${(e as Error).message}`, { status: 502, headers: cors(origin) })
        }
      }
      return new Response('Not found.', { status: 404, headers: cors(origin) })
    },
    websocket: {
      open(ws) {
        const target = ws.data.url
        log(`connecting to ${target}`)
        const t = new WebSocket(target)
        t.binaryType = 'arraybuffer'
        ws.data.target = t
        t.onopen = () => { for (const m of ws.data.queue) t.send(m); ws.data.queue = []; log(`connected to ${target}`) }
        t.onmessage = ev => ws.send(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data as ArrayBuffer))
        t.onclose = () => { try { ws.close() } catch { /* already closed */ } }
        t.onerror = () => { log(`could not reach ${target}`); try { ws.close(1011, 'machine unreachable') } catch { /* */ } }
      },
      message(ws, msg) {
        const t = ws.data.target
        const m = typeof msg === 'string' ? msg : new Uint8Array(msg)
        if (t && t.readyState === WebSocket.OPEN) t.send(m)
        else ws.data.queue.push(m)
      },
      close(ws) { try { ws.data.target?.close() } catch { /* */ } },
    },
  })
  return server
}

if (import.meta.main) {
  startBridge()
  console.log(`CNC Studio Wi-Fi bridge ${VERSION} is running. Leave this window open while you use your machine over Wi-Fi.`)
  console.log(`(listening on http://127.0.0.1:${PORT} — only CNC Studio can use it, and only to reach machines on your network)`)
}
