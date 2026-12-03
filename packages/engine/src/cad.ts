// Feature-based CAD for the CAD workspace: sketches -> extrude / cut / fillet / chamfer / engrave / pattern / mirror.
// The model is plain data (stored in the project's spec as `cad`). Everything is 2.5D on purpose: material is only ever
// removed from the top, so whatever you can draw here the router can cut.
import { Region, ringArea, type Pt } from './geom'
import { Part, type Design } from './part'
import { MAX_PART_X, MAX_PART_Y, SpecError, disc, maxThroughMm, regularPolygon, roundedRect, throughMsg } from './templates'
import { hasFont, textRegion } from './text'
import { fx, pyRound } from './util'

const MM = 25.4

export type Shape =
  | { shape: 'rect'; x: number; y: number; w: number; h: number; r?: number }
  | { shape: 'circle'; x: number; y: number; d: number }
  | { shape: 'polygon'; x: number; y: number; d: number; sides?: number }
  | { shape: 'poly'; points: Pt[] }

interface FBase { id: string; name?: string | null; suppressed?: boolean }
export type Feature = FBase & (
  | { type: 'extrude'; shapes: Shape[]; height: number }
  | { type: 'cut'; shapes: Shape[]; depth: number; through?: boolean }
  | { type: 'fillet'; radius: number }
  | { type: 'chamfer'; size: number; bit_angle?: 60 | 90 }
  | { type: 'engrave'; text: string; x?: number; y?: number; height?: number; depth?: number }
  | { type: 'pattern'; target: string; nx?: number; ny?: number; dx?: number; dy?: number }
  | { type: 'mirror'; target: string; axis?: 'x' | 'y' })

export interface Anchor { f: string; i?: number; p: string }
export interface Dimension { id: string; a: Anchor; b: Anchor; axis?: 'x' | 'y' | 'd'; value?: number | null; offset?: number }
export interface CadModel { version?: number; material?: string; features: Feature[]; dimensions?: Dimension[] }

export const chamferWidth = (size: number, bitAngle = 90) => size * Math.tan(((bitAngle / 2) * Math.PI) / 180)

/** Plain-language problems with a model's fields (what the Python model validators rejected). */
export function validateModel(m: CadModel): string[] {
  const e: string[] = []
  const ids = m.features.map(f => f.id)
  if (new Set(ids).size !== ids.length) e.push('Every feature needs a different id.')
  if (m.features.length > 200) e.push('A model can have at most 200 features.')
  for (const f of m.features) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(f.id)) e.push(`'${f.id}' is not a valid feature id.`)
    const shapes = (f as any).shapes as Shape[] | undefined
    if (shapes) {
      if (!shapes.length || shapes.length > 50) e.push(`'${f.name || f.type}' needs 1 to 50 shapes.`)
      for (const s of shapes) {
        if (s.shape === 'rect' && !(s.w > 0 && s.w <= 2000 && s.h > 0 && s.h <= 2000 && (s.r ?? 0) >= 0)) e.push('A rectangle needs a width and height between 0 and 2000 mm.')
        if ((s.shape === 'circle' || s.shape === 'polygon') && !(s.d > 0 && s.d <= 2000)) e.push('A circle or polygon needs a size between 0 and 2000 mm.')
        if (s.shape === 'polygon' && !((s.sides ?? 6) >= 3 && (s.sides ?? 6) <= 24)) e.push('A polygon needs 3 to 24 sides.')
        if (s.shape === 'poly' && !(s.points.length >= 3 && s.points.length <= 400)) e.push('A drawn shape needs 3 to 400 points.')
      }
    }
    if (f.type === 'extrude' && !(f.height > 0 && f.height <= 60)) e.push('An extrude height must be between 0 and 60 mm.')
    if (f.type === 'cut' && !(f.depth > 0 && f.depth <= 80)) e.push('A cut depth must be between 0 and 80 mm.')
    if (f.type === 'fillet' && !(f.radius > 0 && f.radius <= 100)) e.push('A fillet radius must be between 0 and 100 mm.')
    if (f.type === 'chamfer' && !(f.size > 0.2 && f.size <= 6)) e.push('A chamfer must be more than 0.2 and at most 6 mm.')
    if (f.type === 'chamfer' && f.bit_angle && ![60, 90].includes(f.bit_angle)) e.push('A chamfer bit is 60 or 90 degrees.')
    if (f.type === 'engrave') {
      if (!f.text || f.text.length > 40) e.push('Engraved text must be 1 to 40 characters.')
      if (f.height != null && !(f.height > 2 && f.height <= 300)) e.push('Text height must be more than 2 and at most 300 mm.')
      if (f.depth != null && !(f.depth > 0.1 && f.depth <= 20)) e.push('Engraving depth must be more than 0.1 and at most 20 mm.')
    }
  }
  return e
}

