// 2.5D CAM planner: Analysis (+ design hints) -> one G-code program per tool.
// Operations: pocket (contour-parallel, ramp entry), profile outside/inside with holding tabs, engrave (centre-line),
// V-carve-lite (stepped insets, depth ~ inset), peck drill. Coordinates: X0 Y0 = lower-left corner of stock,
// Z0 = top of stock (part Z is shifted by -thickness).
import { applyOverride, computeFeeds, type FeedOverride, type FeedsSpeeds } from '../feeds'
import { Region, ringLength, type Pt, type Ring } from '../geom'
import { ForbiddenMaterial, Library, UnknownMaterial, type Material, type Tool } from '../library'
import { EngineError, fmtG, fx, pyRound } from '../util'
import { moveTimeS, postGrbl } from './post'
import { ClosedPath, closedLevel, makeTabs, openLevels, Prog, type Move, type P2, type TabProfile } from './toolpath'

export const RAMP_START = 0.5 // mm above stock where a ramp begins

export class CamError extends EngineError { constructor(m: string) { super(m, 'CamError') } }

/** The machinable description of a part: what the 3D model looks like seen from above, layer by layer. */
export interface Analysis {
  thickness: number
  outline: Region // part silhouette (no holes)
  through_holes: Region[] // holes/cut-outs that go all the way through
  pockets: [number, Region][] // (z_part, region): floors below the top, z measured up from the bottom
  warnings: string[]
  circle_outline?: boolean
  unsupported_faces?: number
}

export interface EngravePath { points: Pt[]; closed: boolean; depth: number; width?: number }
export interface DesignMeta {
  engrave_paths?: EngravePath[]
  vcarve_z?: number | null
  chamfer?: { size: number; bit_angle: number; width: number } | null
  expected_bbox?: [number, number, number] | null
  summary?: string
  notes?: string[]
}

export interface CamOptions {
  material: string
  tabs: boolean
  tab_width: number
  tab_height: number
  tab_count: number | null
  stock_margin: number | null
  ramp_deg: number
  through_extra: number
  pocket_tool: string | null
  profile_tool: string | null
  engrave_tool: string | null
  project_name: string
  arc_tol: number
  feed_overrides: Record<string, FeedOverride>
  op_order: string[] | null
  skip_ops: string[]
}
export const camOptions = (o: Partial<CamOptions> & { material: string }): CamOptions => ({
  tabs: true, tab_width: 8, tab_height: 2.5, tab_count: null, stock_margin: null, ramp_deg: 3, through_extra: 0.3,
  pocket_tool: null, profile_tool: null, engrave_tool: null, project_name: 'part', arc_tol: 0.008, feed_overrides: {},
  op_order: null, skip_ops: [], ...o,
})

export type OpReport = Record<string, any> & { op: string; kind: string }

export interface ProgramPlan {
  index: number
  filename: string
  tool: Tool
  fs: FeedsSpeeds
  moves: Move[]
  ops: OpReport[]
  est_time_s: number
  gcode: string
  cut_len_mm: number
  has_outline_cut: boolean
}

export interface Operation { id: string; kind: string; label: string; tool_key: string; tool: string; skipped: boolean }

export interface CamPlan {
  programs: ProgramPlan[]
  stock: [number, number, number]
  origin_offset: [number, number]
  material: Material
  warnings: string[]
  unreachable: Record<string, number>
  target_regions: [number, Region][]
  outline: Region
  tab_zones: [number, number, number][]
  holes: Region[]
  exclude_regions: Region[]
  profile_radius: number
  hole_radius: number
  operations: Operation[]
  debug?: Record<string, any>
}

export const totalTimeS = (p: CamPlan) => p.programs.reduce((s, q) => s + q.est_time_s, 0) + 60 * Math.max(0, p.programs.length - 1)

export function planReport(p: CamPlan) {
  return {
    stock_mm: p.stock.map(v => pyRound(v, 2)), origin_offset: p.origin_offset.map(v => pyRound(v, 3)), material: p.material.key,
    est_time_s: pyRound(totalTimeS(p)), warnings: p.warnings, unreachable: p.unreachable, operations: p.operations,
    programs: p.programs.map(q => ({ file: q.filename, tool: q.tool.name, tool_key: q.tool.key, feeds: q.fs, est_time_s: pyRound(q.est_time_s),
      bit: { kind: q.tool.kind, diameter: q.tool.diameter, flute_length: q.tool.flute_length, stickout: q.tool.stickout, shank: q.tool.shank, angle: q.tool.angle },
      ops: q.ops, cut_length_mm: pyRound(q.cut_len_mm) })),
  }
}

