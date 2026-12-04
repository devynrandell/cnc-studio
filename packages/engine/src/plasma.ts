// Plasma cutting: material/thickness cut charts, the profiling planner (kerf offsets, cut direction, lead-ins, hole rules,
// pierce height and delay, optional touch-off), copies nested on a sheet, G-code, checks and a preview.
//
// Coordinates: X0 Y0 is the lower-left corner of the sheet area used. Torch on = M3, off = M5.
import { Region, ringArea, type Ring } from './geom'
import type { MachineProfile } from './library'
import type { CheckResult } from './safety'
import { pyRound } from './util'

export class PlasmaError extends Error { constructor(m: string) { super(m); this.name = 'PlasmaError' } }

// ------------------------------------------------------------------------------------------------ cut charts
export interface PlasmaMaterial { key: string; name: string; aliases: string[]; speed: number; note?: string }
/** speed factor vs mild steel */
export const PLASMA_MATERIALS: PlasmaMaterial[] = [
  { key: 'mild_steel', name: 'Mild steel', aliases: ['steel', 'mild steel', 'carbon steel', 'a36', 'hot rolled', 'cold rolled', 'hrpo'], speed: 1 },
  { key: 'stainless', name: 'Stainless steel', aliases: ['stainless', 'stainless steel', 'ss', '304', '316'], speed: 0.85, note: 'Stainless cut with air leaves a dark, oxidised edge — expect to clean it up.' },
  { key: 'aluminium', name: 'Aluminium', aliases: ['aluminium', 'aluminum', 'alu', '6061', '5052'], speed: 1.15, note: 'Aluminium dross sticks hard — keep the water table topped up and the consumables fresh.' },
  { key: 'galvanized', name: 'Galvanized steel', aliases: ['galvanized', 'galvanised', 'galv', 'zinc'], speed: 0.95,
    note: 'Galvanized steel gives off zinc oxide fumes when cut (metal fume fever). Cut it with a water table and strong ventilation, and wear a respirator.' },
  { key: 'brass', name: 'Brass / copper', aliases: ['brass', 'copper', 'bronze'], speed: 0.6, note: 'Brass and copper soak up heat — cut slower and expect more dross.' },
]
/** Mild steel cut speeds for a 45 A air plasma (mm thickness -> mm/min): manufacturer-chart ballpark figures. */
const CHART_45A: [number, number][] = [[0.8, 9000], [1.5, 6800], [2, 5600], [3, 3800], [4, 2900], [5, 2200], [6, 1650], [8, 1150], [10, 850], [12, 560], [16, 360], [20, 220]]
const PIERCE_DELAY: [number, number][] = [[0.8, 0], [1.5, 0.1], [3, 0.3], [6, 0.5], [10, 0.8], [12, 1.0], [16, 1.6], [20, 2.2]]

function interp(t: [number, number][], x: number): number {
  if (x <= t[0]![0]) return t[0]![1]
  for (let i = 1; i < t.length; i++) if (x <= t[i]![0]) { const [x0, y0] = t[i - 1]!, [x1, y1] = t[i]!; return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) }
  return t[t.length - 1]![1]
}

export function resolvePlasmaMaterial(name: string): PlasmaMaterial {
  const n = (name || '').trim().toLowerCase().replace(/_/g, ' ')
  if (/wood|ply|mdf|plastic|acrylic|pvc|foam/.test(n)) throw new PlasmaError("A plasma cutter only cuts metal that conducts electricity. Use the router or laser for that material.")
  const hit = PLASMA_MATERIALS.find(m => m.key === n.replace(/ /g, '_')) ?? PLASMA_MATERIALS.find(m => m.aliases.includes(n)) ?? PLASMA_MATERIALS.find(m => m.aliases.some(a => n.includes(a)))
  if (!hit) throw new PlasmaError(`I don't have plasma settings for '${name}'. Choose one of: ${PLASMA_MATERIALS.map(m => m.name).join(', ')}.`)
  return hit
}

