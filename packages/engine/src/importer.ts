// Import 2D drawings (DXF, SVG) into the CAD workspace as sketch shapes.
// Everything comes out in millimetres, Y up, as closed loops: circles stay circles, everything else becomes a line shape
// (polygon) simplified to the app's limits. Open lines are joined end to end where they meet; ones that still don't close
// are reported, because a router can only cut out or pocket a closed shape.
import DxfParser from 'dxf-parser'
import { Region, simplifyLine, type Pt } from './geom'
import { SpecError } from './templates'
import { pyRound } from './util'

export const MAX_SHAPES = 50
export const MAX_POINTS = 400
const JOIN_TOL_MM = 0.05
const DXF_UNITS: Record<number, [string, number]> = { 1: ['in', 25.4], 2: ['ft', 304.8], 4: ['mm', 1], 5: ['cm', 10], 6: ['m', 1000] }
const UNITS: Record<string, number> = { mm: 1, cm: 10, in: 25.4 }

interface Drawing { loops: Pt[][]; circles: [number, number, number][]; open: Pt[][]; unit: string; unitGuessed: boolean; notes: string[] }
const newDrawing = (): Drawing => ({ loops: [], circles: [], open: [], unit: 'mm', unitGuessed: false, notes: [] })
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])

function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, ccw = true, tol = 0.05): Pt[] {
  let sweep = ccw ? a1 - a0 : a0 - a1
  while (sweep <= 0) sweep += 2 * Math.PI
  const step = r > tol ? 2 * Math.acos(Math.max(-1, 1 - tol / r)) : Math.PI / 8
  const n = Math.max(2, Math.ceil(sweep / Math.max(step, 1e-3)))
  const out: Pt[] = []
  for (let i = 0; i <= n; i++) { const a = a0 + (ccw ? 1 : -1) * (sweep * i) / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]) }
  return out
}

/** A polyline vertex list with DXF bulges (arc segments) flattened. */
function bulgePts(vs: { x: number; y: number; bulge?: number }[], closed: boolean, tol: number): Pt[] {
  const out: Pt[] = []
  const n = vs.length
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = vs[i]!, b = vs[(i + 1) % n]!
    if (!out.length) out.push([a.x, a.y])
    const bu = a.bulge ?? 0
    if (Math.abs(bu) < 1e-9) { out.push([b.x, b.y]); continue }
    const theta = 4 * Math.atan(bu), c = Math.hypot(b.x - a.x, b.y - a.y)
    if (c < 1e-12) continue
    const r = c / (2 * Math.sin(Math.abs(theta) / 2))
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
    const h = Math.sqrt(Math.max(r * r - (c / 2) ** 2, 0)) * Math.sign(bu) * (Math.abs(theta) > Math.PI ? -1 : 1)
    const nx = -(b.y - a.y) / c, ny = (b.x - a.x) / c
    const cx = mx + nx * h, cy = my + ny * h
    const pts = arcPts(cx, cy, r, Math.atan2(a.y - cy, a.x - cx), Math.atan2(b.y - cy, b.x - cx), bu > 0, tol)
    out.push(...pts.slice(1, -1), [b.x, b.y])
  }
  return out
}

/** De Boor evaluation of a B-spline (NURBS weights ignored unless given). */
function splinePts(ctrl: { x: number; y: number }[], knots: number[], degree: number, weights?: number[], samples = 0): Pt[] {
  const n = ctrl.length
  if (n < 2 || !knots?.length) return ctrl.map(c => [c.x, c.y])
  const lo = knots[degree]!, hi = knots[knots.length - 1 - degree]!
  let len = 0
  for (let i = 1; i < n; i++) len += Math.hypot(ctrl[i]!.x - ctrl[i - 1]!.x, ctrl[i]!.y - ctrl[i - 1]!.y)
  const m = samples || Math.min(2000, Math.max(16, Math.ceil(len / 0.25)))
  const w = weights?.length === n ? weights : ctrl.map(() => 1)
  const out: Pt[] = []
  for (let s = 0; s <= m; s++) {
    const t = Math.min(lo + ((hi - lo) * s) / m, hi - 1e-12)
    let k = degree
    while (k < knots.length - degree - 2 && knots[k + 1]! <= t) k++
    const d: [number, number, number][] = []
    for (let j = 0; j <= degree; j++) { const c = ctrl[k - degree + j]!, ww = w[k - degree + j]!; d.push([c.x * ww, c.y * ww, ww]) }
    for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) {
      const i = k - degree + j
      const den = knots[i + degree - r + 1]! - knots[i]!
      const a = den > 0 ? (t - knots[i]!) / den : 0
      d[j] = [(1 - a) * d[j - 1]![0] + a * d[j]![0], (1 - a) * d[j - 1]![1] + a * d[j]![1], (1 - a) * d[j - 1]![2] + a * d[j]![2]]
    }
    const p = d[degree]!
    out.push([p[0] / p[2], p[1] / p[2]])
  }
  return out
}

