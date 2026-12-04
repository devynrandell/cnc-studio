import { afterEach, expect, test } from 'bun:test'
import { CATALOG, catalogFor, profileFromCatalog } from '../src/machine/catalog'
import { marlinChecksum, numbered, parseTemps } from '../src/machine/marlin'
import { sendJobTo } from '../src/machine/hosts'
import { validateMachine } from '../src/library'
import { POSTS } from '../src/cam/post'

test('every catalog model makes a valid machine profile', () => {
  const ids = new Set<string>()
  for (const m of CATALOG) {
    expect(ids.has(m.id)).toBe(false); ids.add(m.id)
    const p = profileFromCatalog(m)
    expect(validateMachine(p)).toEqual([])
    expect(p.kind).toBe(m.kind); expect(p.travel_mm).toEqual(m.travel_mm); expect(p.catalog_id).toBe(m.id)
    expect(m.post in POSTS).toBe(true)
    expect(m.source).toMatch(/^https:\/\//)
    if (m.kind === 'laser') expect(p.laser!.power_w).toBeGreaterThan(0)
    if (m.kind === 'printer') expect(p.printer!.nozzle_mm).toBe(0.4)
  }
  for (const k of ['router', 'mill', 'laser', 'plasma', 'printer'] as const) expect(catalogFor(k).length).toBeGreaterThanOrEqual(4)
  const k2 = profileFromCatalog(CATALOG.find(m => m.id === 'creality-k2-plus')!)
  expect(k2.connection).toEqual({ method: 'moonraker', port: 4408 }); expect(k2.printer!.firmware).toBe('klipper')
  expect(profileFromCatalog(CATALOG.find(m => m.id === 'falcon2-pro-40w')!).laser!.power_w).toBe(40)
})

test('Marlin line numbers and checksums, temperature reports', () => {
  // checksum = XOR of every character before '*'
  expect(numbered(1, 'G28')).toBe(`N1 G28*${marlinChecksum('N1 G28')}`)
  expect(marlinChecksum('N3 T0')).toBe(57)
  expect(parseTemps('ok T:201.3 /210.0 B:59.8 /60.0 @:127 B@:0')).toEqual({ hotend: 201.3, hotend_target: 210, bed: 59.8, bed_target: 60 })
  expect(parseTemps('echo:busy: processing')).toBeNull()
})

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
test('OctoPrint, PrusaLink (through the bridge, with digest) and Moonraker requests', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const fake = (async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response('{}', { status: 201 }) }) as unknown as typeof fetch
  // OctoPrint (direct: no browser page here, so requests go straight to the machine)
  const o = await sendJobTo({ method: 'octoprint', host: '192.168.1.40', port: 80, api_key: 'K1' }, 'part.gcode', 'G28\n', true, fake)
  expect(o.started).toBe(true)
  expect(seen[0]!.url).toBe('http://192.168.1.40:80/api/files/local')
  expect((seen[0]!.init.headers as any)['X-Api-Key']).toBe('K1')
  const f = seen[0]!.init.body as FormData
  expect(f.get('print')).toBe('true'); expect((f.get('file') as File).name).toBe('part.gcode')
  await expect(sendJobTo({ method: 'octoprint', host: '192.168.1.40' }, 'a.gcode', '', true, fake)).rejects.toThrow(/API key/)
  // PrusaLink needs the bridge (digest sign-in): pretend the bridge 1.1.0 is running
  globalThis.fetch = (async () => Response.json({ app: 'cnc-studio-wifi-bridge', version: '1.1.0' })) as unknown as typeof fetch
  seen.length = 0
  const p = await sendJobTo({ method: 'prusalink', host: 'prusa-core-one.local', password: 'pw' }, 'my part.gcode', 'G28\n', false, fake)
  expect(p.where).toContain('my_part.gcode')
  const req = seen[0]!
  expect(req.url).toBe('http://127.0.0.1:8765/http?host=prusa-core-one.local&port=80&path=%2Fapi%2Fv1%2Ffiles%2Fusb%2Fmy_part.gcode')
  const h = req.init.headers as Record<string, string>
  expect(h['X-Bridge-Method']).toBe('PUT'); expect(h['Print-After-Upload']).toBe('?0'); expect(atob(h['X-Bridge-Digest']!)).toBe('maker:pw')
  // an old bridge is caught with a clear message
  globalThis.fetch = (async () => Response.json({ app: 'cnc-studio-wifi-bridge', version: '1.0.0' })) as unknown as typeof fetch
  await expect(sendJobTo({ method: 'prusalink', host: 'p.local', password: 'pw' }, 'a.gcode', '', false, fake)).rejects.toThrow(/too old/)
  // a refused password reads plainly
  globalThis.fetch = (async () => Response.json({ app: 'cnc-studio-wifi-bridge', version: '1.1.0' })) as unknown as typeof fetch
  const deny = (async () => new Response('', { status: 401 })) as unknown as typeof fetch
  await expect(sendJobTo({ method: 'prusalink', host: 'p.local', password: 'x' }, 'a.gcode', '', false, deny)).rejects.toThrow(/password/)
  await expect(sendJobTo({ method: 'file' }, 'a.gcode', '', false, fake)).rejects.toThrow(/Download/)
})