export interface PlasmaRecipe { feed: number; pierce_delay_s: number; pierce_height_mm: number; cut_height_mm: number; kerf_mm: number; amps: number; max_pierce_mm: number; max_sever_mm: number }
/** Starting settings: speed scales with amps (power) for the same thickness. */
export function plasmaRecipe(mat: PlasmaMaterial, m: MachineProfile, t: number): PlasmaRecipe {
  const p = m.plasma!
  const k = p.amps / 45
  const eq = t / Math.pow(k, 1.1)                      // the thickness a 45 A torch would see
  const feed = Math.max(100, Math.min(m.max_feed_mm_min, Math.round((interp(CHART_45A, eq) * mat.speed) / 10) * 10))
  return {
    feed, pierce_delay_s: pyRound(interp(PIERCE_DELAY, eq), 2), pierce_height_mm: p.pierce_height_mm, cut_height_mm: p.cut_height_mm,
    kerf_mm: pyRound(Math.max(p.kerf_mm * 0.8, Math.min(p.kerf_mm * 1.6, p.kerf_mm * (0.85 + t / 40))), 2), amps: p.amps,
    max_pierce_mm: pyRound(12 * k, 1), max_sever_mm: pyRound(22 * k, 1),
  }
}

// ------------------------------------------------------------------------------------------------ planning
export interface PlasmaOverride { feed?: number; pierce_delay_s?: number; kerf_mm?: number; cut_height_mm?: number; pierce_height_mm?: number }
export interface PlasmaOptions {
  material: string; project_name: string; thickness_mm: number
  overrides?: PlasmaOverride
  /** cut engraved text and shapes all the way through (default true) */ through_features?: boolean
  lead_in_mm?: number; overcut_mm?: number
  copies?: number; part_gap_mm?: number
  /** touch the plate before each pierce (ohmic or floating head switch) */ touch_off?: boolean; switch_offset_mm?: number
  safe_z_mm?: number
}
export interface PlasmaPlan {
  ok: boolean; gcode: string; filename: string; recipe: PlasmaRecipe; material: PlasmaMaterial; sheet_mm: [number, number, number]
  pierces: number; cut_len_mm: number; est_time_s: number; warnings: string[]; checks: CheckResult[]; blocking: string[]; copies: number
  small_holes: { skipped: number; slowed: number }
  /** for the preview: [x0, y0, x1, y1, kind] 0 travel, 1 cut, 2 lead */ segs: number[]
}
export interface PlasmaDesignInput { outline: Region; holes: Region[]; engrave: Region[]; thickness: number }

function clamp(v: number | undefined, lo: number, hi: number, what: string) {
  if (v != null && !(v >= lo && v <= hi)) throw new PlasmaError(`${what} must be between ${lo} and ${hi}.`)
}
/** Equivalent diameter of a closed ring (for the hole rules). */
const ringDia = (r: Ring) => 2 * Math.sqrt(Math.abs(ringArea(r)) / Math.PI)
const centroid = (r: Ring): [number, number] => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1] } return [x / r.length, y / r.length] }

/** Start in the middle of the longest straight edge (no divot in a corner); returns the ring rotated to start there. */
function startOnLongestEdge(r: Ring): Ring {
  let bi = 0, bl = -1
  for (let i = 0; i < r.length; i++) { const a = r[i]!, b = r[(i + 1) % r.length]!; const l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > bl) { bl = l; bi = i } }
  const a = r[bi]!, b = r[(bi + 1) % r.length]!
  const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  return [mid, ...r.slice(bi + 1), ...r.slice(0, bi + 1)]
}