// ----------------------------------------------------------------------------- helpers
export function depthLevels(total: number, doc: number): number[] {
  const n = Math.max(1, Math.ceil(total / doc - 1e-9))
  return Array.from({ length: n }, (_, k) => -((total * (k + 1)) / n))
}

const cw = (r: Ring) => r.slice().reverse() // outers come CCW, holes CW

/** Contour-parallel loops (outermost first). Exteriors CW, island rings CCW (climb milling with a CW spindle). */
export function pocketLoops(region: Region, r: number, step: number, maxLoops = 2000): Ring[] {
  const loops: Ring[] = []
  for (let k = 0; k < maxLoops; k++) {
    const g = region.buffer(-(r + k * step), 32)
    if (g.isEmpty) break
    for (const p of g.polygons()) {
      const a = Math.abs(polyAreaSigned(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(polyAreaSigned(h)), 0)
      if (a < 0.05) continue
      loops.push(cw(p.outer))
      for (const h of p.holes) loops.push(cw(h))
    }
  }
  return loops
}
function ringDist2(r: Ring, p: P2): number {
  let best = Infinity
  for (let i = 0, n = r.length; i < n; i++) {
    const a = r[i]!, b = r[(i + 1) % n]!
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0
    const d = (a[0] + t * dx - p[0]) ** 2 + (a[1] + t * dy - p[1]) ** 2
    if (d < best) best = d
  }
  return best
}
function polyAreaSigned(r: Ring) { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i]!, q = r[(i + 1) % r.length]!; a += p[0] * q[1] - q[0] * p[1] } return a / 2 }

export { unreachableArea } from '../geom'
import { unreachableArea } from '../geom'

export function nearestIndex(pts: P2[], x: number, y: number): number {
  let best = 0, bd = Infinity
  pts.forEach((p, i) => { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < bd) { bd = d; best = i } })
  return best
}

class Ctx {
  constructor(readonly lib: Library, readonly opts: CamOptions, readonly material: Material, readonly T: number) {}
  get m() { return this.lib.machine }
}
const newProg = (ctx: Ctx) => new Prog(ctx.m.clearance_z, ctx.m.safe_z, ctx.opts.arc_tol)

/** Rapid to above (x, y) and come down to RAMP_START (or a known-cleared depth at plunge feed). Returns the start Z. */
function enter(prog: Prog, x: number, y: number, zKnownClear: number | null, fs: FeedsSpeeds): number {
  prog.gotoXYRapid(x, y)
  prog.line(x, y, RAMP_START, fs.plunge)
  if (zKnownClear !== null && zKnownClear < RAMP_START - 1e-6) { prog.line(x, y, zKnownClear, fs.plunge); return zKnownClear }
  return RAMP_START
}

type OpKind = 'pocket' | 'vcarve' | 'engrave' | 'drill' | 'hole' | 'chamfer' | 'outline'
type Op = [OpKind, any, string]

