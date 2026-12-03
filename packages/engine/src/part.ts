// The 2.5D part model: a board outline whose top surface is a set of flat layers at different heights.
// It replaces the CadQuery solids of the Python engine. Everything a router can cut from the top is exactly representable:
// cuts lower the surface inside a region, fillets round vertical edges, and a chamfer bevels the top outside edge.
import type { Analysis, DesignMeta } from './cam/planner'
import { Region } from './geom'
import { EngineError, fx } from './util'

export class ValidationError extends EngineError { constructor(m: string) { super(m, 'ValidationError') } }

export interface Layer { z: number; region: Region } // top surface at height z (from the bottom) over `region`

export class Part {
  layers: Layer[]
  chamfer: { size: number; bit_angle: number; width: number } | null = null
  constructor(public thickness: number, base: Region | Layer[]) {
    this.layers = Array.isArray(base) ? base : [{ z: thickness, region: base }]
  }
  /** Everything the part covers seen from above (including through holes' surroundings, not the holes). */
  get footprint(): Region { return Region.unionAll(this.layers.filter(l => l.z > 1e-6).map(l => l.region)) }

  /** Remove material inside `region` down to height `floor` (<= 0: all the way through). */
  cut(region: Region, floor: number): this {
    const out: Layer[] = []
    const fz = Math.max(0, floor)
    let removed = Region.empty()
    for (const l of this.layers) {
      if (l.z <= fz + 1e-9) { out.push(l); continue }
      const inter = l.region.intersection(region)
      if (inter.isEmpty) { out.push(l); continue }
      const rest = l.region.difference(region)
      if (!rest.isEmpty) out.push({ z: l.z, region: rest })
      removed = removed.union(inter)
    }
    if (!removed.isEmpty && fz > 1e-9) out.push({ z: fz, region: removed })
    this.layers = mergeLayers(out)
    return this
  }

  /** Round every vertical edge with radius r (convex corners of the outline and pockets, and concave corners). */
  fillet(r: number): this {
    if (r <= 0) return this
    // outline: round convex and concave corners of the whole footprint
    const fp = this.footprint
    const rounded = fp.buffer(-r).buffer(r).buffer(r).buffer(-r)
    // each lower layer: its own corners rounded the same way, so pocket corners follow the fillet as CadQuery's would
    const top = Math.max(...this.layers.map(l => l.z))
    const out: Layer[] = []
    let claimed = Region.empty()
    const sorted = this.layers.slice().sort((a, b) => a.z - b.z)
    for (const l of sorted) {
      if (l.z >= top - 1e-9) continue
      const g = l.region.buffer(-r).buffer(r).buffer(r).buffer(-r).intersection(rounded).difference(claimed)
      if (!g.isEmpty) { out.push({ z: l.z, region: g }); claimed = claimed.union(g) }
    }
    const topRegion = rounded.difference(claimed)
    if (!topRegion.isEmpty) out.push({ z: top, region: topRegion })
    this.layers = mergeLayers(out)
    return this
  }

  translate(dx: number, dy: number): this {
    this.layers = this.layers.map(l => ({ z: l.z, region: l.region.translate(dx, dy) }))
    return this
  }
  map(f: (p: [number, number]) => [number, number]): this {
    this.layers = this.layers.map(l => ({ z: l.z, region: l.region.map(f) }))
    return this
  }
  get bounds(): [number, number, number, number] { return this.footprint.bounds }
  /** Height at a point (0 where nothing is left). */
  heightAt(x: number, y: number): number {
    for (const l of this.layers) if (l.region.containsPoint([x, y])) return l.z
    return 0
  }
}

function mergeLayers(ls: Layer[]): Layer[] {
  const by = new Map<number, Region[]>()
  for (const l of ls) {
    if (l.region.isEmpty) continue
    const k = Math.round(l.z * 1e4) / 1e4
    if (!by.has(k)) by.set(k, [])
    by.get(k)!.push(l.region)
  }
  return [...by.entries()].sort((a, b) => b[0] - a[0]).map(([z, rs]) => ({ z, region: rs.length === 1 ? rs[0]! : Region.unionAll(rs) }))
}

export interface FullAnalysis extends Analysis {
  bbox: [number, number, number, number, number, number]
  n_solids: number
  volume: number
}