export function planPlasma(d: PlasmaDesignInput, m: MachineProfile, o: PlasmaOptions): PlasmaPlan {
  if ((m.kind ?? 'router') !== 'plasma' || !m.plasma) throw new PlasmaError('The selected machine is not a plasma table.')
  const mat = resolvePlasmaMaterial(o.material)
  const T = o.thickness_mm
  clamp(T, 0.5, 50, 'Plate thickness (mm)')
  const rec = plasmaRecipe(mat, m, T)
  const ov = o.overrides ?? {}
  clamp(ov.feed, 50, m.max_feed_mm_min, 'Cut speed (mm/min)'); clamp(ov.pierce_delay_s, 0, 10, 'Pierce delay (s)'); clamp(ov.kerf_mm, 0.2, 6, 'Kerf (mm)')
  clamp(ov.cut_height_mm, 0.3, 10, 'Cut height (mm)'); clamp(ov.pierce_height_mm, 0.5, 15, 'Pierce height (mm)')
  Object.assign(rec, Object.fromEntries(Object.entries(ov).filter(([, v]) => v != null)))
  const warnings: string[] = []
  if (mat.note) warnings.push(mat.note)
  if (Object.keys(ov).length) warnings.push(`Your settings: ${rec.feed} mm/min, pierce delay ${rec.pierce_delay_s} s, kerf ${rec.kerf_mm} mm.`)
  const copies = o.copies ?? 1
  if (!(Number.isInteger(copies) && copies >= 1 && copies <= 200)) throw new PlasmaError('Copies must be a whole number from 1 to 200.')
  const lead = o.lead_in_mm ?? Math.max(3, Math.min(10, T * 1.2 + 2))
  clamp(lead, 0, 25, 'Lead-in length (mm)')
  const overcut = o.overcut_mm ?? 0
  clamp(overcut, 0, 5, 'Overcut (mm)')
  const safeZ = o.safe_z_mm ?? 15
  const hasZ = m.travel_mm[2]! > 0
  const k = rec.kerf_mm / 2

  // geometry: holes (plus engraved features cut through) and the outline, offset for the kerf
  const [bx0, by0, bx1, by1] = d.outline.bounds
  const pw = bx1 - bx0 + rec.kerf_mm, ph = by1 - by0 + rec.kerf_mm
  const through = o.through_features ?? true
  let inner = Region.unionAll(d.holes)
  if (through && d.engrave.length) {
    const feats = Region.unionAll(d.engrave)
    inner = inner.union(feats)
    const islands = feats.polygons().reduce((n, p) => n + p.holes.length, 0)
    warnings.push(islands ? `Engraved text and shapes are cut all the way through. ${islands} inside piece${islands === 1 ? '' : 's'} (like the middle of an O) will fall out — use a stencil font if you want to keep them.`
      : 'Engraved text and shapes are cut all the way through.')
  } else if (d.engrave.length) warnings.push('A plasma torch can only cut through, so the engraved parts of the design are left out.')
  // only the outer edge of each opening is cut: anything inside it (the middle of an O) drops out with it
  const holeRings = inner.polygons().map(p => p.outer)

  // nesting: copies in a grid on the sheet
  const gap = (o.part_gap_mm ?? Math.max(6, T)) + rec.kerf_mm
  const [W, L] = [m.travel_mm[0]!, m.travel_mm[1]!]
  const margin = 10
  const cols = Math.max(1, Math.floor((W - 2 * margin + gap) / (pw + gap)))
  const rows = Math.ceil(copies / cols)
  const sheetW = Math.min(copies, cols) * (pw + gap) - gap + 2 * margin, sheetL = rows * (ph + gap) - gap + 2 * margin

  // per copy contours: [ring, kind, slow]
  type Contour = { pts: Ring; inner: boolean; slow: boolean }
  const small = { skipped: 0, slowed: 0 }
  const contoursOne: Contour[] = []
  const minDia = T, slowDia = 1.6 * T
  const holeCuts = holeRings.map(r => ({ r, dia: ringDia(r) })).sort((a, b) => a.dia - b.dia)
  for (const { r, dia } of holeCuts) {
    if (dia < Math.max(minDia, rec.kerf_mm * 2 + 0.5)) { small.skipped++; continue }
    const off = Region.fromRings([r]).buffer(-k, 16).polygons().map(p => p.outer)
    for (const q of off) contoursOne.push({ pts: q, inner: true, slow: dia < slowDia })
    if (dia < slowDia) small.slowed++
  }
  const outRings = d.outline.buffer(k, 16).polygons().map(p => p.outer)
  for (const q of outRings) contoursOne.push({ pts: q, inner: false, slow: false })
  if (small.skipped) warnings.push(`${small.skipped} hole${small.skipped === 1 ? ' is' : 's are'} smaller than the plate is thick (${T} mm), which a plasma torch can't cut cleanly — ${small.skipped === 1 ? 'it was' : 'they were'} left out. Drill ${small.skipped === 1 ? 'it' : 'them'} afterwards.`)
  if (small.slowed) warnings.push(`${small.slowed} small hole${small.slowed === 1 ? ' is' : 's are'} cut at 60% speed with height control off, for a rounder hole.`)

  // ------------------------------------------------------------------------- G-code
  const L_: string[] = []
  const f3 = (v: number) => { const r = pyRound(v, 3); return (Object.is(r, -0) ? 0 : r).toString() }
  const segs: number[] = []
  let x = 0, y = 0, tCut = 0, tTravel = 0, cutLen = 0, pierces = 0
  const travel = (nx: number, ny: number) => {
    const dd = Math.hypot(nx - x, ny - y)
    if (dd < 1e-6) return
    L_.push(`G0 X${f3(nx)} Y${f3(ny)}`)
    segs.push(x, y, nx, ny, 0); tTravel += (dd / m.rapid_mm_min) * 60 + 0.2
    x = nx; y = ny
  }
  const cut = (nx: number, ny: number, f: number, kind: 1 | 2) => {
    const dd = Math.hypot(nx - x, ny - y)
    if (dd < 1e-6) return
    L_.push(`G1 X${f3(nx)} Y${f3(ny)} F${Math.round(f)}`)
    segs.push(x, y, nx, ny, kind); tCut += (dd / f) * 60; cutLen += dd
    x = nx; y = ny
  }
  L_.push(`(CNC Studio plasma job: ${o.project_name.replace(/[()]/g, '')})`, `(Machine: ${m.name}, ${rec.amps} A. Material: ${mat.name} ${T} mm)`,
    `(Cut ${rec.feed} mm/min, pierce ${rec.pierce_height_mm} mm for ${rec.pierce_delay_s} s, cut height ${rec.cut_height_mm} mm, kerf ${rec.kerf_mm} mm)`,
    '(Origin X0 Y0 = lower-left corner of the sheet. Set the air pressure and amps on the plasma unit before starting.)',
    'G21 G90 G94', 'M5')
  if (hasZ) L_.push(`G0 Z${f3(safeZ)}`)
  const thc = m.plasma.thc
  let n = 0
  for (let c = 0; c < copies; c++) {
    const col = c % cols, row = Math.floor(c / cols)
    const dx = margin + col * (pw + gap) - bx0 + rec.kerf_mm / 2, dy = margin + row * (ph + gap) - by0 + rec.kerf_mm / 2
    L_.push(`(Part ${c + 1} of ${copies})`)
    for (const ct of contoursOne) {
      n++
      // direction: outside contours clockwise, holes counter-clockwise (the good side of the arc stays on the part)
      let r = ct.pts.map(([px, py]) => [px + dx, py + dy] as [number, number])
      const ccw = ringArea(r) > 0
      if (ct.inner !== ccw) r = r.slice().reverse()
      r = startOnLongestEdge(r)
      const s0 = r[0]!, s1 = r[1]!
      // lead-in from the scrap side, at right angles to the first edge
      const ex = s1[0] - s0[0], ey = s1[1] - s0[1], el = Math.hypot(ex, ey) || 1
      // left normal of the travel direction: for CW outside cuts that's outside the part; for CCW holes it's inside the hole (scrap)
      const nx = -ey / el, ny = ex / el
      let ll = lead
      if (ct.inner) { const [cx, cy] = centroid(r); ll = Math.min(lead, Math.max(0.5, Math.hypot(cx - s0[0], cy - s0[1]) * 0.6)) }
      const start: [number, number] = [s0[0] + nx * ll, s0[1] + ny * ll]
      travel(start[0], start[1])
      if (o.touch_off) L_.push('G38.2 Z-100 F600', `G92 Z${f3(-(o.switch_offset_mm ?? 0))}`)
      if (hasZ) L_.push(`G0 Z${f3(rec.pierce_height_mm)}`)
      if (ct.slow && thc) L_.push('(height control off for this small hole)')
      L_.push('M3 S1000', `G4 P${rec.pierce_delay_s}`)
      if (hasZ) L_.push(`G1 Z${f3(rec.cut_height_mm)} F${Math.round(Math.min(1500, rec.feed))}`)
      pierces++; tCut += rec.pierce_delay_s + 0.8
      const f = ct.slow ? rec.feed * 0.6 : rec.feed
      cut(s0[0], s0[1], f * 0.8, 2)
      for (let i = 1; i < r.length; i++) cut(r[i]![0], r[i]![1], f, 1)
      cut(s0[0], s0[1], f, 1)
      if (overcut > 0) { const d1 = Math.min(overcut, el); cut(s0[0] + (ex / el) * d1, s0[1] + (ey / el) * d1, f, 2) }
      L_.push('M5')
      if (hasZ) L_.push(`G0 Z${f3(safeZ)}`)
    }
  }
  travel(0, 0)
  L_.push('M5', 'M2')
  void n

  // ------------------------------------------------------------------------- checks
  const c: CheckResult[] = []
  const add = (id: string, name: string, st: 'pass' | 'warn' | 'fail', detail: string, plain: string) => c.push({ id, name, status: st, detail, plain })
  let mx0 = Infinity, my0 = Infinity, mx1 = -Infinity, my1 = -Infinity
  for (let i = 0; i < segs.length; i += 5) for (const [px, py] of [[segs[i]!, segs[i + 1]!], [segs[i + 2]!, segs[i + 3]!]]) { mx0 = Math.min(mx0, px!); my0 = Math.min(my0, py!); mx1 = Math.max(mx1, px!); my1 = Math.max(my1, py!) }
  const fits = mx0 >= -0.01 && my0 >= -0.01 && mx1 <= W + 0.01 && my1 <= L + 0.01
  add('plasma_bed', 'Fits on the table', fits ? 'pass' : 'fail', `moves from (${pyRound(mx0, 1)}, ${pyRound(my0, 1)}) to (${pyRound(mx1, 1)}, ${pyRound(my1, 1)}) mm; table ${W} x ${L} mm`,
    fits ? 'Everything fits on the table.' : `The job is bigger than the ${W} x ${L} mm table. Make fewer copies or a smaller part.`)
  const thick = T <= rec.max_pierce_mm ? 'pass' : T <= rec.max_sever_mm ? 'warn' : 'fail'
  add('plasma_thickness', 'Torch can cut this thickness', thick, `${T} mm; about ${rec.max_pierce_mm} mm pierce, ${rec.max_sever_mm} mm severance at ${rec.amps} A`,
    thick === 'pass' ? `${rec.amps} A pierces and cuts ${T} mm cleanly.` : thick === 'warn' ? `${T} mm is too thick to pierce at ${rec.amps} A — start each cut from the edge of the plate, or drill a start hole.` : `${T} mm is more than a ${rec.amps} A torch can cut.`)
  add('plasma_speed', 'Speeds within the machine\'s limit', rec.feed <= m.max_feed_mm_min ? 'pass' : 'fail', `${rec.feed} of ${m.max_feed_mm_min} mm/min`, 'The cut speed is within what the table can move.')
  add('plasma_holes', 'Hole sizes', small.skipped ? 'warn' : 'pass', `${small.skipped} left out, ${small.slowed} slowed`, small.skipped ? 'Some holes are too small to cut with plasma — drill them afterwards.' : 'Every hole is big enough for the torch.')
  add('plasma_cuts', 'Something to cut', pierces > 0 ? 'pass' : 'fail', `${pierces} pierce${pierces === 1 ? '' : 's'}, ${pyRound(cutLen / 1000, 2)} m of cutting`, pierces > 0 ? 'The job has cuts to make.' : 'Nothing to cut.')
  add('plasma_height', 'Torch height', hasZ || o.touch_off ? 'pass' : 'warn', hasZ ? `pierce ${rec.pierce_height_mm} mm, cut ${rec.cut_height_mm} mm${thc ? ', height control on' : ''}` : 'no Z axis',
    hasZ ? 'The torch lifts to pierce and drops to cutting height.' : 'Your table has no Z axis — set the torch height by hand before starting.')
  if (mat.key === 'galvanized') add('plasma_fumes', 'Fumes', 'warn', 'zinc coating', 'Cutting galvanized steel makes zinc fumes. Use the water table, ventilation and a respirator.')
  const blocking = c.filter(k => k.status === 'fail').map(k => k.plain)
  const safe = o.project_name.replace(/[^\w-]+/g, '_').slice(0, 40) || 'plasma'
  return {
    ok: blocking.length === 0, gcode: L_.join('\n') + '\n', filename: `01_plasma_${safe}.nc`, recipe: rec, material: mat, sheet_mm: [pyRound(sheetW, 1), pyRound(sheetL, 1), T],
    pierces, cut_len_mm: pyRound(cutLen, 1), est_time_s: Math.round(tCut * 1.1 + tTravel + (hasZ ? pierces * 1.5 : 0) + (o.touch_off ? pierces * 3 : 0)),
    warnings: [...warnings, 'Wear a welding shield (shade 5–8), gloves and leather — never look at the arc.', 'Keep the water table filled and a fire extinguisher nearby; sparks travel far.'],
    checks: c, blocking, copies, small_holes: small, segs,
  }
}