export function planCam(analysis: Analysis, meta: DesignMeta, lib: Library, opts: CamOptions): CamPlan {
  const m = lib.machine
  let material: Material
  try { material = lib.resolveMaterial(opts.material) } catch (e) {
    if (e instanceof ForbiddenMaterial || e instanceof UnknownMaterial) throw new CamError(e.message)
    throw e
  }
  if (opts.ramp_deg > m.max_ramp_deg) throw new CamError(`A ${fmtG(opts.ramp_deg)}° ramp is steeper than this machine allows (${fmtG(m.max_ramp_deg)}°).`)
  const T = analysis.thickness
  const margin = opts.stock_margin ?? m.stock_margin_mm
  if (analysis.outline.isEmpty) throw new CamError('The part has no flat bottom face to machine.')
  const [minx, miny, maxx, maxy] = analysis.outline.bounds
  const ox = -minx + margin, oy = -miny + margin
  const stock: [number, number, number] = [maxx - minx + 2 * margin, maxy - miny + 2 * margin, T]
  if (stock[0] > m.travel_mm[0] || stock[1] > m.travel_mm[1])
    throw new CamError(`The board would need to be ${fx(stock[0], 0)} x ${fx(stock[1], 0)} mm, which is bigger than the ${fx(m.travel_mm[0], 0)} x ${fx(m.travel_mm[1], 0)} mm work area.`)
  const tr = (g: Region) => g.translate(ox, oy)
  const outline = tr(analysis.outline)
  const holes = analysis.through_holes.map(tr)
  const pockets: [number, Region][] = analysis.pockets.map(([z, p]) => [z - T, tr(p)])
  const ctx = new Ctx(lib, opts, material, T)
  const plan: CamPlan = { programs: [], stock, origin_offset: [ox, oy], material, warnings: [], unreachable: {}, target_regions: [], outline,
    tab_zones: [], holes: [], exclude_regions: [], profile_radius: 3.175, hole_radius: 3.175, operations: [] }
  if (material.advanced) plan.warnings.push(`${material.name}: advanced material. Clamp rigidly, use lubricant or an air blast, and stay with the machine.`)
  plan.warnings.push(...analysis.warnings)

  const usable = [...lib.planningTools().values()]
  const pocketPref: Record<string, number> = { upcut: 3, straight: 2, compression: 1, downcut: 0 }
  const flats = usable.filter(t => t.kind === 'flat').sort((a, b) =>
    a.diameter - b.diameter || (pocketPref[a.cut_type] ?? 0) - (pocketPref[b.cut_type] ?? 0) || b.flute_length - a.flute_length)
  const vbits = usable.filter(t => t.kind === 'vbit').sort((a, b) => a.diameter - b.diameter)
  if (!flats.length) throw new CamError("No flat end mill is marked 'in my rack' in the tool library. Turn one on under Tools.")
  const throughTotal = T + opts.through_extra
  const toolByKey = (k: string) => { const t = lib.tools.get(k); if (!t) throw new CamError(`Unknown tool '${k}'.`); return t }

  // ---- tool choices
  const capable = flats.filter(t => t.flute_length >= throughTotal && t.stickout >= throughTotal + 3)
  const profilePref: Record<string, number> = { compression: 3, upcut: 2, straight: 1, downcut: 0 }
  const maxBy = <T>(xs: T[], key: (x: T) => number[]) => xs.reduce((a, b) => (cmpTuple(key(b), key(a)) > 0 ? b : a))
  const profileTool = opts.profile_tool ? toolByKey(opts.profile_tool)
    : capable.length ? maxBy(capable, t => [t.diameter, profilePref[t.cut_type] ?? 0, -t.flute_length])
    : maxBy(flats, t => [t.flute_length])
  const vcarveZ = meta.vcarve_z ?? null
  const engravePaths = meta.engrave_paths ?? []
  const opsByTool = new Map<string, Op[]>()
  const opCounts: Record<string, number> = {}
  const addOp = (tool: Tool, kind: OpKind, payload: any) => {
    opCounts[kind] = (opCounts[kind] ?? 0) + 1
    if (!opsByTool.has(tool.key)) opsByTool.set(tool.key, [])
    opsByTool.get(tool.key)!.push([kind, payload, `${kind}${opCounts[kind]}`])
  }

  let grooveMask: Region | null = null
  if (engravePaths.length) {
    grooveMask = Region.unionAll(engravePaths.map(p => {
      const pts: Pt[] = p.points.map(([x, y]) => [x + ox, y + oy])
      return Region.strokes([p.closed ? [...pts, pts[0]!] : pts], 1.5)
    }))
  }

  // ---- pockets (from model faces)
  const vcarveRegions: [number, Region][] = []
  let pocketFaces: [number, Region][] = []
  for (const [z, reg] of pockets) {
    if (reg.area < 1.0) continue
    if (vcarveZ !== null && Math.abs(z + T - vcarveZ) < 1e-3 && vbits.length) { vcarveRegions.push([z, reg]); continue }
    if (grooveMask && reg.within(grooveMask)) continue
    pocketFaces.push([z, reg])
  }
  const merged = new Map<number, Region[]>()
  for (const [z, reg] of pocketFaces) {
    const k = pyRound(z, 3)
    if (!merged.has(k)) merged.set(k, [])
    merged.get(k)!.push(reg)
  }
  pocketFaces = [...merged.entries()].sort((a, b) => b[0] - a[0]).map(([z, rs]) => [z, Region.unionAll(rs)])

  if (pocketFaces.length) {
    let ptool: Tool
    if (opts.pocket_tool) ptool = toolByKey(opts.pocket_tool)
    else {
      ptool = flats[0]!
      const deepest = Math.min(...pocketFaces.map(([z]) => z))
      for (const t of flats.slice().reverse()) {
        const miss = Math.max(...pocketFaces.filter(([, r]) => r.area > 0).map(([, reg]) => unreachableArea(reg, t.diameter / 2) / reg.area))
        if (miss <= 0.02 && t.flute_length >= -deepest + 0.5) { ptool = t; break }
      }
    }
    for (const [z, reg] of pocketFaces) {
      const miss = unreachableArea(reg, ptool.diameter / 2)
      plan.unreachable[`pocket@${fx(-z, 2)}mm`] = reg.area ? pyRound((100 * miss) / reg.area, 2) : 0
    }
    addOp(ptool, 'pocket', pocketFaces)
  }
  for (const vr of vcarveRegions) addOp(opts.engrave_tool ? toolByKey(opts.engrave_tool) : vbits[0]!, 'vcarve', vr)
  if (vcarveZ !== null && !vbits.length && pockets.some(([z]) => Math.abs(z + T - vcarveZ) < 1e-3))
    plan.warnings.push('No V-bit in the tool library: the text is pocketed with a flat bit instead of V-carved.')
  for (const p of engravePaths) addOp(opts.engrave_tool ? toolByKey(opts.engrave_tool) : vbits[0] ?? flats[0]!, 'engrave', p)

  // ---- through cuts
  for (const h of holes) {
    const dEq = 2 * Math.sqrt(h.area / Math.PI)
    const circular = h.length > 0 && Math.abs(h.length - Math.PI * dEq) / (Math.PI * dEq) < 0.01
    const drillTool = flats.find(t => circular && Math.abs(t.diameter - dEq) <= 0.15 && t.flute_length >= throughTotal)
    if (drillTool) { addOp(drillTool, 'drill', h); continue }
    const cands = flats.filter(t => t.diameter <= dEq - 1.0)
    if (!cands.length) {
      plan.warnings.push(`A ${fx(dEq, 1)} mm hole is too small for the smallest bit (${fx(flats[0]!.diameter, 2)} mm) and was skipped.`)
      plan.unreachable[`hole ${fx(dEq, 1)}mm`] = 100.0
      continue
    }
    const deepOk = cands.filter(t => t.flute_length >= throughTotal)
    const ht = cands.includes(profileTool) ? profileTool : (deepOk.length ? deepOk : cands)[(deepOk.length ? deepOk : cands).length - 1]!
    addOp(ht, 'hole', h)
  }
  const ch = meta.chamfer
  if (ch) {
    const want = Number(ch.bit_angle)
    const cbits = usable.filter(t => t.kind === 'vbit' && t.angle && Math.abs(t.angle - want) <= 1.0)
    const w = Number(ch.width)
    if (!cbits.length) {
      plan.warnings.push(`No ${fmtG(want)}° V-bit in the rack: the chamfer is left out. Add one under Tools, or change the chamfer's bit.`)
      plan.exclude_regions.push(outline.boundaryBand(w + 1.0, true))
    } else {
      const cb = maxBy(cbits, t => [t.diameter])
      if (cb.diameter < 2 * w - 1e-6)
        plan.warnings.push(`The ${cb.name} is only ${fx(cb.diameter, 1)} mm wide: the chamfer is cut ${fx(cb.diameter / 2, 1)} mm wide instead of ${fx(w, 1)} mm.`)
      addOp(cb, 'chamfer', [Math.min(Number(ch.size), cb.diameter / 2 / Math.tan(((want / 2) * Math.PI) / 180)), outline])
      plan.exclude_regions.push(outline.boundaryBand(w + 1.0, true))
    }
  }
  addOp(profileTool, 'outline', outline)

  // ---- generate programs
  plan.target_regions = pocketFaces.map(([z, r]) => [z, r])
  plan.holes = holes.slice()
  plan.profile_radius = profileTool.diameter / 2
  plan.hole_radius = profileTool.diameter / 2
  plan.exclude_regions.push(...vcarveRegions.map(([, r]) => r), ...(grooveMask ? [grooveMask] : []))
  const ordered = [...opsByTool.entries()].map((kv, i) => ({ kv, i })).sort((a, b) =>
    Number(a.kv[1].some(o => o[0] === 'outline')) - Number(b.kv[1].some(o => o[0] === 'outline')) ||
    lib.tools.get(a.kv[0])!.diameter - lib.tools.get(b.kv[0])!.diameter || a.i - b.i).map(x => x.kv)
  let seq: [string, OpKind, any, string][] = ordered.flatMap(([tkey, ops]) => ops.map(([k, p, id]) => [tkey, k, p, id] as [string, OpKind, any, string]))
  if (opts.op_order) {
    const rank = new Map(opts.op_order.map((id, i) => [id, i]))
    seq = seq.map((t, i) => ({ t, i })).sort((a, b) => (rank.get(a.t[3]) ?? rank.size) - (rank.get(b.t[3]) ?? rank.size) || a.i - b.i).map(x => x.t)
    let lastInner = -1, firstOutline = seq.length
    seq.forEach((t, i) => { if (t[1] !== 'outline') lastInner = i })
    for (let i = seq.length - 1; i >= 0; i--) if (seq[i]![1] === 'outline') firstOutline = i
    if (firstOutline < lastInner) {
      seq = [...seq.filter(t => t[1] !== 'outline'), ...seq.filter(t => t[1] === 'outline')]
      plan.warnings.push('The cut-out always runs last, so the part stays held while everything else is cut.')
    }
  }
  const skip = new Set(opts.skip_ops ?? [])
  const labels: Record<string, string> = { pocket: 'Pockets', vcarve: 'V-carve', engrave: 'Engrave', drill: 'Drill hole', hole: 'Cut out a hole',
    outline: 'Cut out the part', chamfer: 'Chamfer the top edge' }
  for (const [tkey, kind, payload, oid] of seq) {
    let extra = ''
    if (kind === 'drill' || kind === 'hole') extra = ` (${fx(2 * Math.sqrt((payload as Region).area / Math.PI), 1)} mm)`
    else if (kind === 'pocket') extra = ` (${payload.length} depth${payload.length !== 1 ? 's' : ''})`
    plan.operations.push({ id: oid, kind, label: (labels[kind] ?? kind) + extra, tool_key: tkey, tool: lib.tools.get(tkey)!.name, skipped: skip.has(oid) })
  }
  for (const [tkey, kind, payload, oid] of seq) {
    if (!skip.has(oid)) continue
    const r = lib.tools.get(tkey)!.diameter / 2
    if (kind === 'pocket') {
      plan.exclude_regions.push(...(payload as [number, Region][]).map(([, reg]) => reg))
      plan.target_regions = plan.target_regions.filter(([, reg]) => !(payload as [number, Region][]).some(([, q]) => q === reg))
    } else if (kind === 'drill' || kind === 'hole') {
      plan.holes = plan.holes.filter(h => h !== payload)
      plan.exclude_regions.push((payload as Region).buffer(2 * r + 1.0))
    } else if (kind === 'outline') plan.exclude_regions.push((payload as Region).boundaryBand(2 * r + 1.0))
    else if (kind === 'vcarve') plan.exclude_regions.push(payload[1])
  }
  const run = seq.filter(t => !skip.has(t[3]))
  if (!run.length) throw new CamError('Every operation is turned off, so there is nothing to cut.')
  if (skip.size && seq.some(t => t[1] === 'outline' && skip.has(t[3]))) plan.warnings.push('The cut-out is turned off: the part will stay attached to the board.')
  const groups: [string, [OpKind, any, string][]][] = []
  for (const [tkey, kind, payload, oid] of run) {
    const last = groups[groups.length - 1]
    if (last && last[0] === tkey) last[1].push([kind, payload, oid])
    else groups.push([tkey, [[kind, payload, oid]]])
  }
  const n = groups.length
  groups.forEach(([tkey, ops], gi) => {
    const idx = gi + 1
    const tool = lib.tools.get(tkey)!
    const [fs, notes] = applyOverride(computeFeeds(material, tool, m), opts.feed_overrides?.[tkey], tool, m)
    plan.warnings.push(...notes)
    const prog = newProg(ctx)
    const reports: OpReport[] = []
    let hasOutline = false
    for (const [kind, payload, oid] of ops) {
      const before = reports.length
      if (kind === 'pocket') reports.push(...opPocket(prog, ctx, tool, fs, payload))
      else if (kind === 'vcarve') reports.push(opVcarve(prog, ctx, tool, fs, payload[0], payload[1]))
      else if (kind === 'engrave') reports.push(opEngrave(prog, ctx, tool, fs, payload, [ox, oy]))
      else if (kind === 'drill') reports.push(opDrill(prog, ctx, tool, fs, payload))
      else if (kind === 'hole') reports.push(opProfile(prog, ctx, tool, fs, payload, true, plan, throughTotal))
      else if (kind === 'chamfer') reports.push(opChamfer(prog, ctx, tool, fs, payload[0], payload[1]))
      else if (kind === 'outline') { hasOutline = true; reports.push(opProfile(prog, ctx, tool, fs, payload, false, plan, throughTotal)) }
      for (const r of reports.slice(before)) r.id = oid
    }
    let [est, cutLen] = moveTimeS(prog.moves, m, [0, 0, m.clearance_z])
    est += m.spindle_wait_s
    const nxt = idx < n ? lib.tools.get(groups[idx]![0])!.name : null
    const fname = `${String(idx).padStart(2, '0')}_${tool.key}_${fx(tool.diameter, 2)}mm.nc`
    const gcode = postGrbl(prog.moves, { title: `${opts.project_name} - ${material.name}`, tool, fs, material, machine: m, stock, index: idx, count: n,
      ops: reports.map(o => o.op), estS: est, nextTool: nxt })
    plan.programs.push({ index: idx, filename: fname, tool, fs, moves: prog.moves, ops: reports, est_time_s: est, gcode, cut_len_mm: cutLen, has_outline_cut: hasOutline })
  })
  return plan
}

