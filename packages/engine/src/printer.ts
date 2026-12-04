// FDM 3D printing: STL/OBJ import, slicing (walls, top/bottom skins, infill, supports, skirt/brim), filament presets,
// Marlin/Klipper G-code, checks, a layer preview and the toolpath for the viewer.
//
// Coordinates: millimetres, the model is centred on the bed (or on X0 Y0 for printers whose origin is the bed centre)
// and sits on Z0.
import { Region, type Ring } from './geom'
import type { MachineProfile } from './library'
import type { CheckResult } from './safety'
import { pyRound } from './util'

export class PrintError extends Error { constructor(m: string) { super(m); this.name = 'PrintError' } }

// ------------------------------------------------------------------------------------------------ meshes
/** Triangles as a flat array: x0 y0 z0 x1 y1 z1 x2 y2 z2 per triangle. */
export type Mesh = Float32Array

export function parseStl(data: ArrayBuffer | Uint8Array): Mesh {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  if (u8.byteLength >= 84) {
    const n = dv.getUint32(80, true)
    if (84 + n * 50 === u8.byteLength) {
      const out = new Float32Array(n * 9)
      for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true)
      return out
    }
  }
  const text = new TextDecoder().decode(u8)
  if (!/^\s*solid/i.test(text) || !/vertex/i.test(text)) throw new PrintError("That file doesn't look like an STL model.")
  const v = [...text.matchAll(/vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g)].map(m => [+m[1]!, +m[2]!, +m[3]!])
  if (v.length < 3 || v.length % 3) throw new PrintError('That STL file is damaged (its triangles are incomplete).')
  return Float32Array.from(v.flat())
}

export function parseObj(text: string): Mesh {
  const verts: number[][] = [], out: number[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim().split(/\s+/)
    if (t[0] === 'v') verts.push([+t[1]!, +t[2]!, +t[3]!])
    else if (t[0] === 'f') {
      const idx = t.slice(1).map(s => { const i = parseInt(s.split('/')[0]!, 10); return i < 0 ? verts.length + i : i - 1 })
      for (let k = 1; k + 1 < idx.length; k++) for (const i of [idx[0]!, idx[k]!, idx[k + 1]!]) { const p = verts[i]; if (!p) throw new PrintError('That OBJ file is damaged.'); out.push(...p) }
    }
  }
  if (!out.length) throw new PrintError("That OBJ file has no faces to print.")
  return Float32Array.from(out)
}

export function importModel(data: Uint8Array, filename: string): Mesh {
  const ext = filename.toLowerCase().split('.').pop()
  if (ext === 'stl') return parseStl(data)
  if (ext === 'obj') return parseObj(new TextDecoder().decode(data))
  throw new PrintError('Choose an STL or OBJ file (3MF and STEP are coming).')
}

export function meshBounds(m: Mesh): [number, number, number, number, number, number] {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let i = 0; i < m.length; i += 3) for (let k = 0; k < 3; k++) { const v = m[i + k]!; if (v < b[k]!) b[k] = v; if (v > b[k + 3]!) b[k + 3] = v }
  return b as any
}

export interface Placement { scale?: number; rotate_deg?: number; unit?: 'mm' | 'in' }
/** Scale, spin about Z, drop onto the bed and centre on (cx, cy). */
export function placeMesh(m: Mesh, cx: number, cy: number, p: Placement = {}): Mesh {
  const s = (p.scale ?? 1) * (p.unit === 'in' ? 25.4 : 1)
  if (!(s > 0.001 && s < 1000)) throw new PrintError('Scale must be more than 0.')
  const a = ((p.rotate_deg ?? 0) * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a)
  const out = new Float32Array(m.length)
  for (let i = 0; i < m.length; i += 3) { const x = m[i]! * s, y = m[i + 1]! * s; out[i] = x * c - y * sn; out[i + 1] = x * sn + y * c; out[i + 2] = m[i + 2]! * s }
  const b = meshBounds(out)
  const dx = cx - (b[0] + b[3]) / 2, dy = cy - (b[1] + b[4]) / 2, dz = -b[2]
  for (let i = 0; i < out.length; i += 3) { out[i]! += dx; out[i + 1]! += dy; out[i + 2]! += dz }
  return out
}

