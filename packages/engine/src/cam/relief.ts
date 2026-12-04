// Toolpaths for a 3D relief (a carved height map). Three steps, each inside the same per-pass depth limits as every job:
// 1. Roughing with a flat end mill in levels (a "z-level raster"), leaving a little wood for finishing.
// 2. Rest clean-up with the finishing bit, in levels, only where the roughing bit was too big to reach.
// 3. Finishing: the ball-nose bit follows the surface in parallel rows (a "raster").
// The board is the stock: carved in place, not cut out. X0 Y0 = the board's lower-left corner, Z0 = its top.
import { applyOverride, computeFeeds, type FeedsSpeeds } from '../feeds'
import { Region } from '../geom'
import { ForbiddenMaterial, UnknownMaterial, type Library, type Tool } from '../library'
import type { Relief } from '../relief'
import { chooseRes, rint, toolProfile } from '../sim'
import { fx, pyRound } from '../util'
import { CamError, type CamOptions, type CamPlan, type OpReport } from './planner'
import { moveTimeS, postGrbl } from './post'
import { Prog, type P3 } from './toolpath'

export const ROUGH_LEAVE = 0.3
const LIFT = 1.0

interface Grid { nx: number; ny: number; data: Float64Array }

/** Lowest the bit's TIP can go with its centre over each cell without cutting into the design (a "drop cutter"). */
export function tipMap(surf: Grid, res: number, tool: Tool): Float64Array {
  const r = tool.diameter / 2
  const n = Math.max(1, Math.ceil(r / res))
  const offs: [number, number, number][] = []
  for (let dy = -n; dy <= n; dy++) for (let dx = -n; dx <= n; dx++) {
    const d = Math.hypot(dx * res, dy * res)
    if (d > r + 1e-9) continue
    offs.push([dx, dy, tool.kind === 'ball' ? Math.sqrt(Math.max(r * r - d * d, 0)) - r : 0])
  }
  const { nx, ny, data } = surf
  const out = new Float64Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let best = -Infinity
    for (const [dx, dy, s] of offs) {
      const x = i + dx, y = j + dy
      const v = (x < 0 || y < 0 || x >= nx || y >= ny ? -1e3 : data[y * nx + x]!) + s
      if (v > best) best = v
    }
    out[j * nx + i] = best
  }
  return out
}

function runsOf(row: (i: number) => boolean, n: number): [number, number][] {
  const out: [number, number][] = []
  let a: number | null = null
  for (let i = 0; i < n; i++) {
    const v = row(i)
    if (v && a === null) a = i
    else if (!v && a !== null) { out.push([a, i - 1]); a = null }
  }
  if (a !== null) out.push([a, n - 1])
  return out
}

/** The wood left on the board, on the safety simulation's own grid and removed the way it removes it. */
export class Stock {
  top: Float32Array
  private prof = new Map<string, { full: [Int32Array, Int32Array, Float64Array]; inner: [Int32Array, Int32Array, Float64Array] }>()
  constructor(readonly nx: number, readonly ny: number, readonly res: number) { this.top = new Float32Array(nx * ny) }

  private profile(tool: Tool) {
    let p = this.prof.get(tool.key)
    if (!p) {
      const tp = toolProfile(tool, this.res)
      const take = (m: Uint8Array): [Int32Array, Int32Array, Float64Array] => {
        const dy: number[] = [], dx: number[] = [], off: number[] = []
        for (let y = 0; y < tp.w; y++) for (let x = 0; x < tp.w; x++) if (m[y * tp.w + x]) { dy.push(y - tp.rc); dx.push(x - tp.rc); off.push(tp.off[y * tp.w + x]!) }
        return [Int32Array.from(dy), Int32Array.from(dx), Float64Array.from(off)]
      }
      p = { full: take(tp.mask), inner: take(tp.inner) }
      this.prof.set(tool.key, p)
    }
    return p
  }