export function shapeRegion(s: Shape): Region {
  if (s.shape === 'rect') {
    const r = Math.min(s.r ?? 0, s.w / 2 - 0.01, s.h / 2 - 0.01)
    return roundedRect(s.x, s.y, s.w, s.h, r > 0 ? r : 0)
  }
  if (s.shape === 'circle') return disc(s.x, s.y, s.d)
  if (s.shape === 'polygon') return regularPolygon(s.x, s.y, s.sides ?? 6, s.d)
  return Region.fromRings([s.points])
}

/** Reflect across x=c (axis 'x': left<->right) or y=c (axis 'y'). */
export function mirrorShape(s: Shape, axis: 'x' | 'y', c: number): Shape {
  if (s.shape === 'poly') return { shape: 'poly', points: s.points.map(([x, y]) => (axis === 'x' ? [2 * c - x, y] : [x, 2 * c - y]) as Pt).reverse() }
  if (s.shape === 'polygon' && axis === 'x') {
    const R = s.d / 2, n = s.sides ?? 6
    const pts = Array.from({ length: n }, (_, k) => [s.x + R * Math.cos((2 * Math.PI * k) / n), s.y + R * Math.sin((2 * Math.PI * k) / n)] as Pt)
    return { shape: 'poly', points: pts.map(([x, y]) => [2 * c - x, y] as Pt).reverse() }
  }
  return axis === 'x' ? { ...s, x: 2 * c - s.x } : { ...s, y: 2 * c - s.y }
}
export function moveShape(s: Shape, dx: number, dy: number): Shape {
  if (s.shape === 'poly') return { shape: 'poly', points: s.points.map(([x, y]) => [x + dx, y + dy] as Pt) }
  return { ...s, x: s.x + dx, y: s.y + dy }
}

const active = (m: CadModel) => m.features.filter(f => !f.suppressed)

/** Shapes of every cut after applying patterns and mirrors that target it (keyed by the cut's id). */
export function expandCuts(m: CadModel): Record<string, Shape[]> {
  const feats = active(m)
  const body = Region.unionAll(feats.flatMap(f => (f.type === 'extrude' ? f.shapes.map(shapeRegion) : [])))
  const [bx0, by0, bx1, by1] = body.isEmpty ? [0, 0, 0, 0] : body.bounds
  const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2
  const out: Record<string, Shape[]> = {}
  for (const f of feats) if (f.type === 'cut') out[f.id] = [...f.shapes]
  for (const f of feats) {
    if ((f.type === 'pattern' || f.type === 'mirror') && !(f.target in out))
      throw new SpecError(`'${f.name || f.type}' points at a cut that doesn't exist (or is switched off).`)
    if (f.type === 'pattern') {
      const base = out[f.target]!
      const nx = f.nx ?? 2, ny = f.ny ?? 1, dx = f.dx ?? 20, dy = f.dy ?? 20
      const res: Shape[] = []
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (const s of base) res.push(moveShape(s, i * dx, j * dy))
      out[f.target] = res
    } else if (f.type === 'mirror') {
      const base = out[f.target]!
      const axis = f.axis ?? 'x'
      out[f.target] = [...base, ...base.map(s => mirrorShape(s, axis, axis === 'x' ? cx : cy))]
    }
  }
  return out
}

export interface Compiled extends Design { bbox: [number, number, number] }