function cmpTuple(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return a.length - b.length
}

// ----------------------------------------------------------------------------- operations
function opPocket(prog: Prog, ctx: Ctx, tool: Tool, fs: FeedsSpeeds, faces: [number, Region][]): OpReport[] {
  const r = tool.diameter / 2
  const step = fs.stepover
  const levelSet = new Set<number>()
  for (const [z] of faces) { for (const zl of depthLevels(-z, fs.doc)) levelSet.add(pyRound(zl, 4)); levelSet.add(pyRound(z, 4)) }
  const levels = [...levelSet].sort((a, b) => b - a)
  let prevZone: Region | null = null, prevLevel: number | null = null, nLoops = 0
  const rampFeed = fs.feed * 0.7
  for (const zl of levels) {
    const region = Region.unionAll(faces.filter(([z]) => z <= zl + 1e-6).map(([, reg]) => reg))
    if (region.isEmpty) continue
    const zone = region.buffer(-r + 0.01)
    const loops = pocketLoops(region, r, step)
    if (!loops.length) continue
    const remaining = loops.slice()
    let cur: P2 | null = null
    let prevRingSwept: Region | null = null
    let first = true
    const zoneB = zone.buffer(0.02)
    const prevZoneB = prevZone?.buffer(0.02) ?? null
    while (remaining.length) {
      let ring: Ring
      if (cur === null) ring = remaining.shift()!
      else {
        let bj = 0, bd = Infinity
        // nearest ring by true distance to its edges (a lap can end mid-edge, far from any vertex)
        remaining.forEach((rr, q) => { const d = ringDist2(rr, cur!); if (d < bd) { bd = d; bj = q } })
        ring = remaining.splice(bj, 1)[0]!
      }
      const cp = new ClosedPath(ring)
      if (cp.P < 1e-6) continue
      const k0 = nearestIndex(cp.pts, ...(cur ?? cp.pts[0]!) as [number, number])
      const s0 = cp.cum[k0]!
      const [sx, sy] = cp.pts[k0]!
      let linked = false
      if (cur !== null) {
        const link: Ring = [[prog.x, prog.y], [sx, sy]]
        if (prevRingSwept && prog.z < -1e-6 && prevRingSwept.buffer(0.01).containsLine(link) && zoneB.containsLine(link)) {
          prog.line(sx, sy, prog.z, fs.feed); linked = true
        }
      }
      if (!linked) {
        if (first && prevZoneB && prog.z < -1e-6 && prevZoneB.containsLine([[prog.x, prog.y], [sx, sy]])) prog.line(sx, sy, prog.z, fs.feed)
        else {
          const zKnown = prevLevel !== null && prevZoneB && prevZoneB.containsPoint([sx, sy]) ? prevLevel : null
          if (prog.z < prog.clearZ - 1e-9) prog.retract()
          enter(prog, sx, sy, zKnown, fs)
        }
      }
      const [pts, endS] = closedLevel(cp, s0, prog.z, zl, ctx.opts.ramp_deg)
      prog.emitPath3d(pts, fs.feed, rampFeed)
      cur = cp.xy(endS)
      prevRingSwept = Region.strokes([[...ring, ring[0]!]], r * 0.98)
      first = false
      nLoops++
    }
    prevZone = zone; prevLevel = zl
  }
  prog.retract()
  return faces.map(([z, reg]) => ({ op: `pocket ${fx(-z, 2)} mm deep`, kind: 'pocket', depth: pyRound(-z, 3), area_mm2: pyRound(reg.area, 1),
    unreachable_pct: reg.area ? pyRound((100 * unreachableArea(reg, r)) / reg.area, 2) : 0, passes: levels.length, loops: nLoops, entry: 'ramp' }))
}