  /** The simulation spaces stamps along the 3D move. */
  private stamps(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number): [number[], number[], number[]] {
    const L = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2)
    const k = Math.max(1, Math.ceil(L / this.res))
    const ix: number[] = [], iy: number[] = [], zs: number[] = []
    for (let s = 0; s <= k; s++) {
      const t = s / k
      ix.push(rint((x0 + (x1 - x0) * t) / this.res)); iy.push(rint((y0 + (y1 - y0) * t) / this.res)); zs.push(z0 + (z1 - z0) * t)
    }
    return [ix, iy, zs]
  }

  /** Most wood any stamp of this move takes above the bit's surface (the step-down check's measure). */
  removal(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, tool: Tool): number {
    const [dy, dx, off] = this.profile(tool).inner
    const [ix, iy, zs] = this.stamps(x0, y0, x1, y1, z0, z1)
    let best = -Infinity, any = false
    for (let s = 0; s < zs.length; s++) {
      const z = zs[s]!
      if (!(z < 0)) continue
      any = true
      const ci = ix[s]!, cj = iy[s]!
      for (let k = 0; k < dy.length; k++) {
        const yy = cj + dy[k]!, xx = ci + dx[k]!
        const v = yy >= 0 && yy < this.ny && xx >= 0 && xx < this.nx ? this.top[yy * this.nx + xx]! : -1e9
        const d = v - (z + off[k]!)
        if (d > best) best = d
      }
    }
    return any ? best : 0
  }

  /** How far a straight plunge to z goes into wood (the plunge check's measure). */
  plunge(x: number, y: number, z: number, tool: Tool): number {
    const [dy, dx] = this.profile(tool).inner
    const ci = rint(x / this.res), cj = rint(y / this.res)
    let best = -Infinity
    for (let k = 0; k < dy.length; k++) {
      const yy = cj + dy[k]!, xx = ci + dx[k]!
      const v = yy >= 0 && yy < this.ny && xx >= 0 && xx < this.nx ? this.top[yy * this.nx + xx]! : -1e9
      if (v > best) best = v
    }
    return best - z
  }

  cut(x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, tool: Tool) {
    const { full, inner } = this.profile(tool)
    const [ix, iy, zs] = this.stamps(x0, y0, x1, y1, z0, z1)
    const { nx, ny, top } = this
    for (let s = 0; s < zs.length; s++) {
      const z = zs[s]!
      if (!(z < 0)) continue
      const ci = ix[s]!, cj = iy[s]!
      // like the simulation: a stamp only cuts when the bit's inner part meets wood
      let meets = -Infinity, anyOk = false
      for (let k = 0; k < inner[0].length; k++) {
        const yy = cj + inner[0][k]!, xx = ci + inner[1][k]!
        if (yy < 0 || yy >= ny || xx < 0 || xx >= nx) continue
        anyOk = true
        const d = top[yy * nx + xx]! - (z + inner[2][k]!)
        if (d > meets) meets = d
      }
      if (!anyOk || meets <= 0) continue
      for (let k = 0; k < full[0].length; k++) {
        const yy = cj + full[0][k]!, xx = ci + full[1][k]!
        if (yy < 0 || yy >= ny || xx < 0 || xx >= nx) continue
        const idx = yy * nx + xx
        const surf = Math.fround(z + full[2][k]!)
        if (surf < top[idx]!) top[idx] = surf
      }
    }
  }
}

/** Deepest z in [lo, hi] (lo deeper) for which ok(z) holds, assuming deeper only gets harder. hi if none. */
function deepest(ok: (z: number) => boolean, lo: number, hi: number, iters = 14): number {
  if (ok(lo)) return lo
  if (!ok(hi)) return hi
  for (let i = 0; i < iters; i++) { const mid = (lo + hi) / 2; if (ok(mid)) hi = mid; else lo = mid }
  return hi
}

const q = (v: number) => pyRound(v, 3) // the G-code's precision: plan with exactly what will be sent

