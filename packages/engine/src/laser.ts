// Laser engraving and cutting: material starting points, the job planner (vector cuts, raster fill engraving, photo
// engraving, material test grid), GRBL laser-mode G-code, safety checks and a burn preview.
//
// Coordinates: X0 Y0 is the lower-left corner of the job (set the laser's work origin there, or use Frame to place it).
// GRBL laser mode ($32=1) is assumed: G0 moves never fire, and with M4 the power follows the speed in corners.
import { Region, type Ring } from './geom'
import type { LaserSettings, LaserSource, MachineProfile } from './library'
import type { CheckResult } from './safety'
import { pyRound } from './util'

// ------------------------------------------------------------------------------------------------ materials
export interface LaserMaterial {
  key: string; name: string; aliases: string[]
  /** starting point for a 10 W optical diode: speed mm/min and power % */
  engrave: { speed: number; power: number }
  /** cutting: speed, power % and how deep one pass goes (mm), or null if this laser type can't cut it */
  cut: { speed: number; power: number; mm_per_pass: number } | null
  /** laser types that can cut it (others may only engrave) */
  cut_sources?: LaserSource[]
  note?: string
}

export const LASER_MATERIALS: LaserMaterial[] = [
  { key: 'plywood', name: 'Plywood (birch, poplar)', aliases: ['plywood', 'ply', 'birch'], engrave: { speed: 3000, power: 40 }, cut: { speed: 300, power: 100, mm_per_pass: 1.5 } },
  { key: 'hardwood', name: 'Hardwood (maple, walnut, oak, cherry)', aliases: ['hardwood', 'maple', 'walnut', 'oak', 'cherry', 'ash', 'beech'], engrave: { speed: 2500, power: 45 }, cut: { speed: 250, power: 100, mm_per_pass: 1.0 } },
  { key: 'pine', name: 'Softwood (pine, basswood, cedar)', aliases: ['pine', 'softwood', 'basswood', 'cedar', 'fir', 'spruce', 'balsa'], engrave: { speed: 3500, power: 35 }, cut: { speed: 300, power: 100, mm_per_pass: 1.5 } },
  { key: 'mdf', name: 'MDF', aliases: ['mdf', 'hdf'], engrave: { speed: 3000, power: 35 }, cut: { speed: 250, power: 100, mm_per_pass: 1.0 } },
  { key: 'cardboard', name: 'Cardboard / card stock', aliases: ['cardboard', 'card', 'cardstock', 'chipboard', 'paper'], engrave: { speed: 6000, power: 15 }, cut: { speed: 1200, power: 60, mm_per_pass: 2.0 } },
  { key: 'leather', name: 'Leather (vegetable tanned)', aliases: ['leather', 'veg tan'], engrave: { speed: 3000, power: 30 }, cut: { speed: 300, power: 100, mm_per_pass: 1.0 },
    note: 'Real leather only — never faux/PU or chrome-tanned leather.' },
  { key: 'felt', name: 'Felt / cotton fabric', aliases: ['felt', 'fabric', 'cotton', 'wool', 'denim'], engrave: { speed: 5000, power: 15 }, cut: { speed: 1200, power: 50, mm_per_pass: 2.0 } },
  { key: 'cork', name: 'Cork', aliases: ['cork'], engrave: { speed: 4000, power: 25 }, cut: { speed: 600, power: 100, mm_per_pass: 1.5 } },
  { key: 'acrylic', name: 'Acrylic (cast, opaque/dark for diode)', aliases: ['acrylic', 'plexiglass', 'perspex', 'pmma', 'plexi'], engrave: { speed: 2000, power: 50 },
    cut: { speed: 150, power: 100, mm_per_pass: 0.6 }, note: 'A diode laser cannot cut clear, white or blue acrylic (the light passes through). CO2 cuts all colours.' },
  { key: 'slate', name: 'Slate / stone / tile (engrave)', aliases: ['slate', 'stone', 'tile', 'marble', 'granite'], engrave: { speed: 2000, power: 70 }, cut: null },
  { key: 'anodized_aluminium', name: 'Anodized aluminium (engrave)', aliases: ['anodized', 'anodised', 'anodized aluminium', 'anodized aluminum'], engrave: { speed: 1500, power: 80 }, cut: null },
  { key: 'glass', name: 'Glass (CO2 engrave)', aliases: ['glass', 'mirror'], engrave: { speed: 2000, power: 30 }, cut: null, note: 'Glass is engraved by CO2 lasers; a diode needs a dark coating.' },
]

