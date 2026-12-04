// Z-map (height-map) material-removal simulation of flat / V / ball tools, with engagement metrics.
import type { Parsed } from './gcode'
import { segPoints, segXYLen } from './gcode'
import { Region } from './geom'
import type { MachineProfile, Tool } from './library'
import { segLength } from './gcode'
import { rasterize } from './raster'

/** round() to an integer, ties to even (exact for doubles, like Python's round on a float). */
export function rint(v: number): number {
  const f = Math.floor(v)
  const d = v - f
  if (d > 0.5) return f + 1
  if (d < 0.5) return f
  return f % 2 === 0 ? f : f + 1
}

export interface ToolProfile { rc: number; w: number; mask: Uint8Array; off: Float32Array; inner: Uint8Array }

/** Radius in cells, footprint, tool-surface height above the tip per cell, shrunken footprint for metrics. */
export function toolProfile(tool: Tool, res: number): ToolProfile {
  const r = tool.diameter / 2
  const rc = Math.ceil(r / res)
  const w = 2 * rc + 1
  const mask = new Uint8Array(w * w), inner = new Uint8Array(w * w), off = new Float32Array(w * w)
  const innerR = Math.max(r - 1.5 * res, r * 0.5)
  for (let yy = -rc; yy <= rc; yy++)
    for (let xx = -rc; xx <= rc; xx++) {
      const k = (yy + rc) * w + (xx + rc)
      const rho = Math.hypot(xx, yy) * res
      mask[k] = rho <= r + 1e-9 ? 1 : 0
      inner[k] = rho <= innerR ? 1 : 0
      if (tool.kind === 'vbit') off[k] = Math.min(rho / Math.tan((((tool.angle ?? 60) / 2) * Math.PI) / 180), tool.flute_length)
      else if (tool.kind === 'ball') off[k] = r - Math.sqrt(Math.max(r * r - rho * rho, 0))
      else off[k] = 0
    }
  return { rc, w, mask, off, inner }
}

export interface ProgSim {
  deepest: number
  max_engagement: number
  worst_line: number
  max_plunge_into_stock: number
  plunge_line: number
  rapid_cuts: number
  stamps: number
}
const newProgSim = (): ProgSim => ({ deepest: 0, max_engagement: 0, worst_line: 0, max_plunge_into_stock: 0, plunge_line: 0, rapid_cuts: 0, stamps: 0 })

export interface SimResult {
  events?: SimEvent[]; H: Float32Array; nx: number; ny: number; res: number; stock: [number, number, number]; progs: ProgSim[] }
export const simDeepest = (s: SimResult) => { let m = Infinity; for (const v of s.H) if (v < m) m = v; return m }

export function chooseRes(stock: [number, number, number], base = 0.25, maxCells = 2.6e6): number {
  return Math.max(base, Math.sqrt((stock[0] * stock[1]) / maxCells))
}