/** Clear `mask` in back-and-forth rows, then sweep up anything a row missed along its own grid row. Returns plunges. */
function levelPass(prog: Prog, stock: Stock, mask: Uint8Array, z0: number, res: number, stepover: number, fs: FeedsSpeeds, tool: Tool, lim: number, rowOffset = 0): number {
  const { nx, ny } = stock
  let plunges = 0
  const z = q(z0)
  const run = (xa0: number, xb0: number, y0: number) => {
    const xa = q(xa0), xb = q(xb0), y = q(y0)
    if (stock.removal(xa, y, xb, y, z, z, tool) <= 0.02) return
    let sx = xa, ex = xb
    const flatOk = (zz: number) => tool.kind === 'ball' || Math.abs(ex - sx) < 1e-9 || stock.removal(sx, y, ex, y, zz, zz, tool) <= lim
    const down = prog.z < 0 && Math.hypot(sx - prog.x, y - prog.y) <= 2.5 * stepover &&
      stock.removal(prog.x, prog.y, sx, y, prog.z, prog.z, tool) <= lim && flatOk(prog.z)
    let d: number
    if (down && prog.z >= z - 1e-9) {
      d = prog.z
      const x0 = prog.x, yy0 = prog.y
      prog.line(sx, y, d, fs.feed)
      stock.cut(x0, yy0, sx, y, d, d, tool)
    } else {
      if (prog.z < LIFT - 1e-9) prog.rapid(null, null, LIFT)
      prog.rapid(sx, y, null)
      d = q(deepest(zz => stock.plunge(sx, y, zz, tool) <= lim && stock.removal(sx, y, sx, y, zz, zz, tool) <= lim && flatOk(zz), z, 0) + 0.0005)
      prog.line(sx, y, d, fs.plunge)
      stock.cut(sx, y, sx, y, d, d, tool)
      plunges++
    }
    if (Math.abs(ex - sx) < 1e-9) {
      for (let guard = 0; d > z + 1e-9 && guard < 80; guard++) {
        const nd = q(deepest(zz => stock.plunge(sx, y, zz, tool) <= lim, z, d) + 0.0005)
        if (nd >= d - 1e-6) break
        prog.line(sx, y, nd, fs.plunge)
        stock.cut(sx, y, sx, y, nd, nd, tool)
        d = nd
      }
      return
    }
    if (tool.kind === 'ball') {
      for (let guard = 0; d > z + 1e-9 && guard < 60; guard++) {
        const dd = d, s0 = sx, e0 = ex
        const nd = q(deepest(zz => stock.removal(s0, y, e0, y, dd, zz, tool) <= lim, z, d) + 0.0005)
        prog.line(ex, y, nd, fs.feed)
        stock.cut(sx, y, ex, y, d, nd, tool)
        ;[sx, ex, d] = [ex, sx, nd]
      }
      prog.line(ex, y, z, fs.feed)
      stock.cut(sx, y, ex, y, z, z, tool)
      return
    }
    prog.line(ex, y, d, fs.feed)
    stock.cut(sx, y, ex, y, d, d, tool)
    ;[sx, ex] = [ex, sx]
    for (let guard = 0; d > z + 1e-9 && guard < 60; guard++) {
      const s0 = sx, e0 = ex
      const nd = q(deepest(zz => stock.plunge(s0, y, zz, tool) <= lim && stock.removal(s0, y, e0, y, zz, zz, tool) <= lim, z, d) + 0.0005)
      if (nd >= d - 1e-6) break
      prog.line(sx, y, nd, fs.plunge)
      stock.cut(sx, y, sx, y, nd, nd, tool)
      prog.line(ex, y, nd, fs.feed)
      stock.cut(sx, y, ex, y, nd, nd, tool)
      ;[sx, ex, d] = [ex, sx, nd]
    }
  }
  let flip = false
  for (let y = rowOffset; y <= (ny - 1) * res + 1e-9; y += stepover) {
    const j = rint(y / res)
    let runs = runsOf(i => mask[j * nx + i] === 1, nx).filter(([a, b]) => b - a >= 1)
    if (flip) runs = runs.reverse().map(([a, b]) => [b, a])
    for (const [a, b] of runs) run(a * res, b * res, j * res)
    if (runs.length) flip = !flip
  }
  // clean-up: wherever wood above this level is still within reach of the bit's edge from an allowed position
  // (the rows don't land exactly on the boundary, so a strip can be left along walls)
  const rr = tool.diameter / 2 - res * 0.5, nb = Math.max(0, Math.floor(rr / res))
  const disk: [number, number][] = []
  for (let dy = -nb; dy <= nb; dy++) for (let dx = -nb; dx <= nb; dx++) if (Math.hypot(dx, dy) * res <= rr) disk.push([dx, dy])
  let reach: Uint8Array | null = null
  for (let pass = 0; pass < 4; pass++) {
    // reach = allowed positions whose bit covers some leftover wood (wood above this level that the bit is allowed to remove)
    const want = new Uint8Array(nx * ny)
    if (!reach) {
      reach = new Uint8Array(nx * ny)
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (mask[j * nx + i]) for (const [dx, dy] of disk) {
        const x = i + dx, y = j + dy
        if (x >= 0 && y >= 0 && x < nx && y < ny) reach[y * nx + x] = 1
      }
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      if (!reach[k] || !(stock.top[k]! > z + 0.05)) continue
      for (const [dx, dy] of disk) { const x = i + dx, y = j + dy; if (x >= 0 && y >= 0 && x < nx && y < ny && mask[y * nx + x]) want[y * nx + x] = 1 }
    }
    let any = false
    for (let j = 0; j < ny; j++) {
      const rs = runsOf(i => want[j * nx + i] === 1, nx)
      if (rs.length) any = true
      for (const [a, b] of rs) run(a * res, b * res, j * res)
    }
    if (!any) break
  }
  return plunges
}