/** Materials a hobby laser must never burn (fumes or fire). */
export const LASER_FORBIDDEN: Record<string, string> = {
  pvc: 'PVC releases chlorine gas when lasered — it harms you and corrodes the machine. Never laser PVC or vinyl.',
  vinyl: 'Vinyl (PVC) releases chlorine gas when lasered. Never laser it.',
  'faux leather': 'Faux/PU leather usually contains PVC, which releases chlorine gas. Never laser it.',
  polycarbonate: 'Polycarbonate (Lexan) burns and discolours instead of cutting, and gives off harmful fumes.',
  lexan: 'Polycarbonate (Lexan) burns and discolours instead of cutting, and gives off harmful fumes.',
  abs: 'ABS melts and gives off cyanide-containing fumes when lasered.',
  hdpe: 'HDPE melts into flaming drips rather than cutting — a fire risk.',
  polystyrene: 'Polystyrene foam catches fire easily under a laser.',
  styrofoam: 'Styrofoam catches fire easily under a laser.',
  fiberglass: 'Fiberglass gives off toxic fumes from its resin and does not cut cleanly.',
  'carbon fiber': 'Coated carbon fiber gives off harmful fumes.',
  ptfe: 'PTFE (Teflon) gives off toxic fluorine fumes.',
  teflon: 'PTFE (Teflon) gives off toxic fluorine fumes.',
}

export class LaserError extends Error { constructor(m: string) { super(m); this.name = 'LaserError' } }

export function resolveLaserMaterial(name: string): LaserMaterial {
  const n = (name || '').trim().toLowerCase().replace(/_/g, ' ')
  for (const [bad, why] of Object.entries(LASER_FORBIDDEN)) if (n.includes(bad)) throw new LaserError(why)
  const key = n.replace(/ /g, '_')
  const hit = LASER_MATERIALS.find(m => m.key === key) ?? LASER_MATERIALS.find(m => m.aliases.includes(n))
    ?? LASER_MATERIALS.find(m => m.aliases.some(a => a.length > 2 && n.split(/[\s,()/-]+/).includes(a)))
  if (hit) return hit
  if (/alumin|steel|metal|brass|copper/.test(n)) throw new LaserError("A hobby laser can't cut metal. Anodized aluminium can be engraved — choose 'Anodized aluminium'.")
  throw new LaserError(`I don't have laser settings for '${name}'. Choose one of: ${LASER_MATERIALS.map(m => m.name).join(', ')}.`)
}

/** Effective power relative to a 10 W optical diode (CO2 watts cut less per watt than a diode's optical watts). */
const powerFactor = (l: LaserSettings) => (l.power_w * ((l.source ?? 'diode') === 'co2' ? 0.6 : (l.source === 'fiber' || l.source === 'uv' ? 0.5 : 1))) / 10

export interface LaserRecipe { feed: number; power_pct: number; passes: number; s: number }
/** Starting settings for this laser, material and thickness. More power -> faster (capped at the machine's top speed). */
export function laserRecipes(mat: LaserMaterial, m: MachineProfile, thickness: number) {
  const l = m.laser!
  const k = powerFactor(l)
  const cap = (v: number) => Math.max(60, Math.min(m.max_feed_mm_min, Math.round(v / 10) * 10))
  const S = (pct: number) => Math.round((l.s_max * pct) / 100)
  const engrave: LaserRecipe = { feed: cap(mat.engrave.speed * Math.max(0.3, k)), power_pct: mat.engrave.power, passes: 1, s: S(mat.engrave.power) }
  const notes: string[] = []
  let cut: LaserRecipe | null = null
  const source = l.source ?? 'diode'
  if (mat.cut && (!mat.cut_sources || mat.cut_sources.includes(source))) {
    // depth per pass grows with power, speed stays near the material's best (slower is more char, not much deeper)
    const perPass = mat.cut.mm_per_pass * Math.max(0.3, Math.min(4, k))
    const passes = Math.max(1, Math.ceil(thickness / perPass - 1e-6))
    cut = { feed: cap(mat.cut.speed * Math.max(0.5, Math.min(3, k))), power_pct: mat.cut.power, passes, s: S(mat.cut.power) }
  }
  if (mat.note) notes.push(mat.note)
  return { engrave, cut, notes }
}

