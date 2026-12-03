// Toolpath primitives: moves, a program builder, arc fitting, closed/open path walking, ramps and tabs.
import { pyRound } from '../util'

export type P3 = [number, number, number]
export type P2 = [number, number]

export interface Move {
  kind: 'rapid' | 'line' | 'arc' | 'comment' | 'dwell'
  x: number; y: number; z: number
  i: number; j: number // arc centre offset from the start point
  cw: boolean
  feed: number | null
  text: string
}
const mv = (kind: Move['kind'], x = 0, y = 0, z = 0, extra: Partial<Move> = {}): Move =>
  ({ kind, x, y, z, i: 0, j: 0, cw: false, feed: null, text: '', ...extra })

export const pmod = (a: number, b: number) => ((a % b) + b) % b

// ----------------------------------------------------------------------------- arc fitting
function circle3pt(a: P2, b: P2, c: P2): [number, number, number] | null {
  const [ax, ay] = a, [bx, by] = b, [cx, cy] = c
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(d) < 1e-12) return null
  const ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
  const uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
  return [ux, uy, Math.hypot(ax - ux, ay - uy)]
}

function tryArc(P: P3[], i: number, m: number, tol: number, tolZ: number, maxSweep: number, rmax: number): [number, number, boolean] | null {
  const mid = Math.floor((i + m) / 2)
  const c3 = circle3pt([P[i]![0], P[i]![1]], [P[mid]![0], P[mid]![1]], [P[m]![0], P[m]![1]])
  if (!c3) return null
  const [cx, cy, R] = c3
  if (R > rmax || R < 0.15) return null
  for (let k = i; k <= m; k++) if (Math.abs(Math.hypot(P[k]![0] - cx, P[k]![1] - cy) - R) > tol) return null
  for (let k = i; k < m; k++) {
    const ch = Math.hypot(P[k + 1]![0] - P[k]![0], P[k + 1]![1] - P[k]![1])
    const sag = R - Math.sqrt(Math.max(R * R - (ch / 2) ** 2, 0))
    if (sag > tol * 1.25) return null
  }
  // unwrapped angles
  const ang: number[] = []
  let prev = 0
  for (let k = i; k <= m; k++) {
    let a = Math.atan2(P[k]![1] - cy, P[k]![0] - cx)
    if (k > i) { while (a - prev > Math.PI) a -= 2 * Math.PI; while (a - prev < -Math.PI) a += 2 * Math.PI }
    ang.push(a); prev = a
  }
  let pos = true, neg = true
  for (let k = 1; k < ang.length; k++) { const d = ang[k]! - ang[k - 1]!; if (!(d > 1e-9)) pos = false; if (!(d < -1e-9)) neg = false }
  if (!pos && !neg) return null
  const total = ang[ang.length - 1]! - ang[0]!
  if (Math.abs(total) > maxSweep || Math.abs(total) < (1 * Math.PI) / 180) return null
  const z0 = P[i]![2], z1 = P[m]![2]
  for (let k = i; k <= m; k++) {
    const zexp = z0 + (z1 - z0) * (ang[k - i]! - ang[0]!) / total
    if (Math.abs(P[k]![2] - zexp) > tolZ) return null
  }
  return [cx, cy, total < 0]
}

export type Segment = ['line', number] | ['arc', number, number, number, boolean]

/** Greedy arc/line segmentation of a 3D polyline. j is the end index of each segment (segments chain from 0). */
export function fitArcs(P: P3[], tol = 0.008, tolZ = 0.004, maxSweepDeg = 170, rmax = 3000, minPts = 5): Segment[] {
  const n = P.length
  const out: Segment[] = []
  let i = 0
  const ms = (maxSweepDeg * Math.PI) / 180
  while (i < n - 1) {
    let best: [number, number, number, boolean] | null = null
    let m = i + minPts - 1
    while (m < n) {
      const r = tryArc(P, i, m, tol, tolZ, ms, rmax)
      if (r === null) {
        if (best !== null || m > i + minPts + 2) break
      } else best = [m, ...r]
      m++
    }
    if (best) { out.push(['arc', best[0], best[1], best[2], best[3]]); i = best[0] }
    else { out.push(['line', i + 1]); i += 1 }
  }
  return out
}

// ----------------------------------------------------------------------------- program builder
export class Prog {
  moves: Move[] = []
  x = 0; y = 0; z: number
  constructor(readonly clearZ: number, readonly safeZ: number, readonly arcTol = 0.008) { this.z = clearZ }

