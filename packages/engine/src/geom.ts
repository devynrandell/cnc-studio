// 2D geometry for the engine: a small, shapely-like layer over Clipper (clipper-lib 6.4).
// All lengths are millimetres. A Region is a set of polygons with holes (non-zero fill); internally it is kept as
// integer Clipper paths at SCALE units per mm.
import ClipperLib from 'clipper-lib'

export const SCALE = 1000 // 1 µm resolution
export type Pt = [number, number]
export type Ring = Pt[]
export interface Polygon { outer: Ring; holes: Ring[] }
type IntPt = { X: number; Y: number }
type Path64 = IntPt[]
type Paths64 = Path64[]
const CL: any = ClipperLib
const NZ = CL.PolyFillType.pftNonZero
const EO = CL.PolyFillType.pftEvenOdd

const toP64 = (r: Ring): Path64 => r.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }))
const fromP64 = (p: Path64): Ring => p.map(q => [q.X / SCALE, q.Y / SCALE] as Pt)
const pathsOf = (rings: Ring[]): Paths64 => rings.filter(r => r.length >= 3).map(toP64)

function boolOp(ct: number, subj: Paths64, clip: Paths64 | null, fill = NZ): Paths64 {
  const c = new CL.Clipper()
  c.AddPaths(subj, CL.PolyType.ptSubject, true)
  if (clip && clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true)
  const out: Paths64 = []
  c.Execute(ct, out, fill, fill)
  return out.filter(p => p.length >= 3 && Math.abs(CL.Clipper.Area(p)) > 0.5)
}
const unionPaths = (p: Paths64, fill = NZ) => boolOp(CL.ClipType.ctUnion, p, null, fill)
function offsetPaths(p: Paths64, delta: number, join: number, end: number, arcTolerance: number): Paths64 {
  const co = new CL.ClipperOffset(2, arcTolerance)
  co.AddPaths(p, join, end)
  const out: Paths64 = []
  co.Execute(out, delta)
  return unionPaths(out)
}
const pathsArea = (p: Paths64) => p.reduce((s, q) => s + CL.Clipper.Area(q), 0)

/** Signed area of a ring (positive = counter-clockwise). */
export function ringArea(r: Ring): number {
  let a = 0
  for (let i = 0, n = r.length; i < n; i++) {
    const [x1, y1] = r[i]!, [x2, y2] = r[(i + 1) % n]!
    a += x1 * y2 - x2 * y1
  }
  return a / 2
}
export function ringLength(r: Ring, closed = true): number {
  let L = 0
  const n = r.length
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [x1, y1] = r[i]!, [x2, y2] = r[(i + 1) % n]!
    L += Math.hypot(x2 - x1, y2 - y1)
  }
  return L
}
export function orientRing(r: Ring, ccw: boolean): Ring {
  return (ringArea(r) > 0) === ccw ? r.slice() : r.slice().reverse()
}
/** Drop a closing point equal to the first. */
export function openRing(r: Ring): Ring {
  if (r.length > 1) {
    const a = r[0]!, b = r[r.length - 1]!
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) return r.slice(0, -1)
  }
  return r
}

export function circleRing(cx: number, cy: number, r: number, segs?: number): Ring {
  const n = segs ?? Math.max(16, Math.min(256, Math.ceil(2 * Math.PI * r / 0.25)))
  const out: Ring = []
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / n
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)])
  }
  return out
}

function arcTol(d: number, quadSegs: number): number {
  // shapely's quad_segs segments per quarter circle -> Clipper's arc tolerance (max sagitta), in scaled units
  const ad = Math.abs(d) * SCALE
  const theta = Math.PI / 2 / Math.max(1, quadSegs)
  return Math.max(0.25, ad * (1 - Math.cos(theta / 2)))
}

export class Region {
  /** Clipper paths (outers positive, holes negative). */
  readonly paths: Paths64
  private _area?: number
  private _polys?: Polygon[]

  private constructor(paths: Paths64) { this.paths = paths }