/** V-carve-lite: loops at increasing inset d, depth = d / tan(half angle), capped at the design depth. */
function opVcarve(prog: Prog, ctx: Ctx, tool: Tool, fs: FeedsSpeeds, zFloor: number, region: Region): OpReport {
  const half = (((tool.angle ?? 60) / 2) * Math.PI) / 180
  const depthMax = Math.min(-zFloor, tool.flute_length - 1.0)
  const dCap = depthMax * Math.tan(half)
  const step = Math.max(0.2, Math.min(fs.stepover, 0.4))
  const ds: number[] = []
  for (let d = step; d < dCap - 1e-6; d += step) ds.push(d)
  ds.push(dCap)
  const flatStep = Math.max(step, 0.8 * dCap)
  const dsFlat: number[] = []
  for (let d = dCap + flatStep; d < 400; d += flatStep) dsFlat.push(d)
  const rampFeed = fs.feed * 0.7
  let n = 0
  let swept = false
  const inner = region.buffer(-0.05)
  for (const d of [...ds, ...dsFlat]) {
    const g = region.buffer(-d, 24)
    if (g.isEmpty) { if (d > dCap) break; continue }
    const z = -Math.min(d / Math.tan(half), depthMax)
    for (const p of g.polygons()) {
      for (const ring of [cw(p.outer), ...p.holes.map(cw)]) {
        if (ring.length < 3 || ringLength(ring) < 0.3) continue
        const cp = new ClosedPath(ring)
        const k0 = nearestIndex(cp.pts, prog.x, prog.y)
        const s0 = cp.cum[k0]!
        const [sx, sy] = cp.pts[k0]!
        let linkOk = false
        if (prog.z < -1e-6 && swept) {
          const link: Ring = [[prog.x, prog.y], [sx, sy]]
          linkOk = inner.containsLine(link) && Math.hypot(sx - prog.x, sy - prog.y) < 3.0
        }
        if (linkOk) prog.line(sx, sy, prog.z, fs.feed)
        else { if (prog.z < prog.clearZ - 1e-9) prog.retract(); enter(prog, sx, sy, null, fs) }
        const [pts] = closedLevel(cp, s0, prog.z, z, ctx.opts.ramp_deg)
        prog.emitPath3d(pts, fs.feed, rampFeed)
        swept = true
        n++
      }
    }
  }
  prog.retract()
  return { op: `V-carve ${fx(depthMax, 2)} mm deep`, kind: 'vcarve', depth: pyRound(depthMax, 3), area_mm2: pyRound(region.area, 1), loops: n, entry: 'ramp' }
}