export function compileModel(model: CadModel): Compiled {
  const feats = active(model)
  const extrudes = feats.filter(f => f.type === 'extrude') as Extract<Feature, { type: 'extrude' }>[]
  if (!extrudes.length) throw new SpecError('Start with a sketch and Extrude it to make the board shape.')
  const polys = extrudes.flatMap(f => f.shapes.map(shapeRegion))
  if (polys.some(p => p.isEmpty || p.area < 1)) throw new SpecError('One of the sketched shapes is too small or crosses itself.')
  const body = Region.unionAll(polys)
  const T = Math.max(...extrudes.map(f => f.height))
  const [minx, miny, maxx, maxy] = body.bounds
  const W = maxx - minx, L = maxy - miny
  if (W > MAX_PART_X || L > MAX_PART_Y)
    throw new SpecError(`That is too big for the machine: the largest part is ${fx(MAX_PART_X, 0)} x ${fx(MAX_PART_Y, 0)} mm (${fx(MAX_PART_X / MM, 1)} x ${fx(MAX_PART_Y / MM, 1)} in).`)
  if (T > maxThroughMm() + 1e-6) throw new SpecError(throughMsg())
  if (body.polygons().length > 1) throw new SpecError('The extruded shapes must touch or overlap to make one part. Move them together, or make them separate projects.')
  const notes: string[] = []
  let chamfer: Design['chamfer'] = null
  // the body: each extrude at its own height (a lower extrude leaves a lower step)
  const layers = extrudes.slice().sort((a, b) => b.height - a.height)
  let claimed = Region.empty()
  const base: { z: number; region: Region }[] = []
  for (const f of layers) {
    const r = Region.unionAll(f.shapes.map(shapeRegion)).difference(claimed)
    if (!r.isEmpty) base.push({ z: f.height, region: r })
    claimed = claimed.union(r)
  }
  const part = new Part(T, base)
  const cutShapes = expandCuts(model)
  const floors: [Region, number][] = []
  for (const f of feats) {
    if (f.type === 'cut') {
      const thru = !!f.through || f.depth >= T
      const depth = thru ? T + 0.2 : f.depth
      if (!thru && T - f.depth < 1.0) throw new SpecError(`'${f.name || 'Cut'}' would leave less than 1 mm of wood at the bottom. Make it shallower, or cut all the way through.`)
      for (const s of cutShapes[f.id]!) {
        const reg = shapeRegion(s)
        if (reg.intersection(body).area < 0.5) { notes.push(`Part of '${f.name || 'Cut'}' is outside the part and does nothing.`); continue }
        part.cut(reg, T - depth)
        if (!thru) floors.push([reg, depth])
      }
    } else if (f.type === 'fillet') part.fillet(f.radius)
    else if (f.type === 'chamfer') {
      if (chamfer) throw new SpecError('The part already has a chamfer. Change that one instead of adding another.')
      if (f.size > T - 1) throw new SpecError('The chamfer must leave at least 1 mm of straight edge below it. Make it smaller.')
      const w = chamferWidth(f.size, f.bit_angle ?? 90)
      if (2 * w > Math.min(W, L) - 2) throw new SpecError('That chamfer is wider than the part allows. Make it smaller.')
      chamfer = { size: f.size, bit_angle: f.bit_angle ?? 90, width: pyRound(w, 3) }
      part.chamfer = chamfer
    } else if (f.type === 'engrave') {
      const x = f.x ?? 0, y = f.y ?? 0, depth = f.depth ?? 1.5
      // engrave into the surface the text sits on: the board top, or the floor of a pocket drawn under it
      const sunk = Math.max(0, ...floors.filter(([poly]) => poly.containsPoint([x, y])).map(([, d]) => d))
      if (sunk + depth > T - 1) throw new SpecError('The engraving must leave at least 1 mm of wood underneath.')
      if (!hasFont()) throw new SpecError('The lettering font is still loading. Try again in a moment.')
      part.cut(textRegion(f.text, f.height ?? 20, x, y), T - sunk - depth)
    }
  }
  part.translate(-(minx + maxx) / 2, -(miny + maxy) / 2)
  const n = feats.length
  const summary = `CAD part, ${fx(W, 1)} x ${fx(L, 1)} mm (${fx(W / MM, 2)} x ${fx(L / MM, 2)} in), ${fx(T, 1)} mm (${fx(T / MM, 2)} in) thick, ${n} feature${n !== 1 ? 's' : ''}`
  const bbox: [number, number, number] = [pyRound(W, 3), pyRound(L, 3), pyRound(T, 3)]
  return { part, bbox, expected_bbox: null, summary, notes, chamfer, engrave_paths: [], vcarve_z: null }
}

/** A blank board to start from: 12 x 8 in, 3/4 in thick, rounded corners. */
export const starterModel = (): CadModel => ({ version: 1, material: 'hardwood', features: [{ id: 'f1', name: 'Board', type: 'extrude', shapes: [{ shape: 'rect', x: 0, y: 0, w: 304.8, h: 203.2, r: 12 }], height: 19.05 }], dimensions: [] })

/** Everything that changes the part itself (measurements don't). */
export const geometryKey = (m: CadModel) => JSON.stringify({ material: m.material ?? 'hardwood', features: m.features })

export { ringArea }