/** The part seen from below and above: outline, through holes and the flat floors below the top. */
export function analyzePart(part: Part): FullAnalysis {
  const bottom = part.footprint
  const polys = bottom.polygons()
  const outline = Region.fromPolygons(polys.map(p => ({ outer: p.outer, holes: [] })))
  const holes = polys.flatMap(p => p.holes.map(h => Region.fromPolygon(h)))
  const top = Math.max(...part.layers.map(l => l.z), 0)
  const pockets: [number, Region][] = []
  for (const l of part.layers) {
    if (l.z >= top - 1e-3 || l.z <= 1e-6) continue
    for (const piece of l.region.parts()) pockets.push([Math.round(l.z * 1e4) / 1e4, piece])
  }
  pockets.sort((a, b) => b[0] - a[0])
  const [x0, y0, x1, y1] = bottom.bounds
  const volume = part.layers.reduce((s, l) => s + l.region.area * l.z, 0)
  return { thickness: top, outline, through_holes: holes, pockets, warnings: [], bbox: [x0, y0, 0, x1, y1, top], n_solids: polys.length, volume,
    circle_outline: false }
}

/** Raise ValidationError (plain language) if the part is not a sound, machinable, in-spec solid. */
export function validateAnalysis(a: FullAnalysis, expectedBBox: [number, number, number] | null | undefined, envelope: [number, number, number],
  stockMargin: number, tolMm = 0.3, tolRel = 0.01) {
  if (a.n_solids < 1 || a.volume <= 1e-6) throw new ValidationError('The shape has no volume (empty or not a closed solid).')
  if (a.n_solids > 1) throw new ValidationError(`The shape is made of ${a.n_solids} separate pieces; it must be one solid.`)
  const dx = a.bbox[3] - a.bbox[0], dy = a.bbox[4] - a.bbox[1], dz = a.bbox[5] - a.bbox[2]
  const [ex, ey, ez] = envelope
  if (dx + 2 * stockMargin > ex + 1e-6 || dy + 2 * stockMargin > ey + 1e-6)
    throw new ValidationError(`The part is ${fx(dx, 0)} x ${fx(dy, 0)} mm; with a ${fx(stockMargin, 0)} mm board margin it does not fit the ${fx(ex, 0)} x ${fx(ey, 0)} mm work area.`)
  if (dz > ez - 5) throw new ValidationError(`The part is ${fx(dz, 0)} mm tall but the machine can only cut about ${fx(ez - 5, 0)} mm deep.`)
  if (expectedBBox) {
    const names = ['width', 'length', 'thickness'], got = [dx, dy, dz]
    for (let i = 0; i < 3; i++) {
      const want = expectedBBox[i]!
      if (Math.abs(got[i]! - want) > Math.max(tolMm, tolRel * want))
        throw new ValidationError(`The model's ${names[i]} is ${fx(got[i]!, 2)} mm but the request was ${fx(want, 2)} mm.`)
    }
  }
  if (a.outline.isEmpty || a.outline.area < 1) throw new ValidationError("Could not find the part's flat bottom face to machine from.")
}

/** Plain-language warnings for engraving/pockets that run off (or very near) the edge of the part. */
export function checkFeaturesInside(a: FullAnalysis, margin = 1.0): string[] {
  const msgs: string[] = []
  const inner = a.outline.buffer(-margin)
  const grown = a.outline.buffer(0.01)
  for (const [, reg] of a.pockets) {
    if (!reg.within(grown)) msgs.push('Part of an engraving runs off the edge of the part.')
    else if (!inner.isEmpty && reg.difference(inner).area > 0.5 && reg.area < a.outline.area * 0.5) msgs.push('An engraving is very close to the edge of the part (under 1 mm).')
  }
  return msgs
}

/** What a template or the CAD workspace produces. */
export interface Design {
  part: Part
  expected_bbox: [number, number, number] | null
  summary: string
  engrave_paths: NonNullable<DesignMeta['engrave_paths']>
  vcarve_z: number | null
  notes: string[]
  chamfer: DesignMeta['chamfer']
}

export function designMeta(d: Design): DesignMeta {
  return { engrave_paths: d.engrave_paths, vcarve_z: d.vcarve_z, expected_bbox: d.expected_bbox, summary: d.summary, notes: d.notes, chamfer: d.chamfer }
}