// ------------------------------------------------------------------------------------------------ G-code writer
class LaserProg {
  lines: string[] = []
  x = 0; y = 0
  burnLen = 0; travelLen = 0; burnTime = 0; travelTime = 0
  segs: { x0: number; y0: number; x1: number; y1: number; s: number; f: number }[] = []
  constructor(private m: MachineProfile) {}
  private f3 = (v: number) => { const r = pyRound(v, 3); return (Object.is(r, -0) ? 0 : r).toString() }
  travel(x: number, y: number) {
    const d = Math.hypot(x - this.x, y - this.y)
    if (d < 1e-6) return
    this.lines.push(`G0 X${this.f3(x)} Y${this.f3(y)}`)
    this.travelLen += d; this.travelTime += (d / this.m.rapid_mm_min) * 60
    this.x = x; this.y = y
  }
  /** G1 move at power s (0 = moving without burning, e.g. overscan) */
  burn(x: number, y: number, s: number, f: number) {
    const d = Math.hypot(x - this.x, y - this.y)
    if (d < 1e-6) return
    this.lines.push(`G1 X${this.f3(x)} Y${this.f3(y)} S${Math.round(s)} F${Math.round(f)}`)
    if (s > 0) { this.burnLen += d; this.segs.push({ x0: this.x, y0: this.y, x1: x, y1: y, s, f }) }
    this.burnTime += (d / f) * 60
    this.x = x; this.y = y
  }
  comment(t: string) { this.lines.push(`(${t.replace(/[()]/g, '')})`) }
}

// ------------------------------------------------------------------------------------------------ job planning
export interface LaserOp { id: string; kind: 'cut' | 'engrave' | 'photo' | 'test'; label: string; feed: number; power_pct: number; passes: number; skipped: boolean }
export interface LaserOverride { feed?: number; power_pct?: number; passes?: number }
export interface LaserOptions {
  material: string; project_name: string
  overrides?: Record<string, LaserOverride>
  skip_ops?: string[]
  /** distance between engraving lines (mm) */ line_interval_mm?: number
  /** margin from X0 Y0 to the design (mm) */ margin_mm?: number
}
export interface LaserPlan {
  ok: boolean; gcode: string; filename: string; ops: LaserOp[]; stock: [number, number, number]
  est_time_s: number; burn_len_mm: number; warnings: string[]; checks: CheckResult[]; blocking: string[]
  material: LaserMaterial; segs: LaserProg['segs']; engrave_rows: number
}

function applyOverride(op: LaserOp, o: LaserOverride | undefined, m: MachineProfile): string[] {
  if (!o) return []
  const n: string[] = []
  if (o.feed != null) { if (!(o.feed >= 30 && o.feed <= m.max_feed_mm_min)) throw new LaserError(`Speed for '${op.label}' must be between 30 and ${m.max_feed_mm_min} mm/min.`); op.feed = Math.round(o.feed) }
  if (o.power_pct != null) { if (!(o.power_pct >= 1 && o.power_pct <= 100)) throw new LaserError(`Power for '${op.label}' must be between 1 and 100%.`); op.power_pct = Math.round(o.power_pct) }
  if (o.passes != null) { if (!(Number.isInteger(o.passes) && o.passes >= 1 && o.passes <= 30)) throw new LaserError(`Passes for '${op.label}' must be a whole number from 1 to 30.`); op.passes = o.passes }
  n.push(`Your settings for '${op.label}': ${op.power_pct}% power, ${op.feed} mm/min, ${op.passes} pass${op.passes === 1 ? '' : 'es'}.`)
  return n
}

const sOf = (m: MachineProfile, pct: number) => Math.round((m.laser!.s_max * pct) / 100)