function opEngrave(prog: Prog, ctx: Ctx, _tool: Tool, fs: FeedsSpeeds, path: EngravePath, off: [number, number]): OpReport {
  let pts: P2[] = path.points.map(([x, y]) => [x + off[0], y + off[1]])
  const depth = Number(path.depth)
  const rampFeed = fs.feed * 0.7
  if (path.closed) {
    const cp = new ClosedPath(pts)
    const k0 = nearestIndex(cp.pts, prog.x, prog.y)
    let s0 = cp.cum[k0]!
    const [sx, sy] = cp.pts[k0]!
    if (prog.z < prog.clearZ - 1e-9) prog.retract()
    enter(prog, sx, sy, null, fs)
    for (const zl of depthLevels(depth, fs.doc)) {
      const [p3, s1] = closedLevel(cp, s0, prog.z, zl, ctx.opts.ramp_deg)
      s0 = s1
      prog.emitPath3d(p3, fs.feed, rampFeed)
    }
  } else {
    const a = pts[0]!, b = pts[pts.length - 1]!
    if (Math.hypot(a[0] - prog.x, a[1] - prog.y) > Math.hypot(b[0] - prog.x, b[1] - prog.y)) pts = pts.slice().reverse()
    if (prog.z < prog.clearZ - 1e-9) prog.retract()
    enter(prog, pts[0]![0], pts[0]![1], null, fs)
    prog.emitPath3d(openLevels(pts, 0, -depth, fs.doc, ctx.opts.ramp_deg, RAMP_START), fs.feed, rampFeed)
  }
  prog.retract()
  return { op: `engrave line ${fx(depth, 2)} mm deep`, kind: 'engrave', depth, length_mm: pyRound(ringLength(pts, false), 1), entry: 'ramp' }
}

