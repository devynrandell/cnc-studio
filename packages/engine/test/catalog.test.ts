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

test('equipment research: every machine is in the catalog with its figures', () => {
  const by = (id: string) => CATALOG.find(m => m.id === id)!
  // 20 routers, 63 mills, 21 plasma tables, 26 lasers, 34 printers from the research all have an entry
  const ids = ['stepcraft-q408', 'onefinity-elite-gen2-journeyman', 'shopbot-desktop-max', 'avid-pro60120', 'tormach-770mx', 'tormach-1500mx', 'syil-x9', 'dmg-cmx-1100v',
    'haas-vf-1', 'haas-vf-12-50', 'haas-vf-6ss', 'haas-umc-1000ss', 'haas-mini-mill-edu', 'haas-tm-3p', 'haas-vm-6', 'crossfire-pro-max', 'shopsabre-sidekick-8', 'torchmate-4505',
    'arclight-max-ultra-6x12', 'stv-sparx-pro10', 'xtool-f2-ultra-uv', 'commarker-b6', 'thunder-nova-63', 'trotec-speedy-100-cross', 'trotec-sp500', 'omtech-pro-3655',
    'bambu-h3c', 'prusa-core-one-plus-gen2', 'creality-k1-se', 'formlabs-fuse-1-plus', 'formlabs-form-4bl', 'elegoo-saturn-4-ultra-16k']
  for (const id of ids) expect(by(id)).toBeDefined()
  expect(CATALOG.filter(m => m.brand === 'Haas').length).toBe(60)
  expect(CATALOG.filter(m => m.brand === 'Formlabs').length).toBe(11)
  expect(CATALOG.filter(m => m.brand === 'STV').length).toBe(8)
  expect(CATALOG.length).toBeGreaterThanOrEqual(180)
  // figures: Haas VF-12 travel 150 × 32 × 30 in, Tormach 1500MX feeds 1200 IPM, STEPCRAFT Q.408 600 mm/s travel
  expect(by('haas-vf-12').travel_mm).toEqual([3810, 813, 762])
  expect(profileFromCatalog(by('tormach-1500mx')).max_feed_mm_min).toBe(30480)
  expect(profileFromCatalog(by('stepcraft-q408')).rapid_mm_min).toBe(36000)
  expect(by('crossfire-xr').travel_mm).toEqual([1219, 2438, 102]); expect(by('crossfire-xr').check).toBeUndefined()
  expect(profileFromCatalog(by('creality-k2-plus')).printer!.hotend_max_c).toBe(350)
  expect(profileFromCatalog(by('xtool-f2-ultra-uv')).laser).toMatchObject({ source: 'uv', galvo: true, power_w: 5 })
  expect(profileFromCatalog(by('formlabs-form-4')).printer!.process).toBe('resin')
  expect(by('shopbot-desktop').post).toBe('shopbot')
})

test('ShopBot OpenSBP output: unit check, speeds per second, arcs as moves', async () => {
  const { convertPost, postExtension } = await import('../src/cam/post')
  const g = '( part )\nG21 G90 G17 G94\nG54\nG0 Z10\nM3 S18000\nG4 P3\nG0 X10 Y0\nG1 Z-2 F600\nG1 X20 F1200\nG2 X30 Y0 I5 J0\nG0 Z10\nM5\nM30\n'
  const s = convertPost(g, 'shopbot')
  expect(postExtension('shopbot')).toBe('sbp')
  expect(s).toContain('IF %(25)=0 THEN GOTO UNIT_ERROR')
  expect(s).toContain('TR,18000'); expect(s).toContain('C6'); expect(s).toContain('PAUSE 3'); expect(s).toContain('C7')
  expect(s).toContain('J2,10,0'); expect(s).toContain('MS,10,10'); expect(s).toContain('MZ,-2'); expect(s).toContain('MS,20,20'); expect(s).toContain('M2,20,0')
  expect(s).toContain('M2,30,0'); expect(s).not.toMatch(/G[0-3] /)
  // the arc's middle passes over the top (CW from the left end around centre 25,0)
  expect(s).toMatch(/M2,25,5\b/)
})

test('resin and powder printers are not sliced; mills may have up to 1000 mm Z', async () => {
  const { planPrint, PrintError } = await import('../src/printer')
  const p = profileFromCatalog(CATALOG.find(m => m.id === 'formlabs-form-4')!)
  expect(() => planPrint({} as any, 10, p)).toThrow(/resin printer/)
  expect(() => planPrint({} as any, 10, p)).toThrow(PrintError)
  expect(validateMachine({ ...profileFromCatalog(CATALOG.find(m => m.id === 'haas-vf-6')!) })).toEqual([])
  const r = profileFromCatalog(CATALOG.find(m => m.id === 'stepcraft-d420')!)
  expect(validateMachine({ ...r, travel_mm: [298, 415, 1200] }).join()).toMatch(/Z travel/)
})

test('every make: Glowforge range, hobby to industrial, and a Generic setup for each controller', () => {
  const by = (id: string) => CATALOG.find(m => m.id === id)
  for (const id of ['glowforge-basic', 'glowforge-plus', 'glowforge-pro', 'glowforge-plus-hd', 'glowforge-pro-hd', 'glowforge-spark', 'glowforge-aura',
    'inventables-x-carve-pro-4-4', 'laguna-tools-smartshop-m-4-8', 'thermwood-model-63-5-40', 'biesse-rover-multi-go-n-g-4300-2205', 'fanuc-robodrill-d21mib5-plus',
    'hurco-vm10i', 'okuma-genos-m560-v', 'swift-cut-pro-3000', 'epilog-laser-fusion-pro-48', 'universal-laser-systems-pls6-150d', 'trumpf-trulaser-1030-fiber',
    'elegoo-neptune-4-max', 'qidi-x-max-3', 'stratasys-f900', 'eos-m-290']) expect(by(id), id).toBeDefined()
  const gf = profileFromCatalog(by('glowforge-pro')!)
  expect(gf.laser).toMatchObject({ source: 'co2', power_w: 45 }); expect(gf.travel_mm).toEqual([495, 279, 50]); expect(gf.connection!.method).toBe('file')
  // Haas now carries the current spindle speeds
  expect(profileFromCatalog(by('haas-vf-2')!).spindle_rpm).toEqual([100, 8100]); expect(profileFromCatalog(by('haas-vf-2ss')!).spindle_rpm).toEqual([100, 12000])
  // a Generic setup in every type, listed first
  for (const k of ['router', 'mill', 'laser', 'plasma', 'printer'] as const) {
    const list = catalogFor(k)
    expect(list[0]!.brand).toBe('Generic (not listed)')
  }
  expect(by('generic-printer-klipper-printer-moonraker')!.connection).toBe('moonraker')
  expect(CATALOG.length).toBeGreaterThanOrEqual(500)
})