/** Cubic curve through fit points (chord-length parameters, natural ends), sampled about every 0.25 units. */
function fitSplinePts(fp: { x: number; y: number }[], unitLen: number): Pt[] {
  const n = fp.length
  if (n < 3) return fp.map(p => [p.x, p.y])
  const t = [0]
  for (let i = 1; i < n; i++) t.push(t[i - 1]! + Math.max(1e-9, Math.hypot(fp[i]!.x - fp[i - 1]!.x, fp[i]!.y - fp[i - 1]!.y)))
  const second = (v: number[]) => {
    const h = t.slice(1).map((x, i) => x - t[i]!)
    const a = new Array(n).fill(0), b = new Array(n).fill(1), c = new Array(n).fill(0), r = new Array(n).fill(0)
    for (let i = 1; i < n - 1; i++) { a[i] = h[i - 1]!; b[i] = 2 * (h[i - 1]! + h[i]!); c[i] = h[i]!; r[i] = 6 * ((v[i + 1]! - v[i]!) / h[i]! - (v[i]! - v[i - 1]!) / h[i - 1]!) }
    for (let i = 1; i < n; i++) { const m = a[i] / b[i - 1]; b[i] -= m * c[i - 1]; r[i] -= m * r[i - 1] }
    const M = new Array(n).fill(0)
    M[n - 1] = r[n - 1] / b[n - 1]
    for (let i = n - 2; i >= 0; i--) M[i] = (r[i] - c[i] * M[i + 1]) / b[i]
    return M as number[]
  }
  const xs = fp.map(p => p.x), ys = fp.map(p => p.y), Mx = second(xs), My = second(ys)
  const out: Pt[] = [[xs[0]!, ys[0]!]]
  for (let i = 0; i < n - 1; i++) {
    const h = t[i + 1]! - t[i]!, m = Math.max(4, Math.ceil(h / (0.25 / unitLen)))
    for (let k = 1; k <= m; k++) {
      const u = t[i]! + (h * k) / m, A = (t[i + 1]! - u) / h, B = (u - t[i]!) / h
      const f = (v: number[], M: number[]) => A * v[i]! + B * v[i + 1]! + ((A ** 3 - A) * M[i]! + (B ** 3 - B) * M[i + 1]!) * h * h / 6
      out.push([f(xs, Mx), f(ys, My)])
    }
  }
  return out
}