/** V-bit tip along the part outline: the cone cuts the bevel inside and only air outside. */
function opChamfer(prog: Prog, ctx: Ctx, _tool: Tool, fs: FeedsSpeeds, depth: number, outline: Region): OpReport {
  const poly = outline.largest()!
  const cp = new ClosedPath(poly.outer)
  const k0 = nearestIndex(cp.pts, prog.x, prog.y)
  let s0 = cp.cum[k0]!
  const [sx, sy] = cp.pts[k0]!
  if (prog.z < prog.clearZ - 1e-9) prog.retract()
  enter(prog, sx, sy, null, fs)
  const levels = depthLevels(depth, fs.doc)
  for (const zl of levels) {
    const [p3, s1] = closedLevel(cp, s0, prog.z, zl, ctx.opts.ramp_deg)
    s0 = s1
    prog.emitPath3d(p3, fs.feed, fs.feed * 0.7)
  }
  prog.retract()
  return { op: `chamfer ${fx(depth, 2)} mm deep`, kind: 'chamfer', depth: pyRound(depth, 3), passes: levels.length,
    length_mm: pyRound(ringLength(poly.outer), 1), entry: 'ramp' }
}

function opDrill(prog: Prog, ctx: Ctx, _tool: Tool, fs: FeedsSpeeds, hole: Region): OpReport {
  const [cx, cy] = hole.centroid
  const total = ctx.T + ctx.opts.through_extra
  const peck = fs.doc
  if (prog.z < prog.clearZ - 1e-9) prog.retract()
  prog.gotoXYRapid(cx, cy)
  prog.line(cx, cy, RAMP_START, fs.plunge)
  let z = 0, n = 0
  while (z > -total + 1e-9) {
    const zNew = Math.max(z - peck, -total)
    prog.line(cx, cy, zNew, fs.plunge)
    n++
    if (zNew <= -total + 1e-9) break
    prog.line(cx, cy, RAMP_START, fs.plunge)
    prog.line(cx, cy, zNew + 0.5, fs.plunge)
    z = zNew
  }
  prog.retract()
  const p0 = hole.polygons()[0]!.outer[0]!
  return { op: `peck drill ${fx(2 * Math.hypot(p0[0] - cx, p0[1] - cy), 1)} mm hole`, kind: 'drill', pecks: n, depth: pyRound(total, 2), entry: 'peck' }
}