/** Ramer–Douglas–Peucker on one row (X along the row, Z height). */
/** At steep steps (a wall), stay at the higher height until the bit is over the lower spot, so the straight move
 *  between two samples never cuts diagonally through the corner of the wall: rise straight up, or go across and then down. */
function stairs(pts: P3[]): P3[] {
  const out: P3[] = []
  for (let k = 0; k < pts.length; k++) {
    const b = pts[k]!
    if (k) {
      const a = pts[k - 1]!, d = Math.hypot(b[0] - a[0], b[1] - a[1]), dz = b[2] - a[2]
      if (Math.abs(dz) > Math.max(0.05, 2 * d)) out.push(dz > 0 ? [a[0], a[1], b[2]] : [b[0], b[1], a[2]])
    }
    out.push(b)
  }
  return out
}
function simplifyRow(pts: P3[], tol = 0.01): P3[] {
  const n = pts.length
  if (n <= 2) return pts
  const keep = new Uint8Array(n)
  keep[0] = 1; keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    if (b - a < 2) continue
    const pa = pts[a]!, pb = pts[b]!
    let best = -1, bd = -1
    for (let i = a + 1; i < b; i++) {
      const t = Math.abs(pb[0] - pa[0]) > 1e-12 ? (pts[i]![0] - pa[0]) / (pb[0] - pa[0]) : 0
      const dev = Math.abs(pts[i]![2] - (pa[2] + t * (pb[2] - pa[2])))
      if (dev > bd) { bd = dev; best = i }
    }
    if (bd > tol) { keep[best] = 1; stack.push([a, best], [best, b]) }
  }
  return pts.filter((_, i) => keep[i])
}

export interface ReliefPlanOptions extends CamOptions { detail?: 'fine' | 'normal' | 'fast' }