function readDxf(text: string, unit: string | null): Drawing {
  let doc: any
  try { doc = new DxfParser().parseSync(text) } catch (e) {
    throw new SpecError(`That DXF file couldn't be read (${(e as Error).name ?? 'Error'}). Try saving it again as DXF R2010 or newer.`)
  }
  if (!doc) throw new SpecError("That DXF file couldn't be read. Try saving it again as DXF R2010 or newer.")
  const d = newDrawing()
  const code = Number(doc.header?.$INSUNITS ?? 0) || 0
  if (unit) d.unit = unit
  else if (DXF_UNITS[code]) d.unit = DXF_UNITS[code]![0]
  else { d.unit = 'mm'; d.unitGuessed = true }
  const k = UNITS[d.unit] ?? DXF_UNITS[code]?.[1] ?? 1
  const tol = 0.05 / k
  const skipped: Record<string, number> = {}
  const add = (pts: Pt[], closed: boolean) => {
    const p = pts.map(([x, y]) => [x * k, y * k] as Pt).filter((q, i, a) => i === 0 || dist(q, a[i - 1]!) > 1e-9)
    if (p.length < 2) return
    if (closed && p.length > 3 && dist(p[0]!, p[p.length - 1]!) < 1e-9) p.pop()
    ;(closed && p.length >= 3 ? d.loops : d.open).push(p)
  }
  for (const e of doc.entities ?? []) {
    const t = String(e.type)
    try {
      if (t === 'CIRCLE') { d.circles.push([e.center.x * k, e.center.y * k, 2 * e.radius * k]); continue }
      if (t === 'LINE') { add(e.vertices.map((v: any) => [v.x, v.y]), false); continue }
      if (t === 'ARC') { add(arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, true, tol), false); continue }
      if (t === 'LWPOLYLINE' || t === 'POLYLINE') {
        const closed = !!(e.shape || e.closed)
        add(bulgePts(e.vertices, closed, tol), closed); continue
      }
      if (t === 'ELLIPSE') {
        const mx = e.majorAxisEndPoint.x, my = e.majorAxisEndPoint.y, a = Math.hypot(mx, my), b = a * e.axisRatio, rot = Math.atan2(my, mx)
        let s0 = e.startAngle ?? 0, s1 = e.endAngle ?? 2 * Math.PI
        while (s1 <= s0) s1 += 2 * Math.PI
        const n = Math.max(16, Math.ceil(((s1 - s0) * a) / 0.25))
        const pts: Pt[] = []
        for (let i = 0; i <= n; i++) {
          const u = s0 + ((s1 - s0) * i) / n, x = a * Math.cos(u), y = b * Math.sin(u)
          pts.push([e.center.x + x * Math.cos(rot) - y * Math.sin(rot), e.center.y + x * Math.sin(rot) + y * Math.cos(rot)])
        }
        add(pts, Math.abs(s1 - s0 - 2 * Math.PI) < 1e-6); continue
      }
      if (t === 'SPLINE') {
        const pts = e.controlPoints?.length ? splinePts(e.controlPoints, e.knotValues, e.degreeOfSplineCurve ?? 3, e.weights) : fitSplinePts(e.fitPoints ?? [], k)
        add(pts, !!e.closed || (pts.length > 3 && dist(pts[0]!, pts[pts.length - 1]!) < 1e-9)); continue
      }
      skipped[t] = (skipped[t] ?? 0) + 1
    } catch { skipped[t] = (skipped[t] ?? 0) + 1 }
  }
  for (const [t, n] of Object.entries(skipped).sort()) d.notes.push(`Skipped ${n} ${t.toLowerCase()} item${n > 1 ? 's' : ''} (only lines, arcs, circles, polylines and curves are imported).`)
  return d
}

// ---------------------------------------------------------------- SVG
type M6 = [number, number, number, number, number, number]
const mul = (a: M6, b: M6): M6 => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]
const I6: M6 = [1, 0, 0, 1, 0, 0]
const app = (m: M6, x: number, y: number): Pt => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

function parseTransform(s: string | null): M6 {
  let m = I6
  if (!s) return m
  for (const [, fn, args] of s.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const a = (args!.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)
    let t: M6 = I6
    if (fn === 'matrix' && a.length === 6) t = a as M6
    else if (fn === 'translate') t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]
    else if (fn === 'scale') t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]
    else if (fn === 'rotate') {
      const r = ((a[0] ?? 0) * Math.PI) / 180, c = Math.cos(r), s2 = Math.sin(r), cx = a[1] ?? 0, cy = a[2] ?? 0
      t = mul(mul([1, 0, 0, 1, cx, cy], [c, s2, -s2, c, 0, 0]), [1, 0, 0, 1, -cx, -cy])
    } else if (fn === 'skewX') t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]
    else if (fn === 'skewY') t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]
    m = mul(m, t)
  }
  return m
}

const CSS_PX: Record<string, number> = { px: 1, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16 }
function lenPx(v: string | null | undefined): number | null {
  if (!v) return null
  const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(v)
  if (!m || m[2] === '%') return null
  return Number(m[1]) * (CSS_PX[m[2]!.toLowerCase() || 'px'] ?? 1)
}