export function simulate(programs: [Parsed, Tool][], stock: [number, number, number], res0?: number, rec?: EventOptions): SimResult {
  const res = res0 || chooseRes(stock)
  const nx = Math.trunc(stock[0] / res) + 2, ny = Math.trunc(stock[1] / res) + 2
  const H = new Float32Array(nx * ny)
  const out: SimResult = { H, nx, ny, res, stock, progs: [] }
  const ev = rec ? new EventLog() : null
  const lastCut = rec ? new Int32Array(nx * ny).fill(-1) : null       // global segment that last lowered each cell (to time gouges)
  const segTime: number[][] = []                                     // per program: start time of each segment
  let gseg = 0
  const segRefs: [number, number][] = []                              // global segment -> [program, segment]
  programs.forEach(([parsed, tool], pi) => {
    const { rc, w, mask, off, inner } = toolProfile(tool, res)
    const ps = newProgSim()
    const times: number[] = []
    let t = 0
    const doc = rec?.docs[pi] ?? Infinity
    const holderR = Math.max(tool.shank, tool.diameter) / 2 + 6        // collet nut, roughly
    const hrc = Math.ceil(holderR / res)
    const [tx, ty] = rec?.machine.travel_mm ?? [Infinity, Infinity]
    const [ox, oy] = rec?.machine.work_origin_mm ?? [0, 0]
    const floor = -(stock[2] + (rec?.machine.spoilboard_allowance_mm ?? 0.5))
    parsed.segs.forEach((s, si) => {
      times.push(t)
      const tSeg = t
      if (rec) { const L = segLength(s); const sp = (s.kind === 'rapid' ? rec.machine.rapid_mm_min : Math.max(s.feed, 1)) / 60; t += L > 0 ? (L / sp) * 1.12 : 0 }
      segRefs.push([pi, si])
      const g = gseg++
      if (ev) {
        for (const p of [s.p1]) {
          if (p[0] + ox < -1e-6 || p[0] + ox > tx + 1e-6 || p[1] + oy < -1e-6 || p[1] + oy > ty + 1e-6)
            ev.add(pi, si, tSeg, s.lineNo, 'travel', 'fail', p, 0)
        }
        if (s.kind !== 'rapid' && Math.min(s.p0[2], s.p1[2]) < floor - 1e-6) ev.add(pi, si, tSeg, s.lineNo, 'spoilboard', 'fail', s.p1, floor - Math.min(s.p0[2], s.p1[2]))
      }
      const pts = s.kind === 'arc' ? segPoints(s, 0.05) : [s.p0, s.p1]
      const samples: [number, number, number][] = [[...pts[0]!]]
      for (let q = 0; q < pts.length - 1; q++) {
        const a = pts[q]!, b = pts[q + 1]!
        const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        const k = Math.max(1, Math.ceil(L / res))
        for (let i = 1; i <= k; i++) {
          const t = i / k
          samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t])
        }
      }
      const vertical = s.kind !== 'rapid' && Math.hypot(s.p1[0] - s.p0[0], s.p1[1] - s.p0[1]) < 1e-9 && s.p1[2] < s.p0[2] - 1e-9
      if (s.kind === 'rapid' && Math.min(s.p0[2], s.p1[2]) < -1e-6 && segXYLen(s) > 1e-6) ps.rapid_cuts++
      if (vertical) {
        const [x, y] = samples[0]!
        const ix = rint(x / res), iy = rint(y / res)
        const x0 = Math.max(0, ix - rc), x1 = Math.min(nx, ix + rc + 1), y0 = Math.max(0, iy - rc), y1 = Math.min(ny, iy + rc + 1)
        if (x0 < x1 && y0 < y1) {
          let hmax = -1e9, any = false
          for (let yy = y0; yy < y1; yy++)
            for (let xx = x0; xx < x1; xx++) {
              const k = (yy - iy + rc) * w + (xx - ix + rc)
              if (inner[k]) { any = true; const h = H[yy * nx + xx]! - off[k]!; if (h > hmax) hmax = h }   // a ball's side sits higher than its tip
            }
          if (any) {
            const pl = hmax - s.p1[2]
            if (pl > ps.max_plunge_into_stock) { ps.max_plunge_into_stock = pl; ps.plunge_line = s.lineNo }
            if (ev && pl > doc * 1.05 + 0.02) ev.add(pi, si, tSeg, s.lineNo, 'plunge', 'fail', s.p1, pl)
          }
        }
      }
      for (const [x, y, z] of samples) {
        if (z >= 0) continue
        const ix = rint(x / res), iy = rint(y / res)
        const x0 = Math.max(0, ix - rc), x1 = Math.min(nx, ix + rc + 1)
        const y0 = Math.max(0, iy - rc), y1 = Math.min(ny, iy + rc + 1)
        if (x0 >= x1 || y0 >= y1) continue
        let rmax = -1e9, any = false
        for (let yy = y0; yy < y1; yy++)
          for (let xx = x0; xx < x1; xx++) {
            const k = (yy - iy + rc) * w + (xx - ix + rc)
            if (inner[k]) { any = true; const d = H[yy * nx + xx]! - (z + off[k]!); if (d > rmax) rmax = d }
          }
        if (!any) rmax = -1
        if (rmax > 0 && s.kind !== 'rapid') {
          if (rmax > ps.max_engagement) { ps.max_engagement = rmax; ps.worst_line = s.lineNo }
          ps.stamps++
        }
        if (rmax > 0) {
          if (ev) {
            if (s.kind === 'rapid') ev.add(pi, si, tSeg, s.lineNo, 'rapid', 'fail', [x, y, z], rmax)
            else if (rmax > doc * 1.05 + 0.02) ev.add(pi, si, tSeg, s.lineNo, 'overload', 'fail', [x, y, z], rmax)
            // the collet/holder: its bottom sits `stickout` above the tip
            const hb = z + tool.stickout
            if (hb < -1e-6) {
              let hmax = -1e9
              for (let yy = Math.max(0, iy - hrc); yy < Math.min(ny, iy + hrc + 1); yy++)
                for (let xx = Math.max(0, ix - hrc); xx < Math.min(nx, ix + hrc + 1); xx++)
                  if (Math.hypot(xx - ix, yy - iy) * res <= holderR && H[yy * nx + xx]! > hmax) hmax = H[yy * nx + xx]!
              if (hmax > hb + 0.2) ev.add(pi, si, tSeg, s.lineNo, 'holder', 'fail', [x, y, z], hmax - hb)
            }
          }
          for (let yy = y0; yy < y1; yy++)
            for (let xx = x0; xx < x1; xx++) {
              const k = (yy - iy + rc) * w + (xx - ix + rc)
              if (!mask[k]) continue
              const surf = Math.fround(z + off[k]!)
              const idx = yy * nx + xx
              if (surf < H[idx]!) { H[idx] = surf; if (lastCut) lastCut[idx] = g }
            }
          ps.deepest = Math.min(ps.deepest, z)
        }
      }
    })
    segTime.push(times)
    out.progs.push(ps)
  })
  if (ev && rec) {
    // plunges straight into wood deeper than a pass allows
    // (recorded during the run below via ps metrics is per program; here we only add gouges)
    if (rec.target) {
      const T0 = rec.target, seen = new Uint8Array(nx * ny)
      // only judge cells well inside a feature (≥0.8 mm from where the design changes): edges are rasterisation noise
      const T = new Float32Array(T0), kk0 = Math.round(0.8 / res) + 1
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i, t = T0[k]!
        if (Number.isNaN(t)) continue
        for (const [di, dj] of [[kk0, 0], [-kk0, 0], [0, kk0], [0, -kk0]] as [number, number][]) {
          const a = i + di, b = j + dj
          if (a < 0 || b < 0 || a >= nx || b >= ny || !(Math.abs(T0[b * nx + a]! - t) < 1e-3)) { T[k] = NaN; break }
        }
      }
      for (let k0 = 0; k0 < T.length; k0++) {
        if (seen[k0] || Number.isNaN(T[k0]!) || !(H[k0]! < T[k0]! - 0.3)) continue
        // flood the gouged patch, remember its deepest cell and the move that made it
        const stack = [k0]; seen[k0] = 1
        let n = 0, worst = 0, wk = k0
        while (stack.length) {
          const k = stack.pop()!; n++
          const d = T[k]! - H[k]!
          if (d > worst) { worst = d; wk = k }
          const i = k % nx, j = (k - i) / nx
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
            const a = i + di, b = j + dj
            if (a < 0 || b < 0 || a >= nx || b >= ny) continue
            const kk = b * nx + a
            if (!seen[kk] && !Number.isNaN(T[kk]!) && H[kk]! < T[kk]! - 0.3) { seen[kk] = 1; stack.push(kk) }
          }
        }
        if (n * res * res < 1.5 || lastCut![wk]! < 0) continue
        const [pi, si] = segRefs[lastCut![wk]!]!
        const sg = programs[pi]![0].segs[si]!
        ev.add(pi, si, segTime[pi]![si]!, sg.lineNo, 'gouge', 'warn', [(wk % nx) * res, Math.floor(wk / nx) * res, H[wk]!], worst, n * res * res)
      }
    }
    out.events = ev.list()
  }
  return out
}

