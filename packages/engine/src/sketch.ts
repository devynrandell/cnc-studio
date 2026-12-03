// Freehand sketch cleanup: de-noise, smooth, simplify, spline-fit, close loops, snap to symmetry.
import { Region, simplifyLine } from './geom'

const biggest = (r: Region): Region => { const p = r.largest(); return p ? Region.fromPolygon(p.outer, p.holes) : Region.empty() }

export type Pt = [number, number]
export interface SketchPath { points: Pt[]; closed: boolean }
export interface CleanResult { paths: SketchPath[]; notes: string[]; bounds: [number, number, number, number] }

const hyp = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1])

function dedupe(pts: Pt[], minD = 0.15): Pt[] {
  const out = [pts[0]!]
  for (let i = 1; i < pts.length; i++) if (hyp(pts[i]!, out[out.length - 1]!) >= minD) out.push(pts[i]!)
  return out
}

function resample(pts: Pt[], step: number, closed: boolean): Pt[] {
  const p = closed ? [...pts, pts[0]!] : pts
  const s = [0]
  for (let i = 1; i < p.length; i++) s.push(s[i - 1]! + hyp(p[i - 1]!, p[i]!))
  const total = s[s.length - 1]!
  if (total < 1e-9) return pts
  const n = Math.max(Math.floor(total / step), 8)
  const out: Pt[] = []
  let k = 0
  for (let i = 0; i < n; i++) {
    const t = closed ? (total * i) / n : (total * i) / (n - 1)
    while (k < s.length - 2 && s[k + 1]! < t) k++
    const seg = s[k + 1]! - s[k]!
    const f = seg > 0 ? (t - s[k]!) / seg : 0
    out.push([p[k]![0] + (p[k + 1]![0] - p[k]![0]) * f, p[k]![1] + (p[k + 1]![1] - p[k]![1]) * f])
  }
  return out
}

function gauss1d(v: number[], sigma: number, wrap: boolean): number[] {
  const r = Math.floor(4 * sigma + 0.5)
  const w: number[] = []
  let sw = 0
  for (let i = -r; i <= r; i++) { const x = Math.exp(-(i * i) / (2 * sigma * sigma)); w.push(x); sw += x }
  const n = v.length
  return v.map((_, i) => {
    let acc = 0
    for (let j = -r; j <= r; j++) {
      let idx = i + j
      if (wrap) idx = ((idx % n) + n) % n
      else idx = Math.min(n - 1, Math.max(0, idx))
      acc += v[idx]! * w[j + r]!
    }
    return acc / sw
  })
}

function smooth(pts: Pt[], sigma: number, closed: boolean): Pt[] {
  const xs = gauss1d(pts.map(p => p[0]), sigma, closed), ys = gauss1d(pts.map(p => p[1]), sigma, closed)
  const out = xs.map((x, i) => [x, ys[i]!] as Pt)
  if (!closed) { out[0] = pts[0]!; out[out.length - 1] = pts[pts.length - 1]! }
  return out
}

function cornerIndices(pts: Pt[], closed: boolean, angleDeg: number): number[] {
  const n = pts.length, idx: number[] = []
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) continue
    const a = pts[(i - 1 + n) % n]!, b = pts[i]!, c = pts[(i + 1) % n]!
    const v1 = [b[0] - a[0], b[1] - a[1]], v2 = [c[0] - b[0], c[1] - b[1]]
    const n1 = Math.hypot(v1[0]!, v1[1]!), n2 = Math.hypot(v2[0]!, v2[1]!)
    if (n1 < 1e-9 || n2 < 1e-9) continue
    const cos = Math.min(1, Math.max(-1, (v1[0]! * v2[0]! + v1[1]! * v2[1]!) / (n1 * n2)))
    if ((Math.acos(cos) * 180) / Math.PI >= angleDeg) idx.push(i)
  }
  return idx
}