  comment(text: string) { this.moves.push(mv('comment', 0, 0, 0, { text })) }
  rapid(x?: number | null, y?: number | null, z?: number | null) {
    if (x != null) this.x = x
    if (y != null) this.y = y
    if (z != null) this.z = z
    this.moves.push(mv('rapid', this.x, this.y, this.z))
  }
  line(x: number, y: number, z: number, feed: number) {
    this.x = x; this.y = y; this.z = z
    this.moves.push(mv('line', x, y, z, { feed }))
  }
  arc(x: number, y: number, z: number, cx: number, cy: number, cw: boolean, feed: number) {
    this.moves.push(mv('arc', x, y, z, { i: cx - this.x, j: cy - this.y, cw, feed }))
    this.x = x; this.y = y; this.z = z
  }
  retract(to?: number) { this.rapid(null, null, to ?? this.clearZ) }
  /** Retract to clearance, rapid over, then rapid down to just above the stock. */
  gotoXYRapid(x: number, y: number) {
    if (this.z < this.clearZ - 1e-9) this.rapid(null, null, this.clearZ)
    this.rapid(x, y, null)
    this.rapid(null, null, this.safeZ)
  }
  /** Feed along a 3D polyline starting at (or very near) the current position; arcs are fitted. */
  emitPath3d(pts0: P3[], feed: number, rampFeed: number, fit = true) {
    if (pts0.length < 2) return
    const keep = [0]
    for (let k = 1; k < pts0.length; k++) {
      const last = pts0[keep[keep.length - 1]!]!, p = pts0[k]!
      if (k === pts0.length - 1 || Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.02 || Math.abs(p[2] - last[2]) >= 0.005) keep.push(k)
    }
    if (keep[keep.length - 1] !== pts0.length - 1) keep.push(pts0.length - 1)
    const pts = keep.map(k => pts0[k]!)
    if (pts.length < 2) return
    const segs: Segment[] = fit ? fitArcs(pts, this.arcTol) : pts.slice(1).map((_, k) => ['line', k + 1] as Segment)
    for (const sg of segs) {
      const j = sg[1]
      const [x, y, z] = pts[j]!
      const descendingXY = z < this.z - 1e-6 && Math.hypot(x - this.x, y - this.y) > 1e-6
      const f = descendingXY ? rampFeed : feed
      if (sg[0] === 'line') {
        if (Math.hypot(x - this.x, y - this.y) < 1e-6 && Math.abs(z - this.z) < 1e-6) continue
        this.line(pyRound(x, 4), pyRound(y, 4), pyRound(z, 4), z >= this.z - 1e-6 || Math.hypot(x - this.x, y - this.y) > 1e-6 ? f : feed)
      } else {
        const [, , cx, cy, cw] = sg
        this.arc(pyRound(x, 4), pyRound(y, 4), pyRound(z, 4), cx, cy, cw, z < this.z - 1e-6 ? rampFeed : feed)
      }
    }
  }
}

// ----------------------------------------------------------------------------- path walking
function interp(x: number, xs: number[], ys: number[]): number {
  const n = xs.length
  if (x <= xs[0]!) return ys[0]!
  if (x >= xs[n - 1]!) return ys[n - 1]!
  let lo = 0, hi = n - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid]! <= x) lo = mid; else hi = mid }
  const x0 = xs[lo]!, x1 = xs[hi]!
  return x1 === x0 ? ys[hi]! : ys[lo]! + ((ys[hi]! - ys[lo]!) * (x - x0)) / (x1 - x0)
}

/** A closed polyline parametrised by arc length s (wraps). */
export class ClosedPath {
  pts: P2[]
  cum: number[]
  private ex: number[]
  private ey: number[]
  P: number
  constructor(points: P2[]) {
    let p = points.map(q => [q[0], q[1]] as P2)
    const a = p[0]!, b = p[p.length - 1]!
    if (p.length > 1 && Math.abs(a[0] - b[0]) <= 1e-8 + 1e-5 * Math.abs(b[0]) && Math.abs(a[1] - b[1]) <= 1e-8 + 1e-5 * Math.abs(b[1])) p = p.slice(0, -1)
    this.pts = p
    const ext = [...p, p[0]!]
    this.ex = ext.map(q => q[0]); this.ey = ext.map(q => q[1])
    this.cum = [0]
    for (let k = 1; k < ext.length; k++) this.cum.push(this.cum[k - 1]! + Math.hypot(ext[k]![0] - ext[k - 1]![0], ext[k]![1] - ext[k - 1]![1]))
    this.P = this.cum[this.cum.length - 1]!
  }
  xy(s: number): P2 {
    const sm = pmod(s, this.P)
    return [interp(sm, this.cum, this.ex), interp(sm, this.cum, this.ey)]
  }
  breaks(a: number, b: number, extra: number[] = []): number[] {
    const vals = [a, b]
    const k0 = Math.floor(a / this.P) - 1, k1 = Math.ceil(b / this.P) + 1
    for (let k = k0; k <= k1; k++) {
      for (let q = 0; q < this.cum.length - 1; q++) {
        const v = this.cum[q]! + k * this.P
        if (v > a && v < b) vals.push(v)
      }
    }
    for (const e of extra) if (a < e && e < b) vals.push(e)
    return uniqSorted(vals.map(v => pyRound(v, 9)))
  }
}

function uniqSorted(v: number[]): number[] {
  v.sort((x, y) => x - y)
  const out: number[] = []
  for (const x of v) if (!out.length || x !== out[out.length - 1]) out.push(x)
  return out
}