/** Dry run: the same moves with the torch never lit. */
export function plasmaDryRunGcode(text: string): string {
  return text.split('\n').map(l => (/^M3\b/.test(l.trim()) ? '(torch off for the dry run) M5' : /^G4\b/.test(l.trim()) ? '(no pierce delay)' : l)).join('\n')
}

/** Top view of the sheet: cuts in bright orange (kerf width), lead-ins yellow, travel faint. RGBA, row 0 at the top. */
export function plasmaPreview(plan: PlasmaPlan, maxPx = 900) {
  const [W, H] = plan.sheet_mm
  const sc = Math.min(maxPx / W, maxPx / H, 6)
  const w = Math.max(20, Math.round(W * sc)), h = Math.max(20, Math.round(H * sc))
  const img = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) { img[i * 4] = 112; img[i * 4 + 1] = 118; img[i * 4 + 2] = 126; img[i * 4 + 3] = 255 }
  const r = Math.max(0, Math.floor((plan.recipe.kerf_mm * sc) / 2))
  const s = plan.segs
  for (let i = 0; i < s.length; i += 5) {
    const kind = s[i + 4]!
    const col = kind === 0 ? [150, 156, 164] : kind === 2 ? [255, 214, 80] : [24, 24, 28]
    const rr = kind === 0 ? 0 : r
    const x0 = s[i]! * sc, y0 = h - s[i + 1]! * sc, x1 = s[i + 2]! * sc, y1 = h - s[i + 3]! * sc
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)))
    for (let q = 0; q <= n; q += kind === 0 ? 3 : 1) {
      const cx = Math.round(x0 + ((x1 - x0) * q) / n), cy = Math.round(y0 + ((y1 - y0) * q) / n)
      for (let dy = -rr; dy <= rr; dy++) for (let dx = -rr; dx <= rr; dx++) {
        const xi = cx + dx, yi = cy + dy
        if (xi < 0 || yi < 0 || xi >= w || yi >= h) continue
        const o = (yi * w + xi) * 4
        img[o] = col[0]!; img[o + 1] = col[1]!; img[o + 2] = col[2]!
      }
    }
  }
  return { data: img, width: w, height: h }
}