/** Interpolating curve through the points (centripetal Catmull-Rom), sampled about every `step` mm. */
function spline(pts: Pt[], closed: boolean, step: number): Pt[] {
  if (pts.length < 3) return pts
  const n = pts.length
  const get = (i: number): Pt => closed ? pts[((i % n) + n) % n]! : i < 0 ? [2 * pts[0]![0] - pts[1]![0], 2 * pts[0]![1] - pts[1]![1]] : i >= n ? [2 * pts[n - 1]![0] - pts[n - 2]![0], 2 * pts[n - 1]![1] - pts[n - 2]![1]] : pts[i]!
  const segs = closed ? n : n - 1
  const out: Pt[] = []
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2)
    const t0 = 0, t1 = t0 + Math.sqrt(Math.max(hyp(p0, p1), 1e-9)), t2 = t1 + Math.sqrt(Math.max(hyp(p1, p2), 1e-9)), t3 = t2 + Math.sqrt(Math.max(hyp(p2, p3), 1e-9))
    const m = Math.max(2, Math.ceil(hyp(p1, p2) / step))
    for (let k = 0; k < m; k++) {
      const t = t1 + ((t2 - t1) * k) / m
      const L = (a: Pt, b: Pt, ta: number, tb: number): Pt => [((tb - t) * a[0] + (t - ta) * b[0]) / (tb - ta), ((tb - t) * a[1] + (t - ta) * b[1]) / (tb - ta)]
      const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3)
      const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3)
      out.push(L(B1, B2, t1, t2))
    }
  }
  if (!closed) out.push(pts[n - 1]!)
  return out
}

function smoothCurve(raw: Pt[], closed: boolean, tol: number, cornerDeg: number, step: number): Pt[] {
  let pts = smooth(resample(raw, 1.0, closed), 2.0, closed)
  let simp = simplifyLine(closed ? [...pts, pts[0]!] : pts, tol)
  if (closed && simp.length > 1 && hyp(simp[0]!, simp[simp.length - 1]!) < 1e-9) simp = simp.slice(0, -1)
  if (simp.length < 3) return simp
  const corners = cornerIndices(simp, closed, cornerDeg)
  if (!corners.length) return spline(simp, closed, step)
  const n = simp.length, out: Pt[] = []
  if (closed) {
    const cs = new Set(corners), cuts: number[] = []
    for (let i = corners[0]!; i <= corners[0]! + n; i++) if (cs.has(i % n)) cuts.push(i)
    for (let c = 0; c < cuts.length - 1; c++) {
      const run: Pt[] = []
      for (let i = cuts[c]!; i <= cuts[c + 1]!; i++) run.push(simp[i % n]!)
      const seg = run.length > 2 ? spline(run, false, step) : run
      out.push(...seg.slice(0, -1))
    }
    return out
  }
  const cuts = [0, ...corners, n - 1]
  for (let c = 0; c < cuts.length - 1; c++) {
    const run = simp.slice(cuts[c]!, cuts[c + 1]! + 1)
    const seg = run.length > 2 ? spline(run, false, step) : run
    out.push(...(cuts[c + 1] !== n - 1 ? seg.slice(0, -1) : seg))
  }
  return out
}

function snapSymmetry(poly: Region, axis: 'vertical' | 'horizontal'): Region | null {
  const [minx, miny, maxx, maxy] = poly.bounds
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2
  const mir = (r: Region) => r.map(([x, y]) => axis === 'vertical' ? [2 * cx - x, y] : [x, 2 * cy - y])
  const m = mir(poly)
  const uni = poly.union(m).area
  if (uni <= 0 || poly.intersection(m).area / uni < 0.85) return null
  const half = axis === 'vertical' ? Region.rect(minx - 1, miny - 1, cx, maxy + 1) : Region.rect(minx - 1, miny - 1, maxx + 1, cy)
  const other = axis === 'vertical' ? Region.rect(cx, miny - 1, maxx + 1, maxy + 1) : Region.rect(minx - 1, cy, maxx + 1, maxy + 1)
  const a = poly.intersection(half), b = poly.intersection(other)
  const keep = a.area >= b.area ? a : b
  return biggest(keep.union(mir(keep)))
}

export interface CleanOptions { y_down?: boolean; simplify_tol?: number; close_tol?: number | null; symmetry?: null | 'auto' | 'vertical' | 'horizontal'; corner_deg?: number; step?: number; smooth?: boolean }