/** Subpaths of an SVG path's d attribute in user units, curves sampled finely. Returns [points, closed][] */
export function parsePathD(d: string, samplesPerUnit = 4): [Pt[], boolean][] {
  const toks = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []
  const out: [Pt[], boolean][] = []
  let i = 0, cmd = '', cur: Pt = [0, 0], start: Pt = [0, 0], pts: Pt[] = [], lastCtl: Pt | null = null, lastCmd = ''
  const num = () => Number(toks[i++])
  const flush = (closed: boolean) => { if (pts.length >= 2) out.push([pts, closed]); pts = [] }
  const sample = (f: (t: number) => Pt, approxLen: number) => {
    const n = Math.max(4, Math.min(2000, Math.ceil(approxLen * samplesPerUnit)))
    for (let k = 1; k <= n; k++) pts.push(f(k / n))
  }
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i]!)) cmd = toks[i++]!
    else if (!cmd) { i++; continue }
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase()
    const P = (x: number, y: number): Pt => rel ? [cur[0] + x, cur[1] + y] : [x, y]
    if (C === 'Z') { flush(true); cur = start; lastCtl = null; lastCmd = 'Z'; cmd = ''; continue }
    if (C === 'M') { flush(false); cur = P(num(), num()); start = cur; pts = [cur]; cmd = rel ? 'l' : 'L'; lastCtl = null; lastCmd = 'M'; continue }
    if (!pts.length) pts = [cur]
    if (C === 'L') cur = P(num(), num()), pts.push(cur), lastCtl = null
    else if (C === 'H') { const x = num(); cur = [rel ? cur[0] + x : x, cur[1]]; pts.push(cur); lastCtl = null }
    else if (C === 'V') { const y = num(); cur = [cur[0], rel ? cur[1] + y : y]; pts.push(cur); lastCtl = null }
    else if (C === 'C' || C === 'S') {
      const p0 = cur
      const c1: Pt = C === 'C' ? P(num(), num()) : lastCtl && 'CS'.includes(lastCmd) ? [2 * cur[0] - lastCtl[0], 2 * cur[1] - lastCtl[1]] : cur
      const c2 = P(num(), num()), p3 = P(num(), num())
      sample(t => { const u = 1 - t; return [u ** 3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t ** 3 * p3[0], u ** 3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t ** 3 * p3[1]] },
        dist(p0, c1) + dist(c1, c2) + dist(c2, p3))
      cur = p3; lastCtl = c2
    } else if (C === 'Q' || C === 'T') {
      const p0 = cur
      const c: Pt = C === 'Q' ? P(num(), num()) : lastCtl && 'QT'.includes(lastCmd) ? [2 * cur[0] - lastCtl[0], 2 * cur[1] - lastCtl[1]] : cur
      const p2 = P(num(), num())
      sample(t => { const u = 1 - t; return [u * u * p0[0] + 2 * u * t * c[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * p2[1]] }, dist(p0, c) + dist(c, p2))
      cur = p2; lastCtl = c
    } else if (C === 'A') {
      let rx = Math.abs(num()), ry = Math.abs(num())
      const phi = (num() * Math.PI) / 180, large = num() !== 0, sweep = num() !== 0, p1 = P(num(), num())
      const p0 = cur
      if (rx < 1e-12 || ry < 1e-12) pts.push(p1)
      else {
        const cp = Math.cos(phi), sp = Math.sin(phi)
        const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2
        const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy
        const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam) }
        const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / den))
        const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx
        const cx = cp * cx1 - sp * cy1 + (p0[0] + p1[0]) / 2, cy = sp * cx1 + cp * cy1 + (p0[1] + p1[1]) / 2
        const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
        let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
        if (!sweep && dt > 0) dt -= 2 * Math.PI
        if (sweep && dt < 0) dt += 2 * Math.PI
        sample(t => { const a = t1 + dt * t, x = rx * Math.cos(a), y = ry * Math.sin(a); return [cp * x - sp * y + cx, sp * x + cp * y + cy] }, Math.abs(dt) * Math.max(rx, ry))
        pts[pts.length - 1] = p1
      }
      cur = p1; lastCtl = null
    } else { i++; continue }
    lastCmd = C
  }
  flush(false)
  return out
}