// --------------------------------------------------------------------------- cut-simulation events
export type SimEventKind = 'rapid' | 'overload' | 'plunge' | 'holder' | 'gouge' | 'travel' | 'spoilboard'
export interface SimEvent { prog: number; seg: number; t: number; line: number; kind: SimEventKind; severity: 'fail' | 'warn'; at: [number, number, number]; value: number; area_mm2?: number; count: number }
export interface EventOptions { machine: MachineProfile; docs: number[]; target?: Float32Array | null }
class EventLog {
  private ev: SimEvent[] = []
  private last = new Map<string, SimEvent>()
  add(prog: number, seg: number, t: number, line: number, kind: SimEventKind, severity: 'fail' | 'warn', at: readonly number[], value: number, area?: number) {
    const key = `${prog}:${kind}`
    const prev = this.last.get(key)
    // one event per stretch of trouble: merge into the previous one if it was moments ago
    if (prev && kind !== 'gouge' && (seg - prev.seg <= 40 || t - prev.t <= 3)) {
      prev.count++; if (value > prev.value) prev.value = value
      prev.seg = Math.max(prev.seg, seg)
      return
    }
    const e: SimEvent = { prog, seg, t, line, kind, severity, at: [at[0]!, at[1]!, at[2]!], value, count: 1 }
    if (area !== undefined) e.area_mm2 = area
    this.ev.push(e); this.last.set(key, e)
  }
  list(): SimEvent[] {
    return this.ev.sort((a, b) => a.prog - b.prog || a.t - b.t).map(e => ({ ...e, t: Math.round(e.t * 1000) / 1000, value: Math.round(e.value * 100) / 100,
      at: e.at.map(v => Math.round(v * 100) / 100) as [number, number, number], ...(e.area_mm2 !== undefined ? { area_mm2: Math.round(e.area_mm2 * 10) / 10 } : {}) }))
  }
}