/** Engrave a region by scanning lines across it (alternating direction, with overscan so speed changes don't burn darker). */
function fillRegion(p: LaserProg, region: Region, op: LaserOp, m: MachineProfile, interval: number, flipStart = false): number {
  const [x0, y0, x1, y1] = region.bounds
  const over = Math.min(4, Math.max(1, op.feed / 1500))
  const s = sOf(m, op.power_pct)
  let rows = 0, flip = flipStart
  for (let y = y0 + interval / 2; y < y1; y += interval) {
    const segs = region.clipLines([[[x0 - 1, y], [x1 + 1, y]]]).map(l => { const a = l[0]![0], b = l[l.length - 1]![0]; return [Math.min(a, b), Math.max(a, b)] as [number, number] })
      .filter(([a, b]) => b - a > interval / 4).sort((a, b) => a[0] - b[0])
    if (!segs.length) continue
    const ordered = flip ? segs.slice().reverse().map(([a, b]) => [b, a] as [number, number]) : segs
    const dir = flip ? -1 : 1
    for (let k = 0; k < ordered.length; k++) {
      const [a, b] = ordered[k]!
      const start = a - dir * over
      if (k === 0 || Math.abs(start - p.x) > 3 || Math.abs(y - p.y) > 1e-6) p.travel(start, y)
      else p.burn(start, y, 0, op.feed)
      p.burn(a, y, 0, op.feed)
      p.burn(b, y, s, op.feed)
      p.burn(b + dir * over, y, 0, op.feed)
    }
    rows++; flip = !flip
  }
  return rows
}

/** Trace closed rings (nearest start first) `passes` times. */
function cutRings(p: LaserProg, rings: Ring[], op: LaserOp, m: MachineProfile) {
  const s = sOf(m, op.power_pct)
  const left = rings.slice()
  while (left.length) {
    let bi = 0, bj = 0, bd = Infinity
    left.forEach((r, i) => r.forEach((q, j) => { const d = Math.hypot(q[0] - p.x, q[1] - p.y); if (d < bd) { bd = d; bi = i; bj = j } }))
    const r = left.splice(bi, 1)[0]!
    const seq = [...r.slice(bj), ...r.slice(0, bj), r[bj]!]
    p.travel(seq[0]![0], seq[0]![1])
    for (let k = 0; k < op.passes; k++) for (let i = 1; i < seq.length; i++) p.burn(seq[i]![0], seq[i]![1], s, op.feed)
  }
}

function header(p: LaserProg, m: MachineProfile, title: string, mat: LaserMaterial, ops: LaserOp[]) {
  const l = m.laser!
  p.comment(`CNC Studio laser job: ${title}`)
  p.comment(`Machine: ${m.name}, ${l.power_w} W ${(l.source ?? 'diode').toUpperCase()}, material: ${mat.name}`)
  for (const o of ops.filter(o => !o.skipped)) p.comment(`${o.label}: ${o.power_pct}% power, ${o.feed} mm/min, ${o.passes} pass${o.passes === 1 ? '' : 'es'}`)
  p.comment('Origin X0 Y0 = lower-left corner of the job. Needs GRBL laser mode ($32=1). Never leave the laser running unattended.')
  p.lines.push('G21 G90 G94', `${l.dynamic_power ? 'M4' : 'M3'} S0`)
  if (l.air_assist) p.lines.push('M8')
}
function footer(p: LaserProg, m: MachineProfile) {
  p.lines.push('M5 S0')
  if (m.laser!.air_assist) p.lines.push('M9')
  p.travel(0, 0)
  p.lines.push('M2')
}