/** Holding tabs along a closed loop: rise at 45° into each tab and descend out of it on a gentle slope. */
export class TabProfile {
  constructor(readonly P: number, readonly centres: number[], readonly halfWidth: number, readonly topZ: number,
    readonly floorZ: number, readonly downDeg = 8) {}
  private get down() { return Math.tan((this.downDeg * Math.PI) / 180) }
  z(s: number): number {
    if (!this.centres.length) return -1e9
    const sm = pmod(s, this.P)
    let best = -1e9
    for (const c of this.centres) {
      const u = pmod(sm - c + this.P / 2, this.P) - this.P / 2
      const z = u < -this.halfWidth ? this.topZ - (-u - this.halfWidth) * 1.0
        : u > this.halfWidth ? this.topZ - (u - this.halfWidth) * this.down : this.topZ
      best = Math.max(best, z)
    }
    return best < this.floorZ - 1e-6 ? -1e9 : best
  }
  breakPoints(a: number, b: number): number[] {
    const out: number[] = []
    const h = this.topZ - this.floorZ
    const up = h / 1.0, dn = h / this.down
    const k0 = Math.floor(a / this.P) - 1, k1 = Math.ceil(b / this.P) + 1
    for (let k = k0; k <= k1; k++)
      for (const c of this.centres)
        for (const off of [-this.halfWidth - up, -this.halfWidth, this.halfWidth, this.halfWidth + dn]) {
          const v = c + off + k * this.P
          if (a < v && v < b) out.push(v)
        }
    return out
  }
}

export function makeTabs(P: number, n: number, width: number, topZ: number, floorZ: number, offset: number, downDeg = 8): TabProfile {
  return new TabProfile(P, Array.from({ length: n }, (_, k) => offset + ((k + 0.5) * P) / n), width / 2, topZ, floorZ, downDeg)
}

/** Ramp from zFrom to zTo along the loop (at <= rampDeg), then one full lap at zTo. Returns points and where the lap ends. */
export function closedLevel(cp: ClosedPath, startS: number, zFrom: number, zTo: number, rampDeg: number,
  tabs: TabProfile | null = null, fullLap = true): [P3[], number] {
  const dz = zFrom - zTo
  const rampLen = dz > 1e-9 ? dz / Math.tan((rampDeg * Math.PI) / 180) : 0
  const sRampEnd = startS + rampLen
  const sEnd = sRampEnd + (fullLap ? cp.P : 0)
  let extra = [sRampEnd]
  if (tabs) extra = extra.concat(tabs.breakPoints(startS, sEnd))
  const ss = cp.breaks(startS, sEnd, extra)
  const out: P3[] = ss.map(s => {
    let z = rampLen > 0 ? (s < sRampEnd - 1e-9 ? zFrom - (dz * (s - startS)) / Math.max(rampLen, 1e-9) : zTo) : zTo
    if (tabs) z = Math.max(z, tabs.z(s))
    const [x, y] = cp.xy(s)
    return [x, y, z]
  })
  return [out, pmod(sEnd, cp.P)]
}

/** Engrave an open polyline: ping-pong ramps down to each DOC level, then a flat pass. */
export function openLevels(coords: P2[], zTop: number, zDepth: number, doc: number, rampDeg: number, zStart: number | null = null): P3[] {
  const p = coords
  const cum = [0]
  for (let k = 1; k < p.length; k++) cum.push(cum[k - 1]! + Math.hypot(p[k]![0] - p[k - 1]![0], p[k]![1] - p[k - 1]![1]))
  const L = cum[cum.length - 1]!
  const total = zTop - zDepth
  const nLv = Math.max(1, Math.ceil(total / doc - 1e-9))
  const levels = Array.from({ length: nLv }, (_, k) => zTop - (total * (k + 1)) / nLv)
  const out: P3[] = []
  let zCur = zStart ?? zTop
  let forward = true
  const tan = Math.tan((rampDeg * Math.PI) / 180)
  const rev = p.slice().reverse()
  const cumRev = cum.slice().reverse()
  let first = true
  const push = (pts: P3[]) => { for (let k = first ? 0 : 1; k < pts.length; k++) out.push(pts[k]!); first = false }
  for (const zl of levels) {
    const nTr = Math.max(1, Math.ceil((zCur - zl) / Math.max(L * tan, 1e-9) - 1e-9))
    for (let k = 0; k < nTr; k++) {
      const z0 = zCur - ((zCur - zl) * k) / nTr
      const z1 = zCur - ((zCur - zl) * (k + 1)) / nTr
      const src = forward ? p : rev
      const pts: P3[] = src.map((q, idx) => {
        const t = forward ? cum[idx]! / L : (L - cumRev[idx]!) / L
        return [q[0], q[1], z0 + (z1 - z0) * t]
      })
      push(pts)
      forward = !forward
    }
    const src = forward ? p : rev
    push(src.map(q => [q[0], q[1], zl] as P3))
    forward = !forward
    zCur = zl
  }
  return out
}