/** Minimal SVG element walker (no DOM needed): returns shapes in user units with transforms applied. */
function readSvg(text: string, unit: string | null): Drawing {
  if (!/<svg[\s>]/i.test(text)) throw new SpecError("That SVG file couldn't be read (no <svg> element).")
  const d = newDrawing()
  const attrs = (s: string) => { const o: Record<string, string> = {}; for (const [, k, , v1, v2] of s.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) o[k!] = v1 ?? v2 ?? ''; return o }
  // root size → CSS px per user unit
  const root = /<svg\b([^>]*)>/i.exec(text)!
  const ra = attrs(root[1]!)
  let rootM: M6 = I6
  const vb = ra.viewBox?.trim().split(/[\s,]+/).map(Number)
  const W = lenPx(ra.width), H = lenPx(ra.height)
  if (vb && vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
    const sx = W != null ? W / vb[2]! : 1, sy = H != null ? H / vb[3]! : sx
    const s = W != null && H != null ? Math.min(sx, sy) : W != null ? sx : H != null ? sy : 1
    rootM = [s, 0, 0, s, -vb[0]! * s, -vb[1]! * s]
  }
  // with a given unit, each user unit is one of it; otherwise CSS px at 96/in
  const k = unit ? UNITS[unit]! : 25.4 / 96
  if (unit) rootM = [1, 0, 0, 1, vb && vb.length === 4 ? -vb[0]! : 0, vb && vb.length === 4 ? -vb[1]! : 0]
  d.unit = unit ?? 'mm'
  const stack: M6[] = [rootM]
  let texts = 0, skipDepth = 0
  const body = text.slice(root.index + root[0].length).replace(/<!--[\s\S]*?-->/g, '')
  for (const m of body.matchAll(/<(\/?)([\w:-]+)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag0, rest, selfClose] = m
    const tag = tag0!.toLowerCase()
    if (close) { if (skipDepth) { skipDepth--; continue } if (tag === 'g' || tag === 'svg' || tag === 'a') stack.pop(); continue }
    if (skipDepth) { if (!selfClose) skipDepth++; continue }
    if (['defs', 'clippath', 'mask', 'symbol', 'style', 'metadata', 'title', 'desc', 'pattern', 'marker', 'lineargradient', 'radialgradient'].includes(tag)) { if (!selfClose) skipDepth = 1; continue }
    const a = attrs(rest!)
    if (a.display === 'none') { if (!selfClose && (tag === 'g' || tag === 'svg')) skipDepth = 1; continue }
    const M = mul(stack[stack.length - 1]!, parseTransform(a.transform ?? null))
    if (tag === 'g' || tag === 'svg' || tag === 'a') { if (!selfClose) stack.push(M); continue }
    if (tag === 'text') { texts++; if (!selfClose) skipDepth = 1; continue }
    const n = (v?: string) => Number(v ?? 0) || 0
    const toMm = (p: Pt): Pt => { const q = app(M, p[0], p[1]); return [q[0] * k, -q[1] * k] }
    const scale = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) * k
    const emit = (subs: [Pt[], boolean][]) => {
      for (const [raw, cl] of subs) {
        let pts = raw.map(toMm).filter((p, i, arr) => i === 0 || dist(p, arr[i - 1]!) > 1e-6)
        let closed = cl
        if (pts.length > 3 && dist(pts[0]!, pts[pts.length - 1]!) < JOIN_TOL_MM) { closed = true; if (dist(pts[0]!, pts[pts.length - 1]!) < 1e-6) pts = pts.slice(0, -1) }
        if (closed && pts.length > 3 && dist(pts[0]!, pts[pts.length - 1]!) < 1e-6) pts = pts.slice(0, -1)
        if (pts.length >= 2) (closed && pts.length >= 3 ? d.loops : d.open).push(pts)
      }
    }
    const spu = Math.max(0.01, 4 * scale)
    const isCircleish = Math.abs(M[1]) < 1e-9 && Math.abs(M[2]) < 1e-9 && Math.abs(Math.abs(M[0]) - Math.abs(M[3])) < 1e-9
    if (tag === 'circle' || (tag === 'ellipse' && Math.abs(n(a.rx) - n(a.ry)) < 1e-6)) {
      const r = tag === 'circle' ? n(a.r) : n(a.rx)
      if (r > 0 && isCircleish) { const c = toMm([n(a.cx), n(a.cy)]); d.circles.push([c[0], c[1], 2 * r * Math.abs(M[0]) * k]); continue }
    }
    if (tag === 'path' && a.d) emit(parsePathD(a.d, spu))
    else if (tag === 'rect') {
      const x = n(a.x), y = n(a.y), w = n(a.width), h = n(a.height)
      let rx = a.rx != null ? n(a.rx) : a.ry != null ? n(a.ry) : 0, ry = a.ry != null ? n(a.ry) : rx
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2)
      if (w > 0 && h > 0) emit(parsePathD(rx > 0 || ry > 0
        ? `M${x + rx},${y} H${x + w - rx} A${rx},${ry} 0 0 1 ${x + w},${y + ry} V${y + h - ry} A${rx},${ry} 0 0 1 ${x + w - rx},${y + h} H${x + rx} A${rx},${ry} 0 0 1 ${x},${y + h - ry} V${y + ry} A${rx},${ry} 0 0 1 ${x + rx},${y} Z`
        : `M${x},${y} H${x + w} V${y + h} H${x} Z`, spu))
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = n(a.cx), cy = n(a.cy), rx = tag === 'circle' ? n(a.r) : n(a.rx), ry = tag === 'circle' ? n(a.r) : n(a.ry)
      if (rx > 0 && ry > 0) emit(parsePathD(`M${cx + rx},${cy} A${rx},${ry} 0 1 1 ${cx - rx},${cy} A${rx},${ry} 0 1 1 ${cx + rx},${cy} Z`, spu))
    } else if (tag === 'line') emit([[[[n(a.x1), n(a.y1)], [n(a.x2), n(a.y2)]], false]])
    else if (tag === 'polyline' || tag === 'polygon') {
      const v = (a.points?.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)
      const pts: Pt[] = []
      for (let j = 0; j + 1 < v.length; j += 2) pts.push([v[j]!, v[j + 1]!])
      emit([[pts, tag === 'polygon']])
    }
  }
  if (texts) d.notes.push(`Skipped ${texts} text item${texts > 1 ? 's' : ''}: turn text into outlines ("Convert to paths") before exporting, or use Engrave here.`)
  return d
}