  static empty(): Region { return new Region([]) }
  /** Rings are combined with the non-zero rule after each ring is oriented CCW, then holes subtracted. */
  static fromPolygon(outer: Ring, holes: Ring[] = []): Region {
    const o = Region.fromRings([orientRing(outer, true)])
    if (!holes.length) return o
    return o.difference(Region.fromRings(holes.map(h => orientRing(h, true))))
  }
  static fromPolygons(polys: Polygon[]): Region {
    let r = Region.empty()
    for (const p of polys) r = r.union(Region.fromPolygon(p.outer, p.holes))
    return r
  }
  /** Even-odd combination of raw rings (as a font glyph or an SVG path gives them). */
  static fromRingsEvenOdd(rings: Ring[]): Region {
    return new Region(unionPaths(pathsOf(rings), EO))
  }
  /** Rings kept as drawn and filled with the non-zero rule (font glyph contours). */
  static fromRingsNonZero(rings: Ring[]): Region {
    return new Region(unionPaths(pathsOf(rings)))
  }
  static fromRings(rings: Ring[]): Region {
    return new Region(unionPaths(pathsOf(rings.map(r => orientRing(r, true)))))
  }
  static circle(cx: number, cy: number, r: number, segs?: number): Region {
    return Region.fromRings([circleRing(cx, cy, r, segs)])
  }
  static rect(x0: number, y0: number, x1: number, y1: number): Region {
    return Region.fromRings([[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]])
  }
  static unionAll(rs: Region[]): Region {
    const ps: Paths64 = []
    for (const r of rs) for (const p of r.paths) ps.push(p)
    return new Region(unionPaths(ps))
  }
  /** Buffer of open polylines (round caps and joins), like LineString.buffer(r). Closed lines repeat their first point. */
  static strokes(lines: Ring[], r: number, quadSegs = 16, square = false): Region {
    if (r <= 0) return Region.empty()
    const ps: Paths64 = []
    for (const l of lines) {
      if (l.length === 0) continue
      ps.push(toP64(l.length === 1 ? [l[0]!, [l[0]![0] + 1e-3, l[0]![1]]] : l))
    }
    return new Region(offsetPaths(ps, r * SCALE, square ? CL.JoinType.jtMiter : CL.JoinType.jtRound,
      square ? CL.EndType.etOpenSquare : CL.EndType.etOpenRound, arcTol(r, quadSegs)))
  }