/** The model's cross-section at height z (even-odd, so closed shells and holes come out right). */
export function sliceMesh(m: Mesh, z: number): Region {
  const segs: [number, number, number, number][] = []
  const key = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`
  for (let i = 0; i < m.length; i += 9) {
    const zs = [m[i + 2]!, m[i + 5]!, m[i + 8]!]
    if ((zs[0]! < z && zs[1]! < z && zs[2]! < z) || (zs[0]! >= z && zs[1]! >= z && zs[2]! >= z)) continue
    const pts: [number, number][] = []
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
      let ia = i + a * 3, ib = i + b * 3
      if ((m[ia + 2]! >= z) === (m[ib + 2]! >= z)) continue
      // same edge from either triangle -> same float result
      if (m[ia]! > m[ib]! || (m[ia] === m[ib] && (m[ia + 1]! > m[ib + 1]! || (m[ia + 1] === m[ib + 1] && m[ia + 2]! > m[ib + 2]!)))) [ia, ib] = [ib, ia]
      const t = (z - m[ia + 2]!) / (m[ib + 2]! - m[ia + 2]!)
      pts.push([m[ia]! + (m[ib]! - m[ia]!) * t, m[ia + 1]! + (m[ib + 1]! - m[ia + 1]!) * t])
    }
    if (pts.length === 2) segs.push([pts[0]![0], pts[0]![1], pts[1]![0], pts[1]![1]])
  }
  if (!segs.length) return Region.empty()
  const at = new Map<string, number[]>()
  segs.forEach((s, i) => { for (const k of [key(s[0], s[1]), key(s[2], s[3])]) { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]) } })
  const used = new Uint8Array(segs.length)
  const rings: Ring[] = []
  for (let s0 = 0; s0 < segs.length; s0++) {
    if (used[s0]) continue
    used[s0] = 1
    const ring: Ring = [[segs[s0]![0], segs[s0]![1]], [segs[s0]![2], segs[s0]![3]]]
    for (;;) {
      const [x, y] = ring[ring.length - 1]!
      const next = (at.get(key(x, y)) ?? []).find(j => !used[j])
      if (next === undefined) break
      used[next] = 1
      const s = segs[next]!
      ring.push(key(s[0], s[1]) === key(x, y) ? [s[2], s[3]] : [s[0], s[1]])
    }
    if (ring.length >= 4) rings.push(ring)
  }
  return Region.fromRingsEvenOdd(rings).simplify(0.005)
}

// ------------------------------------------------------------------------------------------------ filaments
export interface Filament {
  key: string; name: string; hotend_c: number; bed_c: number; fan_pct: number; density: number
  /** speed factor vs PLA */ speed: number; first_layer_c?: number; note?: string; needs_enclosure?: boolean; direct_drive_only?: boolean
}
export const FILAMENTS: Filament[] = [
  { key: 'pla', name: 'PLA', hotend_c: 205, bed_c: 60, fan_pct: 100, density: 1.24, speed: 1 },
  { key: 'pla_plus', name: 'PLA+ / tough PLA', hotend_c: 215, bed_c: 60, fan_pct: 100, density: 1.24, speed: 1 },
  { key: 'petg', name: 'PETG', hotend_c: 235, bed_c: 80, fan_pct: 40, density: 1.27, speed: 0.8, note: 'PETG sticks very hard to a smooth PEI or glass bed — use glue stick as a release layer.' },
  { key: 'abs', name: 'ABS', hotend_c: 245, bed_c: 100, fan_pct: 0, density: 1.04, speed: 0.9, needs_enclosure: true, note: 'ABS warps and gives off fumes — print in an enclosure in a ventilated room.' },
  { key: 'asa', name: 'ASA', hotend_c: 250, bed_c: 100, fan_pct: 15, density: 1.07, speed: 0.9, needs_enclosure: true, note: 'ASA gives off fumes — print in an enclosure in a ventilated room.' },
  { key: 'tpu', name: 'TPU (flexible)', hotend_c: 225, bed_c: 50, fan_pct: 60, density: 1.21, speed: 0.4, direct_drive_only: true, note: 'Print TPU slowly; it jams in Bowden extruders.' },
  { key: 'nylon', name: 'Nylon', hotend_c: 255, bed_c: 80, fan_pct: 0, density: 1.14, speed: 0.8, needs_enclosure: true, note: 'Dry nylon before printing — it soaks up moisture from the air.' },
]
export function resolveFilament(k: string): Filament {
  const n = (k || 'pla').toLowerCase().replace(/[\s+-]+/g, '_')
  const f = FILAMENTS.find(f => f.key === n) ?? FILAMENTS.find(f => n.startsWith(f.key)) ?? FILAMENTS.find(f => f.name.toLowerCase() === (k || '').toLowerCase())
  if (!f) throw new PrintError(`I don't have settings for '${k}'. Choose one of: ${FILAMENTS.map(f => f.name).join(', ')}.`)
  return f
}