export function cleanupStrokes(strokes: number[][][], o: CleanOptions = {}): CleanResult {
  const tolS = o.simplify_tol ?? 0.8, cornerDeg = o.corner_deg ?? 40, step = o.step ?? 0.6, doSmooth = o.smooth ?? true
  const notes: string[] = [], paths: SketchPath[] = []
  let nClosed = 0, nSmoothed = 0, nStraight = 0
  for (const raw of strokes) {
    let pts: Pt[] = (raw ?? []).filter(p => p.length >= 2).map(p => [p[0]!, o.y_down ? -p[1]! : p[1]!])
    if (pts.length < 2) continue
    pts = dedupe(pts)
    if (pts.length < 2) continue
    let mnx = Infinity, mny = Infinity, mxx = -Infinity, mxy = -Infinity
    for (const [x, y] of pts) { mnx = Math.min(mnx, x); mny = Math.min(mny, y); mxx = Math.max(mxx, x); mxy = Math.max(mxy, y) }
    const diag = Math.hypot(mxx - mnx, mxy - mny)
    if (diag < 2) continue
    const tol = o.close_tol ?? Math.max(4, 0.08 * diag)
    const closed = pts.length >= 4 && hyp(pts[0]!, pts[pts.length - 1]!) <= tol
    if (closed) { nClosed++; if (hyp(pts[0]!, pts[pts.length - 1]!) < 1e-9) pts = pts.slice(0, -1) }
    if (!closed) {
      const a = pts[0]!, b = pts[pts.length - 1]!, L = hyp(a, b)
      const distTo = (p: Pt) => {
        if (L < 1e-12) return hyp(p, a)
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (L * L)))
        return Math.hypot(p[0] - (a[0] + t * (b[0] - a[0])), p[1] - (a[1] + t * (b[1] - a[1])))
      }
      if (pts.every(p => distTo(p) < Math.max(1, 0.03 * L))) {
        const A: Pt = [...a], B: Pt = [...b]
        const ang = ((((Math.atan2(B[1] - A[1], B[0] - A[0]) * 180) / Math.PI) % 180) + 180) % 180
        if (Math.min(ang, 180 - ang) < 4) A[1] = B[1] = (A[1] + B[1]) / 2
        else if (Math.abs(ang - 90) < 4) A[0] = B[0] = (A[0] + B[0]) / 2
        paths.push({ points: [A, B], closed: false }); nStraight++
        continue
      }
    }
    const out = doSmooth ? smoothCurve(pts, closed, tolS, cornerDeg, step) : resample(pts, 1, closed)
    nSmoothed++
    if (out.length < (closed ? 3 : 2)) continue
    paths.push({ points: out, closed })
  }
  if (o.symmetry) {
    const axes: ('vertical' | 'horizontal')[] = o.symmetry === 'auto' ? ['vertical', 'horizontal'] : [o.symmetry]
    const snapped: string[] = []
    paths.forEach((p, i) => {
      if (!p.closed) return
      let poly = biggest(Region.fromRingsNonZero([p.points]))
      if (poly.area <= 0) return
      for (const ax of axes) { const s = snapSymmetry(poly, ax); if (s) { poly = s; snapped.push(ax) } }
      if (snapped.length) {
        const ring = poly.simplify(0.02).rings()[0]
        if (ring) paths[i] = { points: ring.map(q => [q[0], q[1]] as Pt), closed: true }
      }
    })
    if (snapped.length) notes.push(new Set(snapped).size === 1 ? 'I made the two sides of your shape match.' : 'I made your shape symmetrical.')
  }
  if (nSmoothed) notes.unshift('I smoothed out the wobbles in your lines.')
  if (nClosed) notes.push(`I closed ${nClosed} shape${nClosed !== 1 ? 's' : ''} that almost met up.`)
  if (nStraight) notes.push(`I straightened ${nStraight} line${nStraight !== 1 ? 's' : ''}.`)
  if (!paths.length) notes.push("I couldn't find anything to clean up - try drawing a bigger shape.")
  let b: [number, number, number, number] = [0, 0, 0, 0]
  if (paths.length) {
    b = [Infinity, Infinity, -Infinity, -Infinity]
    for (const p of paths) for (const [x, y] of p.points) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
  }
  return { paths, notes, bounds: b }
}

export function cleanSvg(r: CleanResult, margin = 5): string {
  const [minx, miny, maxx, maxy] = r.bounds
  const w = maxx - minx + 2 * margin, h = maxy - miny + 2 * margin
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}mm" height="${h.toFixed(1)}mm" viewBox="0 0 ${w.toFixed(2)} ${h.toFixed(2)}">`]
  for (const p of r.paths) {
    const d = 'M' + p.points.map(([x, y]) => `${(x - minx + margin).toFixed(2)},${(maxy - y + margin).toFixed(2)}`).join(' L') + (p.closed ? ' Z' : '')
    out.push(`<path d="${d}" fill="none" stroke="black" stroke-width="0.6"/>`)
  }
  out.push('</svg>')
  return out.join('\n')
}