function checksFor(p: LaserProg, m: MachineProfile, ops: LaserOp[], stock: [number, number, number], mat: LaserMaterial, cutPasses: number | null): CheckResult[] {
  const c: CheckResult[] = []
  const add = (id: string, name: string, ok: boolean | 'warn', detail: string, plain: string) => c.push({ id, name, status: ok === 'warn' ? 'warn' : ok ? 'pass' : 'fail', detail, plain })
  let minx = 0, miny = 0, maxx = 0, maxy = 0, maxS = 0, maxF = 0
  for (const s of p.segs) { minx = Math.min(minx, s.x0, s.x1); miny = Math.min(miny, s.y0, s.y1); maxx = Math.max(maxx, s.x0, s.x1); maxy = Math.max(maxy, s.y0, s.y1); maxS = Math.max(maxS, s.s); maxF = Math.max(maxF, s.f) }
  const [W, L] = [m.travel_mm[0]!, m.travel_mm[1]!]
  add('laser_bounds', 'Fits on the bed', minx >= -0.01 && miny >= -0.01 && maxx <= W + 0.01 && maxy <= L + 0.01,
    `burns from (${pyRound(minx, 1)}, ${pyRound(miny, 1)}) to (${pyRound(maxx, 1)}, ${pyRound(maxy, 1)}) mm; bed ${W} x ${L} mm`,
    maxx <= W && maxy <= L ? 'The whole job fits on the laser bed.' : `The job is bigger than the ${W} x ${L} mm bed. Make it smaller or use a bigger laser.`)
  add('laser_power', 'Power within the laser\'s range', maxS <= m.laser!.s_max + 1e-9, `highest S ${maxS} of ${m.laser!.s_max}`, 'Power never asks for more than the laser can give.')
  add('laser_speed', 'Speeds within the machine\'s limit', maxF <= m.max_feed_mm_min + 1e-9, `fastest ${maxF} mm/min of ${m.max_feed_mm_min}`, 'Every move is within the machine\'s top speed.')
  add('laser_burns', 'Something to burn', p.burnLen > 0, `${pyRound(p.burnLen / 1000, 2)} m of burn path`, p.burnLen > 0 ? 'The job has lines to burn.' : 'Every step is switched off, so nothing would be burned.')
  const okBoard = stock[0] <= W && stock[1] <= L
  add('laser_material_size', 'Material fits', okBoard, `needs ${pyRound(stock[0], 1)} x ${pyRound(stock[1], 1)} mm`, okBoard ? `Use a piece at least ${pyRound(stock[0], 0)} x ${pyRound(stock[1], 0)} mm.` : 'The material needed is bigger than the bed.')
  if (cutPasses !== null) {
    const ok = cutPasses <= 12
    add('laser_cut_depth', 'Laser can cut through', ok ? (cutPasses > 6 ? 'warn' : true) : false, `${cutPasses} passes for ${stock[2]} mm`,
      !ok ? `This laser would need ${cutPasses} passes to cut ${stock[2]} mm of ${mat.name.toLowerCase()} — too thick for it. Use thinner material or a more powerful laser.`
        : cutPasses > 6 ? `Cutting needs ${cutPasses} passes; expect charred edges. Thinner material or more power gives cleaner cuts.` : `Cuts through in ${cutPasses} pass${cutPasses === 1 ? '' : 'es'}.`)
  }
  add('laser_mode', 'Laser-safe moves', true, `${m.laser!.dynamic_power ? 'M4 dynamic' : 'M3 constant'} power, G0 never fires in laser mode`, 'The laser is off for every travel move.')
  void ops
  return c
}

function finish(p: LaserProg, m: MachineProfile, opts: LaserOptions, mat: LaserMaterial, ops: LaserOp[], stock: [number, number, number], warnings: string[], cutPasses: number | null, rows: number): LaserPlan {
  const checks = checksFor(p, m, ops, stock, mat, cutPasses)
  const blocking = checks.filter(c => c.status === 'fail').map(c => c.plain)
  const safe = opts.project_name.replace(/[^\w-]+/g, '_').slice(0, 40) || 'laser'
  const accel = 1.15
  return {
    ok: blocking.length === 0, gcode: p.lines.join('\n') + '\n', filename: `01_laser_${safe}.nc`, ops, stock,
    est_time_s: Math.round(p.burnTime * accel + p.travelTime + rows * 0.08), burn_len_mm: pyRound(p.burnLen, 1),
    warnings: [...warnings, 'Stay with the laser the whole time it runs and keep a fire extinguisher nearby.', 'Wear goggles rated for your laser\'s wavelength, and vent the smoke outside.'],
    checks, blocking, material: mat, segs: p.segs, engrave_rows: rows,
  }
}

export interface LaserDesignInput {
  /** part outline (cut out), holes through it (cut), and areas to engrave */
  outline: Region; holes: Region[]; engrave: Region[]; thickness: number
}