// ------------------------------------------------------------------------------------------------ settings
export type Quality = 'draft' | 'normal' | 'fine'
export interface PrintOptions {
  filament?: string; quality?: Quality; layer_height_mm?: number; walls?: number; top_layers?: number; bottom_layers?: number
  infill_pct?: number; supports?: boolean; support_angle_deg?: number; adhesion?: 'skirt' | 'brim' | 'none'; brim_mm?: number
  hotend_c?: number; bed_c?: number; fan_pct?: number; speed_mm_s?: number; project_name?: string
}
const QUALITY: Record<Quality, number> = { draft: 0.28, normal: 0.2, fine: 0.12 }

export interface PrintPlan {
  ok: boolean; gcode: string; filename: string; layers: number; layer_height: number; est_time_s: number
  filament_m: number; filament_g: number; size_mm: [number, number, number]; settings: Required<Omit<PrintOptions, 'project_name' | 'speed_mm_s'>> & { speed_mm_s: number; line_width: number }
  filament: Filament; warnings: string[]; checks: CheckResult[]; blocking: string[]; overhang_mm2: number
  /** moves for the preview: [x, y, z, kind] kind 0 travel, 1 wall, 2 infill/skin, 3 support/skirt */ moves: Float32Array
}

// ------------------------------------------------------------------------------------------------ path helpers
type Path = { pts: Ring; closed: boolean; kind: 1 | 2 | 3; speed: number }
const ringsOf = (r: Region): Ring[] => r.polygons().flatMap(p => [p.outer, ...p.holes])