export function planRelief(r: Relief, lib: Library, opts: CamOptions, detail = 'normal', onProgress?: (frac: number, what: string) => void): CamPlan {
  const m = lib.machine
  let material
  try { material = lib.resolveMaterial(opts.material) } catch (e) {
    if (e instanceof ForbiddenMaterial || e instanceof UnknownMaterial) throw new CamError(e.message)
    throw e
  }
  const W = r.width, L = r.length, T = r.thickness
  if (W > m.travel_mm[0] || L > m.travel_mm[1]) throw new CamError(`The board (${fx(W, 0)} x ${fx(L, 0)} mm) is bigger than the ${fx(m.travel_mm[0], 0)} x ${fx(m.travel_mm[1], 0)} mm work area.`)
  const res = chooseRes([W, L, T])
  const ny = Math.ceil(L / res) + 1, nx = Math.ceil(W / res) + 1
  // bilinear resample of the design onto the simulation's grid (map_coordinates order=1, mode nearest)
  const depth = new Float64Array(nx * ny)
  let deepestD = 0
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const fy = Math.min(Math.max((j * res) / r.res, 0), r.ny - 1), fxx = Math.min(Math.max((i * res) / r.res, 0), r.nx - 1)
    const y0 = Math.floor(fy), x0 = Math.floor(fxx), y1 = Math.min(r.ny - 1, y0 + 1), x1 = Math.min(r.nx - 1, x0 + 1)
    const ty = fy - y0, tx = fxx - x0
    const v = (r.depth[y0 * r.nx + x0]! * (1 - tx) + r.depth[y0 * r.nx + x1]! * tx) * (1 - ty) + (r.depth[y1 * r.nx + x0]! * (1 - tx) + r.depth[y1 * r.nx + x1]! * tx) * ty
    depth[j * nx + i] = v
    if (v > deepestD) deepestD = v
  }
  const surf: Grid = { nx, ny, data: depth.map(v => -v) }
  const usable = [...lib.planningTools().values()]
  const flats = usable.filter(t => t.kind === 'flat' && t.flute_length >= deepestD + 1).sort((a, b) => a.diameter - b.diameter)
  const balls = usable.filter(t => t.kind === 'ball' && t.flute_length >= deepestD + 0.5).sort((a, b) => a.diameter - b.diameter)
  if (!flats.length) throw new CamError(`No flat end mill in the rack reaches ${fx(deepestD, 1)} mm deep. Turn one on under Tools, or carve shallower.`)
  const pick = (key: string | null, pool: Tool[]) => (key ? pool.find(t => t.key === key) ?? null : null)
  const rough = pick(opts.pocket_tool, flats) ?? flats[flats.length - 1]!
  const finish = pick(opts.engrave_tool, [...balls, ...flats]) ?? (balls[0] ?? flats[0]!)
  const plan: CamPlan = { programs: [], stock: [W, L, T], origin_offset: [0, 0], material, warnings: [], unreachable: {}, target_regions: [],
    outline: Region.rect(0, 0, W, L), tab_zones: [], holes: [], exclude_regions: [], profile_radius: 0, hole_radius: 0, operations: [] }
  if (material.advanced) plan.warnings.push(`${material.name}: advanced material. Clamp rigidly, use lubricant or an air blast, and stay with the machine.`)
  if (finish.kind !== 'ball') plan.warnings.push('No ball-nose bit in the rack: the carving is finished with a flat bit and will show fine steps. Add a ball nose under Tools for a smooth finish.')
  const inner = r.border > 0 ? Region.rect(r.border, r.border, W - r.border, L - r.border) : Region.rect(0, 0, W, L)
  plan.exclude_regions = [inner.buffer(1.0)]

  const [fsR, n1] = applyOverride(computeFeeds(material, rough, m), opts.feed_overrides?.[rough.key], rough, m)
  const [fsF, n2] = applyOverride(computeFeeds(material, finish, m), opts.feed_overrides?.[finish.key], finish, m)
  plan.warnings.push(...n1, ...n2)
  const stepZ = Math.max(0.25, Math.min(fsR.doc, 0.8 * fsF.doc - ROUGH_LEAVE - 0.05))
  const detailK = ({ fine: 0.07, normal: 0.12, fast: 0.2 } as Record<string, number>)[detail] ?? 0.12
  const finishStep = !(opts.feed_overrides?.[finish.key] && 'stepover' in opts.feed_overrides[finish.key]!) ? Math.max(res, detailK * finish.diameter) : fsF.stepover
  const opsSeq: [Tool, FeedsSpeeds, OpReport[], Prog][] = []

  // ---- 1. roughing
  onProgress?.(0.02, 'Planning the roughing passes')
  const hRough = tipMap(surf, res, rough).map(v => v + ROUGH_LEAVE)
  const pr = new Prog(m.clearance_z, m.safe_z, opts.arc_tol)
  const levels: number[] = []
  let lowest = Infinity
  for (const v of hRough) if (v < lowest) lowest = v
  for (let z = -stepZ; z > lowest - 1e-6; z -= stepZ) levels.push(z)
  if (levels.length && levels[levels.length - 1]! > lowest + 1e-6 && lowest < 0) levels.push(lowest)
  let plunges = 0
  const stock = new Stock(nx, ny, res)
  levels.forEach((z, k) => {
    onProgress?.(0.05 + 0.45 * (k / Math.max(1, levels.length)), `Roughing level ${k + 1} of ${levels.length}`)
    const mask = new Uint8Array(nx * ny)
    let any = false
    for (let i = 0; i < mask.length; i++) if (hRough[i]! <= z + 1e-9) { mask[i] = 1; any = true }
    if (any) plunges += levelPass(pr, stock, mask, z, res, fsR.stepover, fsR, rough, Math.min(fsR.doc, 3 * stepZ), (k % 2) * fsR.stepover / 2)
  })
  pr.retract()
  if (levels.length) opsSeq.push([rough, fsR, [{ op: `rough the carving in ${levels.length} levels, ${ROUGH_LEAVE} mm left for finishing`, kind: 'rough3d', id: 'rough3d1',
    passes: levels.length, depth: pyRound(-levels[levels.length - 1]!, 3), plunges }], pr])

  // ---- 2. rest clean-up with the finishing bit
  onProgress?.(0.55, 'Planning the detail clean-up')
  const hFin = tipMap(surf, res, finish)
  let restLevels = 0
  const pf = new Prog(m.clearance_z, m.safe_z, opts.arc_tol)
  const restLim = 0.8 * fsF.doc
  const rowSet = new Set<number>()
  for (let y = 0; y <= (ny - 1) * res + 1e-9; y += finishStep) rowSet.add(rint(y / res))
  rowSet.add(ny - 1)
  const rowJs = [...rowSet].sort((a, b) => a - b)
  const rowsPts: P3[][] = rowJs.map((j, k) => {
    const pts: P3[] = []
    for (let i = 0; i < nx; i++) pts.push([i * res, j * res, Math.min(hFin[j * nx + i]!, 0)])
    return simplifyRow(stairs(k % 2 === 0 ? pts : pts.reverse()))
  })
  // the surface the finishing pass will leave, from the actual moves (sampled every half cell along each row)
  const rb = finish.diameter / 2
  const nb = Math.max(1, Math.ceil(rb / res))
  const finished = new Float64Array(nx * ny).fill(1e3)
  const n2x = 2 * nx - 1
  const zt = new Float64Array(n2x)
  rowsPts.forEach((pts, k) => {
    const j = rowJs[k]!
    const sorted = pts.slice().sort((a, b) => a[0] - b[0])
    let p = 0
    for (let s = 0; s < n2x; s++) {
      const x = (s * res) / 2
      while (p < sorted.length - 2 && sorted[p + 1]![0] < x) p++
      const a = sorted[p]!, b = sorted[Math.min(p + 1, sorted.length - 1)]!
      zt[s] = x <= a[0] ? a[2] : x >= b[0] ? b[2] : a[2] + ((b[2] - a[2]) * (x - a[0])) / (b[0] - a[0])
    }
    for (let dj = -nb; dj <= nb; dj++) {
      const jj = j + dj
      if (jj < 0 || jj >= ny) continue
      const dy = dj * res
      if (Math.abs(dy) > rb) continue
      const offs: [number, number][] = []
      for (let h = -2 * nb; h <= 2 * nb; h++) {
        const dx = (h * res) / 2
        if (dx * dx + dy * dy > rb * rb) continue
        offs.push([h, finish.kind === 'ball' ? rb - Math.sqrt(Math.max(rb * rb - dx * dx - dy * dy, 0)) : 0])
      }
      for (let i = 0; i < nx; i++) {
        const s = 2 * i
        let best = Infinity
        for (const [h, prof] of offs) { const v = zt[Math.min(n2x - 1, Math.max(0, s + h))]! + prof; if (v < best) best = v }
        const idx = jj * nx + i
        if (best < finished[idx]!) finished[idx] = best
      }
    }
  })
  for (let i = 0; i < finished.length; i++) if (finished[i]! > 0) finished[i] = 0
  let zmin = Infinity
  for (const v of hFin) if (v < zmin) zmin = v
  const disk: [number, number][] = []
  for (let dy = -nb; dy <= nb; dy++) for (let dx = -nb; dx <= nb; dx++) if (Math.hypot(dx * res, dy * res) <= rb + 1e-9) disk.push([dx, dy])
  let z = 0
  while (z > zmin + 1e-9) {
    const excess = new Uint8Array(nx * ny)
    let anyEx = false
    for (let i = 0; i < excess.length; i++) if (stock.top[i]! - finished[i]! > restLim) { excess[i] = 1; anyEx = true }
    if (!anyEx) break
    z = Math.max(zmin, z - restLim / 2)
    onProgress?.(0.55 + 0.3 * Math.min(1, z / Math.min(-1e-6, zmin)), 'Cleaning up fine detail')
    const mask = new Uint8Array(nx * ny)
    let any = false
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      if (!(hFin[j * nx + i]! <= z + 1e-9)) continue
      let near = false
      for (const [dx, dy] of disk) { const x = i + dx, y = j + dy; if (x >= 0 && y >= 0 && x < nx && y < ny && excess[y * nx + x]) { near = true; break } }
      if (near) { mask[j * nx + i] = 1; any = true }
    }
    if (any) { levelPass(pf, stock, mask, z, res, Math.max(res, 0.4 * finish.diameter), fsF, finish, restLim); restLevels++ }
  }
  if (restLevels) pf.retract()
  plan.debug = { stock: stock.top.slice(), nx, ny, res }

  // ---- 3. finishing raster
  onProgress?.(0.9, 'Planning the finishing rows')
  rowsPts.forEach((pts, k) => {
    const y = rowJs[k]! * res
    if (k === 0) {
      if (pf.z < LIFT - 1e-9) pf.rapid(null, null, LIFT)
      pf.rapid(pts[0]![0], y, null)
      pf.line(pts[0]![0], y, pts[0]![2], fsF.plunge)
    } else {
      const col = rint(pts[0]![0] / res)
      const j0 = rint(pf.y / res)
      const seg: P3[] = []
      for (let jj = j0; jj <= rowJs[k]!; jj++) seg.push([pts[0]![0], jj * res, Math.min(hFin[jj * nx + col]!, 0)])
      pf.emitPath3d(stairs(seg), fsF.feed, fsF.feed, false)
    }
    pf.emitPath3d(pts, fsF.feed, fsF.feed, false)
  })
  pf.retract()
  const finOps: OpReport[] = []
  if (restLevels) finOps.push({ op: `clean up fine detail in ${restLevels} levels`, kind: 'rest3d', id: 'rest3d1', passes: restLevels })
  finOps.push({ op: `finish the surface, rows ${fx(finishStep, 2)} mm apart`, kind: 'finish3d', id: 'finish3d1', passes: rowJs.length, depth: pyRound(deepestD, 3) })
  opsSeq.push([finish, fsF, finOps, pf])

  const skip = new Set(opts.skip_ops ?? [])
  const labels: Record<string, string> = { rough3d: 'Rough the carving', rest3d: 'Clean up fine detail', finish3d: 'Finish the surface' }
  for (const [tool, , ops] of opsSeq) for (const o of ops) plan.operations.push({ id: o.id, kind: o.kind, label: labels[o.kind]!, tool_key: tool.key, tool: tool.name, skipped: skip.has(o.id) })
  if (skip.has('rough3d1') && !skip.has('finish3d1')) throw new CamError("Roughing can't be turned off on its own: the finishing bit would have to take the whole depth in one pass.")
  const run = opsSeq.map(([t, f, ops, p]) => [t, f, ops.filter(o => !skip.has(o.id)), p] as [Tool, FeedsSpeeds, OpReport[], Prog]).filter(x => x[2].length)
  if (!run.length) throw new CamError('Every operation is turned off, so there is nothing to cut.')
  const n = run.length
  run.forEach(([tool, fs, ops, prog], i) => {
    const idx = i + 1
    let [est, cutLen] = moveTimeS(prog.moves, m, [0, 0, m.clearance_z])
    est += m.spindle_wait_s
    const nxt = idx < n ? run[idx]![0].name : null
    const gcode = postGrbl(prog.moves, { title: `${opts.project_name} - ${material.name}`, tool, fs, material, machine: m, stock: plan.stock, index: idx, count: n,
      ops: ops.map(o => o.op), estS: est, nextTool: nxt })
    plan.programs.push({ index: idx, filename: `${String(idx).padStart(2, '0')}_${tool.key}_${fx(tool.diameter, 2)}mm.nc`, tool, fs, moves: prog.moves, ops, est_time_s: est,
      gcode, cut_len_mm: cutLen, has_outline_cut: false })
  })
  onProgress?.(1, 'Done')
  return plan
}