const rampLimit = (ctx: Ctx) => Math.min(8.0, ctx.m.max_ramp_deg * 0.8)

function opProfile(prog: Prog, ctx: Ctx, tool: Tool, fs: FeedsSpeeds, poly: Region, inside: boolean, plan: CamPlan, throughTotal: number): OpReport {
  const r = tool.diameter / 2
  const opts = ctx.opts
  let ring: Ring
  if (inside) {
    const g = poly.buffer(-r, 64)
    if (g.isEmpty) {
      plan.warnings.push(`A ${fx(poly.area, 0)} mm² cut-out is too small for the ${tool.name} and was skipped.`)
      return { op: 'inside profile skipped', kind: 'profile_inside', skipped: true }
    }
    ring = cw(g.largest()!.outer) // CW inside the hole = climb
  } else ring = poly.buffer(r, 64).largest()!.outer // CCW around the part = climb
  const cp = new ClosedPath(ring)
  const levels = depthLevels(throughTotal, fs.doc)
  const tabH = Math.min(opts.tab_height, ctx.T * 0.5)
  const topZ = -ctx.T + tabH
  const floorZ = -throughTotal
  let nTabs = 0
  let tabs: TabProfile | null = null
  if (opts.tabs && (!inside || poly.area > 400)) {
    nTabs = opts.tab_count || (!inside ? Math.max(3, Math.min(8, Math.ceil(cp.P / 150))) : 3)
    tabs = makeTabs(cp.P, nTabs, opts.tab_width, topZ, floorZ, 0, Math.max(2, rampLimit(ctx)))
    for (const c of tabs.centres) { const [x, y] = cp.xy(c); plan.tab_zones.push([x, y, opts.tab_width / 2 + r]) }
  }
  const rampFeed = fs.feed * 0.7
  let s0 = 0
  const [sx, sy] = cp.pts[0]!
  if (prog.z < prog.clearZ - 1e-9) prog.retract()
  enter(prog, sx, sy, null, fs)
  for (const zl of levels) {
    const useTabs = tabs && zl < topZ - 1e-6 ? tabs : null
    const [pts, s1] = closedLevel(cp, s0, prog.z, zl, opts.ramp_deg, useTabs)
    s0 = s1
    prog.emitPath3d(pts, fs.feed, rampFeed)
  }
  prog.retract()
  return { op: (inside ? 'inside profile' : 'outside profile') + ` (through, ${levels.length} passes)`, kind: inside ? 'profile_inside' : 'profile_outside',
    depth: pyRound(throughTotal, 2), passes: levels.length, tabs: nTabs, tab_height: nTabs ? pyRound(tabH, 2) : 0, entry: 'ramp/helix', length_mm: pyRound(cp.P, 1) }
}