test('Studio: add from the catalog, set the connection, send a print to a Klipper printer', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const list = await s.catalog('printer')
  expect(list.every(m => m.kind === 'printer')).toBe(true)
  const m = await s.addCatalogMachine('creality-ender3-v3') as any
  expect(m.name).toBe('Creality Ender-3 V3'); expect(m.travel_mm).toEqual([220, 220, 250])
  expect(((await s.machines()) as any).active_id).toBe(m.id)
  await expect(s.setConnection({ method: 'moonraker', host: 'bad host!' })).rejects.toThrow(/IP address/)
  const after = await s.setConnection({ method: 'moonraker', host: ' 192.168.1.77 ', port: 7125 }) as any
  expect(after.connection).toEqual({ method: 'moonraker', host: '192.168.1.77', port: 7125 })
  // slice a small part and send it
  const { exportDoc, initKernel } = await import('../src/cad3d/kernel')
  void exportDoc; void initKernel
  const tri = (a: number[], b: number[], c: number[]) => [a, b, c]
  const cube = (w: number) => { const v = [[0, 0, 0], [w, 0, 0], [w, w, 0], [0, w, 0], [0, 0, w], [w, 0, w], [w, w, w], [0, w, w]]
    const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    return f.map(([a, b, c]) => tri(v[a!]!, v[b!]!, v[c!]!)) }
  const tris = cube(20)
  const buf = new ArrayBuffer(84 + tris.length * 50), dv = new DataView(buf)
  dv.setUint32(80, tris.length, true)
  tris.forEach((t, i) => t.forEach((p, k) => p.forEach((v, d) => dv.setFloat32(84 + i * 50 + 12 + k * 12 + d * 4, v, true))))
  const job = await s.printFile(new Uint8Array(buf), 'cube.stl', { filament: 'pla', quality: 'draft' }) as any
  expect(job.ok).toBe(true)
  const calls: string[] = []
  globalThis.fetch = (async (url: string) => { calls.push(String(url)); return Response.json({ result: { item: { path: 'cube.gcode' }, print_started: true } }, { status: 201 }) }) as unknown as typeof fetch
  const sent = await s.sendJob(job.job_id, true) as any
  expect(calls[0]).toBe('http://192.168.1.77:7125/server/files/upload')
  expect(sent.sent[0].started).toBe(true)
  // a machine without a network link says so
  await s.addCatalogMachine('bambu-a1')
  await expect(s.sendJob(job.job_id)).rejects.toThrow(/Download/)
}, 120000)

test('Studio: a catalog model loaded into an existing machine keeps its id and sign-in', async () => {
  const { Studio, MemoryStore } = await import('../src/studio/studio')
  const s = new Studio(new MemoryStore())
  const m = await s.addMachine('router') as any
  const prof = await s.catalogProfile('shapeoko5pro-4x4') as any
  expect(prof.travel_mm).toEqual([1237, 1237, 155]); expect(prof.spindle_rpm).toEqual([10000, 30000])
  const saved = await s.putMachineProfile({ ...prof, id: m.id }, m.id) as any
  expect(saved.id).toBe(m.id); expect(saved.catalog_id).toBe('shapeoko5pro-4x4'); expect(saved.connection.method).toBe('usb-grbl'); expect(saved.post).toBe('grbl')
  await expect(s.catalogProfile('nope')).rejects.toThrow(/not in the catalog/)
})