function fillLines(r: Region, spacing: number, angleDeg: number, offset = 0): Ring[] {
  if (r.isEmpty) return []
  const a = (angleDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  const rot = r.map(([x, y]) => [x * c + y * s, -x * s + y * c] as [number, number])
  const [x0, y0, x1, y1] = rot.bounds
  const lines: Ring[] = []
  const start = Math.floor((y0 - offset) / spacing) * spacing + offset
  for (let y = start + spacing / 2; y < y1; y += spacing) lines.push([[x0 - 1, y], [x1 + 1, y]])
  return rot.clipLines(lines).filter(l => l.length >= 2 && Math.hypot(l[l.length - 1]![0] - l[0]![0], l[l.length - 1]![1] - l[0]![1]) > spacing * 0.3)
    .map(l => l.map(([x, y]) => [x * c - y * s, x * s + y * c] as [number, number]))
}

/** Nearest-first order; open paths may be reversed, closed paths start at their nearest point. */
function orderPaths(paths: Path[], from: [number, number]): Path[] {
  const out: Path[] = []
  const left = paths.slice()
  let [px, py] = from
  while (left.length) {
    let bi = 0, bd = Infinity, bj = 0, rev = false
    for (let i = 0; i < left.length; i++) {
      const p = left[i]!
      if (p.closed) {
        const step = Math.max(1, Math.floor(p.pts.length / 64))
        for (let j = 0; j < p.pts.length; j += step) { const d = (p.pts[j]![0] - px) ** 2 + (p.pts[j]![1] - py) ** 2; if (d < bd) { bd = d; bi = i; bj = j; rev = false } }
      } else {
        const a = p.pts[0]!, b = p.pts[p.pts.length - 1]!
        const da = (a[0] - px) ** 2 + (a[1] - py) ** 2, db = (b[0] - px) ** 2 + (b[1] - py) ** 2
        if (da < bd) { bd = da; bi = i; rev = false; bj = 0 }
        if (db < bd) { bd = db; bi = i; rev = true; bj = 0 }
      }
    }
    const p = left.splice(bi, 1)[0]!
    let pts = p.pts
    if (p.closed) pts = [...pts.slice(bj), ...pts.slice(0, bj), pts[bj]!]
    else if (rev) pts = pts.slice().reverse()
    out.push({ ...p, pts })
    ;[px, py] = pts[pts.length - 1]!
  }
  return out
}

// ------------------------------------------------------------------------------------------------ slicing
export type Slicer = (z: number) => Region
export const meshSlicer = (m: Mesh): Slicer => z => sliceMesh(m, z)
/** A CNC Studio part (stacked prisms from Z0): its section at z is every layer that reaches above z. */
export const layerSlicer = (layers: { z: number; region: Region }[], dx: number, dy: number): Slicer => z => Region.unionAll(layers.filter(l => l.z > z).map(l => l.region.translate(dx, dy)))

export function planPrint(slice: Slicer, height: number, m: MachineProfile, opts: PrintOptions = {}): PrintPlan {
  if ((m.kind ?? 'router') !== 'printer' || !m.printer) throw new PrintError('The selected machine is not a 3D printer.')
  const pr = m.printer
  if (pr.process === 'resin' || pr.process === 'sls') throw new PrintError(`${m.name} is a ${pr.process === 'resin' ? 'resin' : 'powder (SLS)'} printer. CNC Studio slices for filament printers — download the STL and prepare it in the printer maker's software (PreForm, CHITUBOX…).`)
  const fil = resolveFilament(opts.filament ?? 'pla')
  const nozzle = pr.nozzle_mm
  const h = opts.layer_height_mm ?? Math.min(QUALITY[opts.quality ?? 'normal'], pyRound(nozzle * 0.75, 2))
  if (!(h >= 0.04 && h <= nozzle * 0.8 + 1e-9)) throw new PrintError(`Layer height must be between 0.04 and ${pyRound(nozzle * 0.8, 2)} mm for a ${nozzle} mm nozzle.`)
  const walls = opts.walls ?? 2, infill = opts.infill_pct ?? 15
  if (!(Number.isInteger(walls) && walls >= 1 && walls <= 10)) throw new PrintError('Walls must be a whole number from 1 to 10.')
  if (!(infill >= 0 && infill <= 100)) throw new PrintError('Infill must be between 0 and 100%.')
  const topN = opts.top_layers ?? Math.max(3, Math.ceil(0.8 / h)), botN = opts.bottom_layers ?? Math.max(3, Math.ceil(0.6 / h))
  const hot = opts.hotend_c ?? fil.hotend_c, bed = opts.bed_c ?? (pr.heated_bed ? fil.bed_c : 0), fan = opts.fan_pct ?? fil.fan_pct
  if (!(hot >= 150 && hot <= 320)) throw new PrintError('Nozzle temperature must be between 150 and 320 °C.')
  if (!(bed >= 0 && bed <= 130)) throw new PrintError('Bed temperature must be between 0 and 130 °C.')
  const w = pyRound(nozzle * 1.125, 3)
  const baseSpeed = Math.min(opts.speed_mm_s ?? 60 * fil.speed, m.max_feed_mm_min / 60)
  if (!(baseSpeed >= 5 && baseSpeed <= 600)) throw new PrintError('Print speed must be between 5 and 600 mm/s.')
  const sp = { wall: baseSpeed * 0.75, outer: baseSpeed * 0.5, infill: baseSpeed, skin: baseSpeed * 0.8, support: baseSpeed * 0.9, first: Math.min(25, baseSpeed * 0.5), travel: Math.min(150, m.rapid_mm_min / 60) }
  const nL = Math.floor((height + 1e-6) / h)
  if (nL < 1) throw new PrintError('The model is thinner than one layer.')
  if (nL > 5000) throw new PrintError('That model has too many layers. Use a thicker layer height or make it smaller.')
  const warnings: string[] = []
  if (fil.note) warnings.push(fil.note)

  // sections, inner (infill) areas
  const outlines: Region[] = []
  for (let i = 0; i < nL; i++) outlines.push(slice(i * h + h / 2).buffer(0))
  const inner = outlines.map(o => o.buffer(-(walls * w) + 0.15 * w, 8))
  // supports and overhangs
  const angle = ((opts.support_angle_deg ?? 50) * Math.PI) / 180
  const reach = h * Math.tan(angle)
  const over: Region[] = outlines.map((o, i) => (i === 0 ? Region.empty() : o.difference(outlines[i - 1]!.buffer(reach, 8)).buffer(-0.2, 4).buffer(0.2, 4)))
  const overhangArea = over.reduce((s, r) => s + r.area, 0)
  const supports: Region[] = outlines.map(() => Region.empty())
  if (opts.supports) {
    let carry = Region.empty()
    for (let i = nL - 2; i >= 0; i--) {
      carry = carry.union(i + 2 < nL ? over[i + 2]! : Region.empty())
      carry = carry.difference(outlines[i]!.buffer(0.6, 8))
      supports[i] = carry.buffer(-0.3, 4).buffer(0.3, 4)
      carry = supports[i]!
    }
  } else if (overhangArea > 40) {
    warnings.push('Parts of this model hang in the air with nothing under them. Turn on supports, or rotate it so it prints flatter.')
  }

  // per layer paths
  const layers: Path[][] = []
  for (let i = 0; i < nL; i++) {
    const o = outlines[i]!
    const paths: Path[] = []
    const first = i === 0
    for (let k = walls - 1; k >= 0; k--) {
      const shell = o.buffer(-(w / 2 + k * w), 8)
      for (const r of ringsOf(shell)) if (r.length >= 3) paths.push({ pts: r, closed: true, kind: 1, speed: first ? sp.first : k === 0 ? sp.outer : sp.wall })
    }
    const inn = inner[i]!
    if (!inn.isEmpty) {
      let above = Region.empty(), below = Region.empty()
      if (i + topN < nL) { above = inner[i + 1]!; for (let k = 2; k <= topN; k++) above = above.intersection(inner[i + k]!) }
      if (i >= botN) { below = inner[i - 1]!; for (let k = 2; k <= botN; k++) below = below.intersection(inner[i - k]!) }
      const sparse = inn.intersection(above).intersection(below).buffer(-w, 4).buffer(w, 4).intersection(inn)
      const solid = inn.difference(sparse)
      const ang = i % 2 ? 135 : 45
      for (const l of fillLines(solid, w, ang)) paths.push({ pts: l, closed: false, kind: 2, speed: first ? sp.first : sp.skin })
      if (infill > 0) for (const l of fillLines(sparse, (w * 100) / Math.max(infill, 1), ang)) paths.push({ pts: l, closed: false, kind: 2, speed: sp.infill })
    }
    if (!supports[i]!.isEmpty) for (const l of fillLines(supports[i]!, 2.5, 0)) paths.push({ pts: l, closed: false, kind: 3, speed: first ? sp.first : sp.support })
    layers.push(paths)
  }
  // adhesion
  const adhesion = opts.adhesion ?? 'skirt'
  const base0 = outlines[0]!.union(supports[0]!)
  if (adhesion === 'brim') {
    const n = Math.max(1, Math.round((opts.brim_mm ?? 5) / w))
    for (let k = n; k >= 1; k--) for (const r of base0.buffer(w * k - w / 2, 8).polygons().map(p => p.outer)) layers[0]!.unshift({ pts: r, closed: true, kind: 3, speed: sp.first })
  } else if (adhesion === 'skirt') {
    for (let k = 0; k < 2; k++) for (const r of base0.buffer(4 + k * w, 8).polygons().map(p => p.outer)) layers[0]!.unshift({ pts: r, closed: true, kind: 3, speed: sp.first })
  }
  if (base0.isEmpty) throw new PrintError('Nothing touches the bed: the model has no bottom layer.')
  const allBase = outlines.reduce((a, o) => Math.max(a, o.area), 0)
  if (adhesion !== 'brim' && base0.area < 0.05 * allBase) warnings.push('Only a small part of the model touches the bed, so it may come loose. Add a brim or rotate it.')

  // ------------------------------------------------------------------------- G-code
  const filArea = Math.PI * (pr.filament_mm / 2) ** 2
  const ePerMm = (lh: number) => ((w - lh) * lh + Math.PI * (lh / 2) ** 2) / filArea
  const dd = pr.direct_drive ?? true
  const retract = fil.key === 'tpu' ? (dd ? 0.5 : 2) : dd ? 0.8 : 5
  const L: string[] = []
  const f3 = (v: number) => { const r = pyRound(v, 3); return (Object.is(r, -0) ? 0 : r).toString() }
  const [W, D, Hmax] = [m.travel_mm[0]!, m.travel_mm[1]!, m.travel_mm[2]!]
  const ox = pr.origin_center ? -W / 2 : 0, oy = pr.origin_center ? -D / 2 : 0
  L.push(`; CNC Studio 3D print: ${opts.project_name ?? 'model'}`, `; printer: ${m.name}, ${nozzle} mm nozzle, filament ${fil.name}`,
    `; layer ${h} mm, ${walls} walls, ${infill}% infill, supports ${opts.supports ? 'on' : 'off'}, ${adhesion}`, `;LAYER_COUNT:${nL}`,
    'M107', `M140 S${bed}`, `M104 S${hot}`, 'G21', 'G90', 'M83', 'G28')
  if (bed > 0) L.push(`M190 S${bed}`)
  L.push(`M109 S${hot}`, 'G92 E0')
  // prime line along the front-left edge
  const px = ox + 3, py0 = oy + 20, py1 = oy + Math.min(D - 20, 120)
  L.push('; prime line', `G0 Z0.3 F600`, `G0 X${f3(px)} Y${f3(py0)} F6000`, `G1 Y${f3(py1)} E${f3((py1 - py0) * ePerMm(0.3) * 1.5)} F1500`,
    `G0 X${f3(px + 0.6)}`, `G1 Y${f3(py0)} E${f3((py1 - py0) * ePerMm(0.3) * 1.2)} F1500`, `G1 E-${retract} F2400`)
  let x = px + 0.6, y = py0, z = 0.3, retracted = true
  let tExtrude = 0, tTravel = 0, eTotal = 0
  const moves: number[] = []
  const travel = (nx: number, ny: number) => {
    const d = Math.hypot(nx - x, ny - y)
    if (d < 1e-4) return
    if (d > 2 && !retracted) { L.push(`G1 E-${retract} F2400`); retracted = true }
    L.push(`G0 X${f3(nx)} Y${f3(ny)} F${Math.round(sp.travel * 60)}`)
    tTravel += d / sp.travel
    moves.push(nx, ny, z, 0)
    x = nx; y = ny
  }
  const extrude = (nx: number, ny: number, mmps: number, lh: number, kind: number) => {
    const d = Math.hypot(nx - x, ny - y)
    if (d < 1e-4) return
    if (retracted) { L.push(`G1 E${retract} F2400`); retracted = false }
    const e = d * ePerMm(lh) * (kind === 3 ? 0.8 : 1)
    L.push(`G1 X${f3(nx)} Y${f3(ny)} E${e.toFixed(5)} F${Math.round(mmps * 60)}`)
    eTotal += e; tExtrude += d / mmps
    moves.push(nx, ny, z, kind)
    x = nx; y = ny
  }
  for (let i = 0; i < nL; i++) {
    const zz = pyRound((i + 1) * h, 4)
    L.push(`;LAYER:${i}`)
    if (!retracted) { L.push(`G1 E-${retract} F2400`); retracted = true }
    L.push(`G0 Z${f3(zz)} F600`)
    z = zz
    if (i === 1 && fan > 0) L.push(`M106 S${Math.round((fan / 100) * 255)}`)
    const lh = h
    const ordered = orderPaths(layers[i]!, [x - ox, y - oy])
    // small layers: slow down so each layer gets at least 8 s to cool
    let lt = 0
    for (const p of ordered) for (let k = 1; k < p.pts.length; k++) lt += Math.hypot(p.pts[k]![0] - p.pts[k - 1]![0], p.pts[k]![1] - p.pts[k - 1]![1]) / p.speed
    const slow = i > 0 && lt > 0 && lt < 8 ? lt / 8 : 1
    if (slow < 1) for (const p of ordered) p.speed = Math.max(8, p.speed * slow)
    let lastKind = -1
    for (const p of ordered) {
      if (p.kind !== lastKind) { L.push(`;TYPE:${p.kind === 1 ? 'WALL' : p.kind === 2 ? 'FILL' : i === 0 ? 'SKIRT' : 'SUPPORT'}`); lastKind = p.kind }
      travel(p.pts[0]![0] + ox, p.pts[0]![1] + oy)
      for (let k = 1; k < p.pts.length; k++) extrude(p.pts[k]![0] + ox, p.pts[k]![1] + oy, p.speed, lh, p.kind)
      if (p.closed) {
        const a = p.pts[0]!
        if (Math.hypot(a[0] + ox - x, a[1] + oy - y) > 1e-4) extrude(a[0] + ox, a[1] + oy, p.speed, lh, p.kind)
      }
    }
  }
  L.push('; end', 'M107', `G1 E-${retract + 1} F2400`, 'G91', 'G0 Z10 F600', 'G90', `G0 X${f3(ox + 5)} Y${f3(oy + D - 10)} F6000`, 'M104 S0', 'M140 S0', 'M84', '; done')

  // ------------------------------------------------------------------------- checks
  const c: CheckResult[] = []
  const add = (id: string, name: string, st: 'pass' | 'warn' | 'fail', detail: string, plain: string) => c.push({ id, name, status: st, detail, plain })
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity
  for (let k = 0; k < moves.length; k += 4) if (moves[k + 3]! > 0) { bx0 = Math.min(bx0, moves[k]!); bx1 = Math.max(bx1, moves[k]!); by0 = Math.min(by0, moves[k + 1]!); by1 = Math.max(by1, moves[k + 1]!) }
  const fits = bx0 >= ox - 0.01 && by0 >= oy - 0.01 && bx1 <= ox + W + 0.01 && by1 <= oy + D + 0.01
  add('print_bed', 'Fits on the bed', fits ? 'pass' : 'fail', `prints from (${pyRound(bx0 - ox, 1)}, ${pyRound(by0 - oy, 1)}) to (${pyRound(bx1 - ox, 1)}, ${pyRound(by1 - oy, 1)}) mm; bed ${W} x ${D} mm`,
    fits ? 'The model, skirt and supports fit on the bed.' : `It's bigger than the ${W} x ${D} mm bed. Scale it down or turn it.`)
  const tall = nL * h <= Hmax + 0.01
  add('print_height', 'Fits under the nozzle', tall ? 'pass' : 'fail', `${pyRound(nL * h, 2)} mm tall; printer max ${Hmax} mm`, tall ? 'The printer can reach the full height.' : `It's taller than the printer can go (${Hmax} mm). Scale it down or lay it on its side.`)
  add('print_hotend', 'Nozzle temperature', hot <= pr.hotend_max_c ? 'pass' : 'fail', `${hot} °C of ${pr.hotend_max_c} °C max`,
    hot <= pr.hotend_max_c ? `${fil.name} at ${hot} °C is within your hotend's range.` : `${fil.name} needs ${hot} °C, but your hotend is set to a ${pr.hotend_max_c} °C maximum.`)
  const bedOk = bed <= pr.bed_max_c && (pr.heated_bed || fil.bed_c <= 60)
  add('print_bed_temp', 'Bed temperature', bedOk ? (pr.heated_bed ? 'pass' : 'warn') : 'fail', pr.heated_bed ? `${bed} °C of ${pr.bed_max_c} °C max` : 'no heated bed',
    !pr.heated_bed ? (fil.bed_c <= 60 ? 'No heated bed: use glue or tape so the first layer sticks.' : `${fil.name} needs a heated bed.`) : bedOk ? 'The bed can reach this temperature.' : `${fil.name} needs ${bed} °C, more than your bed's ${pr.bed_max_c} °C.`)
  if (fil.direct_drive_only && !dd) add('print_extruder', 'Extruder', 'fail', 'Bowden extruder', `${fil.name} needs a direct-drive extruder; it buckles in a Bowden tube.`)
  if (fil.needs_enclosure) add('print_enclosure', 'Enclosure', 'warn', 'recommended', `${fil.name} prints best in an enclosure, with the room ventilated.`)
  add('print_overhang', 'Overhangs', overhangArea > 40 && !opts.supports ? 'warn' : 'pass', `${pyRound(overhangArea, 0)} mm² steeper than ${opts.support_angle_deg ?? 50}°`,
    overhangArea > 40 && !opts.supports ? 'Some parts hang in the air. Turn on supports or rotate the model.' : opts.supports ? 'Supports hold up the overhangs.' : 'Nothing hangs in the air.')
  add('print_firmware', 'G-code flavour', 'pass', `${pr.firmware === 'klipper' ? 'Klipper' : 'Marlin'}, relative extrusion (M83)`, 'Standard G-code your printer understands.')
  const blocking = c.filter(k => k.status === 'fail').map(k => k.plain)
  const len = eTotal / 1000
  const grams = (eTotal * filArea / 1000) * fil.density
  const safe = (opts.project_name ?? 'print').replace(/[^\w-]+/g, '_').slice(0, 40) || 'print'
  return {
    ok: blocking.length === 0, gcode: L.join('\n') + '\n', filename: `${safe}_${fil.key}_${String(h).replace('.', 'p')}mm.gcode`, layers: nL, layer_height: h,
    est_time_s: Math.round(tExtrude * 1.25 + tTravel * 1.1 + nL * 1.5 + (bed > 0 ? 180 : 60)), filament_m: pyRound(len, 2), filament_g: pyRound(grams, 1),
    size_mm: [pyRound(bx1 - bx0, 1), pyRound(by1 - by0, 1), pyRound(nL * h, 2)],
    settings: { filament: fil.key, quality: opts.quality ?? 'normal', layer_height_mm: h, walls, top_layers: topN, bottom_layers: botN, infill_pct: infill, supports: !!opts.supports,
      support_angle_deg: opts.support_angle_deg ?? 50, adhesion, brim_mm: opts.brim_mm ?? 5, hotend_c: hot, bed_c: bed, fan_pct: fan, speed_mm_s: pyRound(baseSpeed, 1), line_width: w },
    filament: fil, warnings: [...warnings, 'Watch the first layer go down — most failed prints fail there.'], checks: c, blocking, overhang_mm2: pyRound(overhangArea, 0),
    moves: Float32Array.from(moves),
  }
}

/** Slice a mesh (already placed) or a part. */
export function printMesh(mesh: Mesh, m: MachineProfile, opts: PrintOptions) {
  const b = meshBounds(mesh)
  if (!isFinite(b[0])) throw new PrintError('That model is empty.')
  return planPrint(meshSlicer(mesh), b[5] - b[2], m, opts)
}

/** Centre of the bed in part coordinates (before the origin shift). */
export const bedCentre = (m: MachineProfile): [number, number] => [m.travel_mm[0]! / 2, m.travel_mm[1]! / 2]

// ------------------------------------------------------------------------------------------------ preview + viewer
/** An isometric picture of the print: layers coloured by height, walls darker. RGBA, row 0 at the top. */
export function printPreview(plan: PrintPlan, px = 760) {
  const mv = plan.moves
  if (!mv.length) return { data: new Uint8ClampedArray(4 * 40 * 40).fill(255), width: 40, height: 40 }
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6)
  const proj = (x: number, y: number, z: number): [number, number] => [(x - y) * c, (x + y) * s - z * 1.1]
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
  for (let k = 0; k < mv.length; k += 4) if (mv[k + 3]! > 0) { const [u, v] = proj(mv[k]!, mv[k + 1]!, mv[k + 2]!); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v) }
  const sc = (px - 20) / Math.max(u1 - u0, v1 - v0, 1)
  const W = Math.max(40, Math.round((u1 - u0) * sc) + 20), H = Math.max(40, Math.round((v1 - v0) * sc) + 20)
  const img = new Uint8ClampedArray(W * H * 4)
  for (let i = 0; i < W * H; i++) { img[i * 4] = 22; img[i * 4 + 1] = 26; img[i * 4 + 2] = 32; img[i * 4 + 3] = 255 }
  const zTop = plan.size_mm[2] || 1
  let lx = 0, ly = 0, lz = 0
  for (let k = 0; k < mv.length; k += 4) {
    const x = mv[k]!, y = mv[k + 1]!, z = mv[k + 2]!, kind = mv[k + 3]!
    if (kind > 0) {
      const t = z / zTop
      const col = kind === 3 ? [150, 150, 150] : [70 + 150 * t, 160 - 40 * t, 230 - 150 * t].map(v => (kind === 1 ? v : v * 0.78))
      const [ua, va] = proj(lx, ly, lz), [ub, vb] = proj(x, y, z)
      const xa = (ua - u0) * sc + 10, ya = H - ((v1 - va) * sc + 10), xb = (ub - u0) * sc + 10, yb = H - ((v1 - vb) * sc + 10)
      const n = Math.max(1, Math.ceil(Math.hypot(xb - xa, yb - ya)))
      for (let q = 0; q <= n; q++) {
        const xi = Math.round(xa + ((xb - xa) * q) / n), yi = Math.round(ya + ((yb - ya) * q) / n)
        if (xi < 0 || yi < 0 || xi >= W || yi >= H) continue
        const o = ((H - 1 - yi) * W + xi) * 4
        img[o] = col[0]!; img[o + 1] = col[1]!; img[o + 2] = col[2]!
      }
    }
    lx = x; ly = y; lz = z
  }
  return { data: img, width: W, height: H }
}