function joinOpen(paths: Pt[][], tol: number): [Pt[][], Pt[][]] {
  const pieces = paths.map(p => [...p])
  const closed: Pt[][] = [], still: Pt[][] = []
  while (pieces.length) {
    let cur = pieces.shift()!
    let grown = true
    while (grown && dist(cur[0]!, cur[cur.length - 1]!) > tol) {
      grown = false
      for (let i = 0; i < pieces.length; i++) {
        const q = pieces[i]!
        if (dist(cur[cur.length - 1]!, q[0]!) <= tol) cur = [...cur, ...q.slice(1)]
        else if (dist(cur[cur.length - 1]!, q[q.length - 1]!) <= tol) cur = [...cur, ...q.slice().reverse().slice(1)]
        else if (dist(cur[0]!, q[q.length - 1]!) <= tol) cur = [...q.slice(0, -1), ...cur]
        else if (dist(cur[0]!, q[0]!) <= tol) cur = [...q.slice().reverse().slice(0, -1), ...cur]
        else continue
        pieces.splice(i, 1); grown = true; break
      }
    }
    if (cur.length >= 4 && dist(cur[0]!, cur[cur.length - 1]!) <= tol) closed.push(cur)
    else still.push(cur)
  }
  return [closed, still]
}

function polygonOf(pts: Pt[]): Region | null {
  const r = Region.fromRingsNonZero([pts])
  const p = r.largest()
  if (!p) return null
  const g = Region.fromPolygon(p.outer, p.holes)
  return g.area > 0.5 ? g : null
}