export interface TargetPlan {
  stock: [number, number, number]
  outline: Region
  profile_radius: number
  hole_radius: number
  holes: Region[]
  target_regions: [number, Region][]
  exclude_regions: Region[]
}

/** Rasterise what the finished part SHOULD look like (height rel. to stock top); NaN where the design isn't compared. */
export function designTarget(plan: TargetPlan, res: number, nx: number, ny: number, throughExtra = 0.3): Float32Array {
  const T = plan.stock[2]
  const through = -(T + throughExtra)
  const target = new Float32Array(nx * ny).fill(NaN)
  const R = (g: Region) => rasterize(g, nx, ny, res)
  const inside = R(plan.outline)
  for (let k = 0; k < target.length; k++) if (inside[k]) target[k] = 0
  const r2 = 2 * plan.profile_radius
  const kOut = R(plan.outline.buffer(Math.max(r2 - 0.5, 0.5))), kIn = R(plan.outline.buffer(0.5))
  for (let k = 0; k < target.length; k++) if (kOut[k] && !kIn[k]) target[k] = through
  for (const h of plan.holes) {
    const hk = R(h)
    const core = R(h.buffer(-Math.max(2 * plan.hole_radius - 0.5, 0.5)))
    for (let k = 0; k < target.length; k++) if (hk[k]) target[k] = core[k] ? NaN : through
  }
  for (const [z, reg] of plan.target_regions) {
    const m = R(reg)
    for (let k = 0; k < target.length; k++) if (m[k]) target[k] = z
  }
  for (const reg of plan.exclude_regions) {
    const m = R(reg.buffer(0.6))
    for (let k = 0; k < target.length; k++) if (m[k]) target[k] = NaN
  }
  return target
}