/** Moves back out of CNC Studio print G-code (uses its ;TYPE: comments), for the viewer of a saved job. */
export function movesFromGcode(g: string): Float32Array {
  const out: number[] = []
  let x = 0, y = 0, z = 0, kind = 1
  for (const raw of g.split('\n')) {
    if (raw.startsWith(';TYPE:')) { const t = raw.slice(6); kind = t === 'WALL' ? 1 : t === 'FILL' ? 2 : 3; continue }
    if (raw[0] !== 'G' || (raw[1] !== '0' && raw[1] !== '1') || raw[2] !== ' ') continue
    let e = 0, moved = false
    for (const w of raw.split(' ').slice(1)) {
      const v = parseFloat(w.slice(1))
      if (w[0] === 'X') { x = v; moved = true } else if (w[0] === 'Y') { y = v; moved = true } else if (w[0] === 'Z') z = v; else if (w[0] === 'E') e = v
    }
    if (moved) out.push(x, y, z, e > 0 ? kind : 0)
  }
  return Float32Array.from(out)
}

/** The print as the toolpath viewer's data (travel / walls / infill). */
export function printToolpath(plan: Pick<PrintPlan, 'moves' | 'est_time_s' | 'filename' | 'size_mm' | 'layer_height'> & { filament: { name: string } }, m: MachineProfile, maxPoints = 80000) {
  const mv = plan.moves
  const n = mv.length / 4
  const step = Math.max(1, Math.ceil(n / maxPoints))
  const pts: number[][] = [], kinds: number[] = [], times: number[] = []
  const tPer = plan.est_time_s / Math.max(1, n)
  for (let i = 0; i < n; i++) {
    const kind = mv[i * 4 + 3]!
    if (i % step && i !== n - 1 && kind === mv[(i - 1) * 4 + 3]) continue
    pts.push([pyRound(mv[i * 4]!, 2), pyRound(mv[i * 4 + 1]!, 2), pyRound(mv[i * 4 + 2]!, 3)])
    kinds.push(kind === 0 ? 0 : kind === 1 ? 1 : 2)
    times.push(pyRound(i * tPer, 2))
  }
  return { unit: 'mm', mode: 'printer' as const, layer_height: plan.layer_height, events: [] as never[], stock: [m.travel_mm[0], m.travel_mm[1], plan.size_mm[2]], duration_s: plan.est_time_s, kind_legend: { 0: 'travel', 1: 'walls', 2: 'infill and supports' },
    programs: [{ file: plan.filename, tool: `${plan.filament.name} ${plan.layer_height} mm`, color: '#5ab0ff', points: pts, kinds, times, duration_s: plan.est_time_s }] }
}