function limitPoints(poly: Region): Pt[] {
  const outer = poly.largest()!.outer
  let tol = 0.02
  for (;;) {
    let s = simplifyLine([...outer, outer[0]!], tol)
    if (s.length > 1 && dist(s[0]!, s[s.length - 1]!) < 1e-9) s = s.slice(0, -1)
    if (s.length <= MAX_POINTS) return s.map(([x, y]) => [pyRound(x, 3), pyRound(y, 3)])
    tol *= 1.6
  }
}

export type ImportedShape = { shape: 'poly'; points: Pt[] } | { shape: 'circle'; x: number; y: number; d: number }
export interface ImportResult { shapes: ImportedShape[]; outer: boolean[]; unit: string; unit_guessed: boolean; size_mm: [number, number]; notes: string[] }

export function importDrawing(data: Uint8Array | string, filename: string, unit: string | null = null, center = true): ImportResult {
  if (unit != null && !(unit in UNITS)) throw new SpecError('Units must be mm, cm or in.')
  const size = typeof data === 'string' ? data.length : data.byteLength
  if (!size) throw new SpecError('That file is empty.')
  if (size > 20 * 1024 * 1024) throw new SpecError('That drawing is over 20 MB. Simplify it or export just the part you need.')
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
  const name = filename.toLowerCase()
  let d: Drawing
  if (name.endsWith('.dxf')) d = readDxf(text, unit)
  else if (name.endsWith('.svg')) d = readSvg(text, unit)
  else throw new SpecError('Import a .dxf or .svg file.')
  const [joined, still] = joinOpen(d.open, JOIN_TOL_MM * 4)
  const items: [number, ImportedShape, Region][] = []
  for (const pts of [...d.loops, ...joined]) { const p = polygonOf(pts); if (p) items.push([p.area, { shape: 'poly', points: limitPoints(p) }, p]) }
  for (const [x, y, dia] of d.circles) if (dia > 0.2) {
    const c = Region.circle(x, y, dia / 2, 64)
    items.push([c.area, { shape: 'circle', x: pyRound(x, 3), y: pyRound(y, 3), d: pyRound(dia, 3) }, c])
  }
  items.sort((a, b) => b[0] - a[0])
  let uniq: typeof items = []
  for (const it of items) {
    if (!uniq.some(u => Math.abs(it[0] - u[0]) < 1e-3 * Math.max(1, u[0]) && it[2].difference(u[2]).union(u[2].difference(it[2])).area < 0.01 * Math.max(1, u[0]))) uniq.push(it)
  }
  const notes = [...d.notes]
  if (uniq.length < items.length) notes.push(`Removed ${items.length - uniq.length} duplicate shape(s).`)
  if (!uniq.length) throw new SpecError('No closed shapes found in that drawing. The router needs closed outlines (lines that meet up) to cut.')
  if (uniq.length > MAX_SHAPES) { notes.push(`The drawing has ${uniq.length} shapes; the ${MAX_SHAPES} largest were imported.`); uniq = uniq.slice(0, MAX_SHAPES) }
  if (still.length) notes.push(`${still.length} line(s) don't close up and were left out.`)
  if (d.unitGuessed) notes.push("The drawing doesn't say its units, so millimetres were assumed. If it comes in the wrong size, undo and import it as inches.")
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity
  for (const [, , p] of uniq) { const b = p.bounds; minx = Math.min(minx, b[0]); miny = Math.min(miny, b[1]); maxx = Math.max(maxx, b[2]); maxy = Math.max(maxy, b[3]) }
  const [dx, dy] = center ? [(minx + maxx) / 2, (miny + maxy) / 2] : [0, 0]
  const outer = uniq.map((u, i) => !uniq.some((v, j) => j !== i && v[0] > u[0] && u[2].within(v[2].buffer(0.01))))
  const shapes = uniq.map(([, s]) => s.shape === 'poly'
    ? { shape: 'poly' as const, points: s.points.map(([x, y]) => [pyRound(x - dx, 3), pyRound(y - dy, 3)] as Pt) }
    : { ...s, x: pyRound(s.x - dx, 3), y: pyRound(s.y - dy, 3) })
  return { shapes, outer, unit: d.unit, unit_guessed: d.unitGuessed, size_mm: [pyRound(maxx - minx, 2), pyRound(maxy - miny, 2)], notes }
}