/** A 2D design: engrave first, then holes, then the outline (so the part doesn't drop while it's still being worked). */
export function planLaserDesign(d: LaserDesignInput, m: MachineProfile, opts: LaserOptions): LaserPlan {
  if ((m.kind ?? 'router') !== 'laser' || !m.laser) throw new LaserError('The selected machine is not a laser.')
  const mat = resolveLaserMaterial(opts.material)
  const rec = laserRecipes(mat, m, d.thickness)
  const warnings = [...rec.notes]
  const margin = opts.margin_mm ?? 2
  const interval = opts.line_interval_mm ?? 0.1
  if (!(interval >= 0.05 && interval <= 1)) throw new LaserError('Line spacing must be between 0.05 and 1 mm.')
  const [bx0, by0, bx1, by1] = d.outline.bounds
  const shift = (r: Region) => r.translate(margin - bx0, margin - by0)
  const outline = shift(d.outline), holes = d.holes.map(shift), engrave = Region.unionAll(d.engrave.map(shift))
  const stock: [number, number, number] = [pyRound(bx1 - bx0 + 2 * margin, 2), pyRound(by1 - by0 + 2 * margin, 2), d.thickness]
  const ops: LaserOp[] = []
  const skip = new Set(opts.skip_ops ?? [])
  if (!engrave.isEmpty) ops.push({ id: 'engrave1', kind: 'engrave', label: 'Engrave the design', ...rec.engrave, skipped: skip.has('engrave1') })
  if (!rec.cut) {
    warnings.push(`${mat.name} can't be cut with this laser — only the engraving is made. Cut the part out another way.`)
  } else {
    if (holes.length) ops.push({ id: 'holes1', kind: 'cut', label: 'Cut the holes', ...rec.cut, skipped: skip.has('holes1') })
    ops.push({ id: 'outline1', kind: 'cut', label: 'Cut out the part', ...rec.cut, skipped: skip.has('outline1') })
  }
  for (const o of ops) warnings.push(...applyOverride(o, opts.overrides?.[o.id], m))
  if (ops.every(o => o.skipped)) throw new LaserError('Every step is turned off, so there is nothing to burn.')
  const p = new LaserProg(m)
  header(p, m, opts.project_name, mat, ops)
  const k = m.laser.kerf_mm / 2
  let rows = 0
  for (const o of ops) {
    if (o.skipped) continue
    p.comment(o.label)
    if (o.kind === 'engrave') for (let pass = 0; pass < o.passes; pass++) rows += fillRegion(p, engrave, o, m, interval, pass % 2 === 1)
    else if (o.id === 'holes1') cutRings(p, holes.flatMap(h => h.buffer(-k, 16).rings()), o, m)
    else cutRings(p, outline.buffer(k, 16).polygons().map(q => q.outer), o, m)
  }
  footer(p, m)
  const cutPasses = ops.find(o => o.kind === 'cut' && !o.skipped)?.passes ?? null
  return finish(p, m, opts, mat, ops, stock, warnings, cutPasses, rows)
}

// ------------------------------------------------------------------------------------------------ photo engraving
export interface Gray { w: number; h: number; data: Uint8Array }
export type PhotoMode = 'dither' | 'grayscale' | 'threshold'
export interface PhotoOptions extends LaserOptions { width_mm: number; mode?: PhotoMode; invert?: boolean; contrast?: number; brightness?: number; min_power_pct?: number }

/** Bilinear resample of a grey image. */
export function resampleGray(g: Gray, w: number, h: number): Gray {
  const out = new Uint8Array(w * h)
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const fx = Math.min(g.w - 1, Math.max(0, ((i + 0.5) * g.w) / w - 0.5)), fy = Math.min(g.h - 1, Math.max(0, ((j + 0.5) * g.h) / h - 0.5))
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(g.w - 1, x0 + 1), y1 = Math.min(g.h - 1, y0 + 1), tx = fx - x0, ty = fy - y0
    const v = (g.data[y0 * g.w + x0]! * (1 - tx) + g.data[y0 * g.w + x1]! * tx) * (1 - ty) + (g.data[y1 * g.w + x0]! * (1 - tx) + g.data[y1 * g.w + x1]! * tx) * ty
    out[j * w + i] = Math.round(v)
  }
  return { w, h, data: out }
}

/** Darkness 0..1 per pixel (1 = burn most), after brightness/contrast/invert. Row 0 is the top of the picture. */
export function darkness(g: Gray, o: { invert?: boolean; contrast?: number; brightness?: number }): Float32Array {
  const c = o.contrast ?? 1, b = o.brightness ?? 0
  const out = new Float32Array(g.w * g.h)
  for (let i = 0; i < out.length; i++) {
    let v = g.data[i]! / 255
    v = (v - 0.5) * c + 0.5 + b
    v = Math.min(1, Math.max(0, v))
    out[i] = o.invert ? v : 1 - v
  }
  return out
}

/** Jarvis-Judice-Ninke error diffusion to on/off pixels (smoother than Floyd-Steinberg for wood). */
export function ditherJarvis(d: Float32Array, w: number, h: number): Uint8Array {
  const e = Float32Array.from(d)
  const out = new Uint8Array(w * h)
  const K: [number, number, number][] = [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]]
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = e[i]!, q = v >= 0.5 ? 1 : 0
    out[i] = q
    const err = v - q
    for (const [dx, dy, k] of K) { const xx = x + dx, yy = y + dy; if (xx >= 0 && xx < w && yy < h) e[yy * w + xx]! += (err * k) / 48 }
  }
  return out
}