  get isEmpty(): boolean { return this.paths.length === 0 || this.area < 1e-9 }
  get area(): number {
    if (this._area === undefined) this._area = pathsArea(this.paths) / (SCALE * SCALE)
    return this._area
  }
  /** Total boundary length (outer rings and holes), like shapely's .length of a polygon. */
  get length(): number { return this.paths.reduce((s, p) => s + ringLength(fromP64(p)), 0) }
  get bounds(): [number, number, number, number] {
    if (!this.paths.length) return [0, 0, 0, 0]
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const p of this.paths) for (const q of p) {
      if (q.X < x0) x0 = q.X; if (q.X > x1) x1 = q.X; if (q.Y < y0) y0 = q.Y; if (q.Y > y1) y1 = q.Y
    }
    return [x0 / SCALE, y0 / SCALE, x1 / SCALE, y1 / SCALE]
  }
  get centroid(): Pt {
    let a = 0, cx = 0, cy = 0
    for (const p of this.paths) {
      const r = fromP64(p)
      for (let i = 0, n = r.length; i < n; i++) {
        const [x1, y1] = r[i]!, [x2, y2] = r[(i + 1) % n]!
        const c = x1 * y2 - x2 * y1
        a += c; cx += (x1 + x2) * c; cy += (y1 + y2) * c
      }
    }
    if (Math.abs(a) < 1e-12) { const b = this.bounds; return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] }
    return [cx / (3 * a), cy / (3 * a)]
  }

  /** Polygons with their holes; outers CCW, holes CW. */
  polygons(): Polygon[] {
    if (this._polys) return this._polys
    const tree = new CL.PolyTree()
    const c = new CL.Clipper()
    c.AddPaths(this.paths, CL.PolyType.ptSubject, true)
    c.Execute(CL.ClipType.ctUnion, tree, NZ, NZ)
    const out: Polygon[] = []
    const walk = (node: any) => {
      for (const ch of node.Childs()) {
        const poly: Polygon = { outer: orientRing(fromP64(ch.Contour()), true), holes: [] }
        for (const h of ch.Childs()) {
          poly.holes.push(orientRing(fromP64(h.Contour()), false))
          walk(h)          // islands inside holes
        }
        if (poly.outer.length >= 3) out.push(poly)
      }
    }
    walk(tree)
    this._polys = out
    return out
  }
  /** Each polygon as its own Region. */
  parts(): Region[] { return this.polygons().map(p => Region.fromPolygon(p.outer, p.holes)) }
  largest(): Polygon | null {
    const ps = this.polygons()
    if (!ps.length) return null
    return ps.reduce((a, b) => (polyArea(b) > polyArea(a) ? b : a))
  }

  union(o: Region): Region { return new Region(boolOp(CL.ClipType.ctUnion, this.paths, o.paths)) }
  difference(o: Region): Region {
    if (!o.paths.length) return this
    return new Region(boolOp(CL.ClipType.ctDifference, this.paths, o.paths))
  }
  intersection(o: Region): Region { return new Region(boolOp(CL.ClipType.ctIntersection, this.paths, o.paths)) }
  /** Round-joined offset (positive grows), like shapely's buffer(d, join_style=1, quad_segs=…). */
  buffer(d: number, quadSegs = 16): Region {
    if (Math.abs(d) < 1e-12) return this
    if (!this.paths.length) return this
    return new Region(offsetPaths(this.paths, d * SCALE, CL.JoinType.jtRound, CL.EndType.etClosedPolygon, arcTol(d, quadSegs)))
  }
  /** The boundary rings stroked to a band of half-width r (like poly.exterior.buffer(r) or poly.boundary.buffer(r)). */
  boundaryBand(r: number, exteriorOnly = false): Region {
    const rings: Ring[] = []
    for (const p of this.polygons()) {
      rings.push([...p.outer, p.outer[0]!])
      if (!exteriorOnly) for (const h of p.holes) rings.push([...h, h[0]!])
    }
    return Region.strokes(rings, r)
  }
  translate(dx: number, dy: number): Region {
    const ix = Math.round(dx * SCALE), iy = Math.round(dy * SCALE)
    return new Region(this.paths.map(p => p.map(q => ({ X: q.X + ix, Y: q.Y + iy }))))
  }
  /** Arbitrary point map (affine transforms); orientation is renormalised. */
  map(f: (p: Pt) => Pt): Region {
    const rings: Ring[] = this.paths.map(p => fromP64(p).map(f))
    let ps = pathsOf(rings)
    // a reflection flips orientation: reverse every ring so outers stay positive and holes negative
    if (rings.length && (ringArea(rings[0]!) < 0) !== (CL.Clipper.Area(this.paths[0]!) < 0)) ps = ps.map(p => p.slice().reverse())
    return new Region(unionPaths(ps))
  }
  simplify(tol: number): Region {
    if (tol <= 0) return this
    const ps = this.paths.map(p => {
      const r = fromP64(p)
      return toP64(simplifyLine([...r, r[0]!], tol).slice(0, -1))
    })
    return new Region(unionPaths(ps))
  }

  containsPoint(p: Pt): boolean {
    const q = { X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) }
    let wind = 0
    for (const path of this.paths) {
      const r = CL.Clipper.PointInPolygon(q, path)
      if (r === -1) return true
      if (r === 1) wind += CL.Clipper.Area(path) > 0 ? 1 : -1
    }
    return wind !== 0
  }
  /** True when the whole polyline lies inside the region (like region.contains(LineString)). */
  containsLine(line: Ring): boolean {
    if (line.length < 2) return line.length === 1 ? this.containsPoint(line[0]!) : true
    if (!this.containsPoint(line[0]!)) return false
    for (const p of openOp(CL.ClipType.ctDifference, [line], this.paths)) if (ringLength(p, false) > 1e-3) return false
    return true
  }
  /** Parts of open polylines inside the region. */
  clipLines(lines: Ring[]): Ring[] {
    return openOp(CL.ClipType.ctIntersection, lines, this.paths)
  }
  intersects(o: Region): boolean { return !this.intersection(o).isEmpty }
  /** this ⊆ o (within a small area tolerance). */
  within(o: Region, tolArea = 1e-6): boolean { return this.difference(o).area <= tolArea }
  /** Rings of the region (outers then holes), each open (no repeated point). */
  rings(): Ring[] { return this.paths.map(fromP64) }
}

function openOp(ct: number, lines: Ring[], clip: Paths64): Ring[] {
  const c = new CL.Clipper()
  for (const l of lines) if (l.length >= 2) c.AddPath(toP64(l), CL.PolyType.ptSubject, false)
  c.AddPaths(clip, CL.PolyType.ptClip, true)
  const tree = new CL.PolyTree()
  c.Execute(ct, tree, NZ, NZ)
  return CL.Clipper.OpenPathsFromPolyTree(tree).map(fromP64)
}

export function polyArea(p: Polygon): number {
  return Math.abs(ringArea(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(ringArea(h)), 0)
}

/** Area of `region` a round bit of radius r cannot reach (morphological opening). */
export function unreachableArea(region: Region, r: number): number {
  if (region.isEmpty) return 0
  const reach = region.buffer(-r + 1e-3).buffer(r - 1e-3)
  return region.difference(reach).area
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1])

/** Ramer–Douglas–Peucker on an open polyline (keeps the end points). */
export function simplifyLine(pts: Ring, tol: number): Ring {
  if (pts.length < 3) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = 1; keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    const [ax, ay] = pts[a]!, [bx, by] = pts[b]!
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy)
    let best = -1, bd = tol
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i]!
      const d = L < 1e-12 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / L
      if (d > bd) { bd = d; best = i }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]) }
  }
  return pts.filter((_, i) => keep[i])
}