export function planLaserPhoto(g: Gray, m: MachineProfile, opts: PhotoOptions): LaserPlan {
  if ((m.kind ?? 'router') !== 'laser' || !m.laser) throw new LaserError('The selected machine is not a laser.')
  const mat = resolveLaserMaterial(opts.material)
  const rec = laserRecipes(mat, m, 3)
  const interval = opts.line_interval_mm ?? 0.1
  if (!(interval >= 0.05 && interval <= 1)) throw new LaserError('Line spacing must be between 0.05 and 1 mm.')
  if (!(opts.width_mm >= 10 && opts.width_mm <= m.travel_mm[0]!)) throw new LaserError(`Width must be between 10 and ${m.travel_mm[0]} mm.`)
  const W = opts.width_mm, H = (W * g.h) / g.w
  const nx = Math.max(2, Math.round(W / interval)), ny = Math.max(2, Math.round(H / interval))
  if (nx * ny > 16e6) throw new LaserError('That photo is too big at this line spacing. Make it smaller or use wider line spacing.')
  const img = resampleGray(g, nx, ny)
  const dk = darkness(img, opts)
  const mode = opts.mode ?? 'dither'
  const margin = opts.margin_mm ?? 2
  const op: LaserOp = { id: 'photo1', kind: 'photo', label: mode === 'grayscale' ? 'Engrave the photo (greyscale)' : 'Engrave the photo', ...rec.engrave, skipped: false }
  const warnings = [...rec.notes, ...applyOverride(op, opts.overrides?.photo1, m)]
  const p = new LaserProg(m)
  header(p, m, opts.project_name, mat, [op])
  p.comment(`${mode} photo, ${nx} x ${ny} dots at ${interval} mm`)
  const on = mode === 'dither' ? ditherJarvis(dk, nx, ny) : null
  const sMax = sOf(m, op.power_pct), sMin = sOf(m, Math.min(op.power_pct, opts.min_power_pct ?? 0))
  const levels = 16
  const pix = (i: number, j: number): number => {
    const v = dk[j * nx + i]!
    if (mode === 'dither') return on![j * nx + i] ? sMax : 0
    if (mode === 'threshold') return v >= 0.5 ? sMax : 0
    const q = Math.round(v * (levels - 1)) / (levels - 1)
    return q < 0.02 ? 0 : Math.round(sMin + (sMax - sMin) * q)
  }
  const over = Math.min(4, Math.max(1, op.feed / 1500))
  let rows = 0
  for (let j = ny - 1; j >= 0; j--) {
    const y = margin + (ny - 1 - j) * interval + interval / 2
    const row: { a: number; b: number; s: number }[] = []
    for (let i = 0; i < nx; i++) {
      const s = pix(i, j)
      const last = row[row.length - 1]
      if (last && last.s === s && last.b === i) last.b = i + 1
      else row.push({ a: i, b: i + 1, s })
    }
    while (row.length && row[0]!.s === 0) row.shift()
    while (row.length && row[row.length - 1]!.s === 0) row.pop()
    if (!row.length) continue
    const fwd = rows % 2 === 0
    const xAt = (i: number) => margin + i * interval
    const runs = fwd ? row : row.slice().reverse()
    const startX = fwd ? xAt(runs[0]!.a) - over : xAt(runs[0]!.b) + over
    p.travel(startX, y)
    p.burn(fwd ? xAt(runs[0]!.a) : xAt(runs[0]!.b), y, 0, op.feed)
    for (const r of runs) p.burn(fwd ? xAt(r.b) : xAt(r.a), y, r.s, op.feed)
    p.burn(fwd ? p.x + over : p.x - over, y, 0, op.feed)
    rows++
  }
  footer(p, m)
  const stock: [number, number, number] = [pyRound(W + 2 * margin, 2), pyRound(H + 2 * margin, 2), 3]
  return finish(p, m, opts, mat, [op], stock, warnings, null, rows)
}

// ------------------------------------------------------------------------------------------------ material test grid
/** A grid of small squares, power across and speed down, to find the best settings for a new material. */
export function laserTestGrid(m: MachineProfile, material: string, o: { kind?: 'engrave' | 'cut'; thickness?: number; cell_mm?: number; powers?: number[]; speeds?: number[] } = {}): LaserPlan {
  if ((m.kind ?? 'router') !== 'laser' || !m.laser) throw new LaserError('The selected machine is not a laser.')
  const mat = resolveLaserMaterial(material)
  const kind = o.kind ?? 'engrave'
  const rec = laserRecipes(mat, m, o.thickness ?? 3)
  const base = kind === 'cut' ? rec.cut ?? rec.engrave : rec.engrave
  const powers = o.powers ?? [20, 40, 60, 80, 100]
  const speeds = o.speeds ?? [0.5, 0.75, 1, 1.5, 2].map(k => Math.max(60, Math.min(m.max_feed_mm_min, Math.round((base.feed * k) / 10) * 10)))
  const cell = o.cell_mm ?? 8, gap = 3, margin = 2
  const p = new LaserProg(m)
  const op: LaserOp = { id: 'test1', kind: 'test', label: `${kind === 'cut' ? 'Cut' : 'Engrave'} test grid`, feed: base.feed, power_pct: 100, passes: 1, skipped: false }
  header(p, m, `Material test: ${mat.name}`, mat, [op])
  p.comment('Columns: power % (left to right). Rows: speed mm/min (bottom to top).')
  for (const [r, f] of speeds.entries()) for (const [c, pw] of powers.entries()) {
    const x0 = margin + c * (cell + gap), y0 = margin + r * (cell + gap)
    p.comment(`${pw}% at ${f} mm/min`)
    const o2: LaserOp = { ...op, feed: f, power_pct: pw }
    if (kind === 'cut') cutRings(p, [[[x0, y0], [x0 + cell, y0], [x0 + cell, y0 + cell], [x0, y0 + cell]]], o2, m)
    else fillRegion(p, Region.rect(x0, y0, x0 + cell, y0 + cell), o2, m, 0.12)
  }
  footer(p, m)
  const w = margin * 2 + powers.length * (cell + gap) - gap, h = margin * 2 + speeds.length * (cell + gap) - gap
  const plan = finish(p, m, { material, project_name: 'material_test' }, mat, [op], [pyRound(w, 1), pyRound(h, 1), o.thickness ?? 3], [
    `Powers ${powers.join(', ')}% left to right; speeds ${speeds.join(', ')} mm/min bottom to top. Pick the square you like and use its settings.`], null, 0)
  plan.filename = `laser_test_${mat.key}.nc`
  return plan
}

// ------------------------------------------------------------------------------------------------ preview
/** What the burn will look like on the material (RGBA, row 0 at the top). */
export function laserPreview(plan: LaserPlan, m: MachineProfile, maxPx = 900) {
  const [W, H] = plan.stock
  const sc = Math.min(maxPx / W, maxPx / H, 8)
  const w = Math.max(20, Math.round(W * sc)), h = Math.max(20, Math.round(H * sc))
  const dark = new Float32Array(w * h)
  const lw = Math.max(1, m.laser!.kerf_mm * sc)
  for (const s of plan.segs) {
    const k = Math.min(1, ((s.s / m.laser!.s_max) * 2500) / s.f) * Math.min(1, powerFactor(m.laser!) + 0.3)
    const L = Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * sc
    const n = Math.max(1, Math.ceil(L))
    for (let t = 0; t <= n; t++) {
      const x = (s.x0 + ((s.x1 - s.x0) * t) / n) * sc, y = h - (s.y0 + ((s.y1 - s.y0) * t) / n) * sc
      const r = Math.floor(lw / 2)
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const xi = Math.round(x + dx), yi = Math.round(y + dy)
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) continue
        const i = yi * w + xi
        dark[i] = Math.max(dark[i]!, k)
      }
    }
  }
  const out = new Uint8ClampedArray(w * h * 4)
  const base = plan.material.key === 'slate' ? [70, 74, 80] : plan.material.key === 'anodized_aluminium' ? [40, 40, 48] : plan.material.key === 'acrylic' ? [30, 30, 36] : [233, 205, 160]
  const burnt = plan.material.key === 'slate' || plan.material.key === 'anodized_aluminium' || plan.material.key === 'acrylic' ? [225, 225, 225] : [60, 35, 20]
  for (let i = 0; i < w * h; i++) {
    const k = dark[i]!
    for (let c = 0; c < 3; c++) out[i * 4 + c] = base[c]! + (burnt[c]! - base[c]!) * k
    out[i * 4 + 3] = 255
  }
  return { data: out, width: w, height: h }
}
