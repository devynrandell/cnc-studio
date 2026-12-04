// Parametric templates: Spec -> Part (+ CAM hints). Part centred on the X/Y origin, bottom at Z=0, top at Z=thickness.
import { Region, circleRing, type Pt, type Ring } from './geom'
import { Part, type Design } from './part'
import { fitTextHeight, hasFont, textRegion } from './text'
import { EngineError, fx, pyRound } from './util'

const MM = 25.4
export class SpecError extends EngineError { constructor(m: string) { super(m, 'SpecError') } }

export type ObjectType = 'coaster' | 'sign' | 'tray' | 'box' | 'bracket' | 'cutting_board' | 'cutout' | 'custom'
export interface SketchPath { points: Pt[]; closed: boolean }

/** The single source of truth for a part. All lengths in mm. */
export interface Spec {
  object_type: ObjectType
  title?: string | null
  relief?: Record<string, any> | null
  material?: string | null
  material_label?: string | null
  thickness_mm?: number | null
  shape?: string | null
  diameter_mm?: number | null
  width_mm?: number | null
  length_mm?: number | null
  corner_radius_mm?: number | null
  wall_mm?: number | null
  floor_mm?: number | null
  text?: string | null
  text_height_mm?: number | null
  text_depth_mm?: number | null
  text_style?: 'pocket' | 'vcarve'
  hanging_holes?: boolean | null
  hole_diameter_mm?: number | null
  arm_mm?: number | null
  sketch_mode?: 'cutout' | 'engrave' | 'pocket' | null
  sketch_paths?: SketchPath[]
  sketch_depth_mm?: number | null
  line_width_mm?: number | null
  juice_groove?: boolean | null
  groove_width_mm?: number | null
  groove_depth_mm?: number | null
  groove_inset_mm?: number | null
  description?: string | null
  custom_code?: string | null
  cad?: Record<string, any> | null
  provenance?: Record<string, string>
}
export const newSpec = (s: Partial<Spec> = {}): Spec => ({ object_type: 'coaster', text_style: 'pocket', sketch_paths: [], provenance: {}, ...s })
export const known = (s: Spec, f: keyof Spec) => { const v = s[f]; return !(v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) }
export function sizeSummaryMm(s: Spec): [number, number] {
  if (s.diameter_mm && (s.object_type === 'coaster' || (s.object_type === 'sign' && s.shape === 'round'))) return [s.diameter_mm, s.diameter_mm]
  return [s.width_mm || 0, s.length_mm || 0]
}

export interface ParamDef { name: string; label: string; unit: string; min: number | null; max: number | null; step: number; kind: 'number' | 'text' | 'choice' | 'bool'; choices: string[] | null }
const P = (name: string, label: string, o: Partial<ParamDef> = {}): ParamDef => ({ name, label, unit: 'mm', min: null, max: null, step: 1, kind: 'number', choices: null, ...o })

export interface Template {
  key: string; label: string; blurb: string
  defaults: Partial<Spec>
  params: ParamDef[]
  ask: string[]
  normalize: (s: Spec) => void
  build: (s: Spec) => Design
}

/** Largest part: the machine's work area minus the board margin on each side (follows the machine profile). */
export let MAX_PART_X = 580, MAX_PART_Y = 430, BOARD_MARGIN_MM = 15
let MAX_THROUGH_MM = 25.1
export const maxThroughMm = () => MAX_THROUGH_MM

export function throughMsg(): string {
  if (MAX_THROUGH_MM <= 0) return "No flat bit is marked 'in my rack' in the tool library, so nothing can be cut out. Turn one on under Tools."
  return `Your longest bit can only cut through about ${fx(MAX_THROUGH_MM, 1)} mm (${fx(MAX_THROUGH_MM / MM, 2)} in). ` +
    'For a thicker board add a longer bit to the tool library first.'
}
export const STANDARD_THICKNESS_CHIPS: [string, number][] = [['1/4 in (6 mm)', 6.35], ['1/2 in (12.7 mm)', 12.7], ['3/4 in (19 mm)', 19.05], ['1 in (25 mm)', 25.0], ['1-1/4 in (32 mm)', 31.75]]

function require(cond: unknown, msg: string): asserts cond { if (!cond) throw new SpecError(msg) }

function checkCommon(s: Spec) {
  const t = s.thickness_mm
  require(t != null && t >= 3 && t <= 50, 'The board thickness must be between 3 mm (1/8 in) and 50 mm (2 in).')
  if (s.text != null) require(s.text.trim().length <= 40, 'That text is too long - please keep it under 40 characters.')
  const d = s.text_depth_mm
  if (d != null) require(d >= 0.2 && d < (t || 0) - 1, 'The engraving must be at least 0.2 mm deep and leave at least 1 mm of wood underneath.')
}
function fitInEnvelope(w: number, l: number) {
  require(w <= MAX_PART_X && l <= MAX_PART_Y, `That is too big for the machine: the largest part is ${fx(MAX_PART_X, 0)} x ${fx(MAX_PART_Y, 0)} mm ` +
    `(${fx(MAX_PART_X / MM, 1)} x ${fx(MAX_PART_Y / MM, 1)} in) including a ${fx(BOARD_MARGIN_MM, 0)} mm board margin.`)
}

// ----------------------------------------------------------------------------- shape helpers
export function roundedRect(cx: number, cy: number, w: number, h: number, r: number): Region {
  const rect = Region.rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
  const rr = Math.min(r, w / 2 - 0.01, h / 2 - 0.01)
  return rr > 0.01 ? rect.buffer(-rr, 32).buffer(rr, 32) : rect
}
export const disc = (cx: number, cy: number, d: number) => Region.fromRings([circleRing(cx, cy, d / 2)])
/** CadQuery's polygon(n, diameter): circumscribed diameter, first vertex on +X. */
export function regularPolygon(cx: number, cy: number, n: number, d: number): Region {
  const R = d / 2
  return Region.fromRings([Array.from({ length: n }, (_, k) => [cx + R * Math.cos((2 * Math.PI * k) / n), cy + R * Math.sin((2 * Math.PI * k) / n)] as Pt)])
}

function cutText(part: Part, s: Spec, T: number, cx = 0, cy = 0) {
  const depth = s.text_depth_mm || 2.0
  if (!hasFont()) throw new SpecError('The lettering font is still loading. Try again in a moment.')
  part.cut(textRegion(s.text!, s.text_height_mm || 20, cx, cy), T - depth)
}

const design = (part: Part, d: Partial<Design>): Design => ({ part, expected_bbox: null, summary: '', engrave_paths: [], vcarve_z: null, notes: [], chamfer: null, ...d })

// ----------------------------------------------------------------------------- coaster
function normCoaster(s: Spec) {
  s.shape = s.shape || 'round'
  require(['round', 'square', 'hexagon'].includes(s.shape), 'A coaster can be round, square or hexagon.')
  if (s.shape === 'square') {
    const side = s.width_mm || s.diameter_mm
    s.width_mm = s.length_mm = side
    s.diameter_mm = side
    s.corner_radius_mm = s.corner_radius_mm == null ? 8 : s.corner_radius_mm
  } else {
    s.diameter_mm = s.diameter_mm || s.width_mm
    s.width_mm = s.length_mm = s.diameter_mm
  }
  require(s.diameter_mm, 'How big should the coaster be?')
  require(s.diameter_mm >= 40 && s.diameter_mm <= 400, 'A coaster should be between 40 mm (1.6 in) and 400 mm (16 in) across.')
  checkCommon(s)
  require(s.thickness_mm != null && s.thickness_mm <= 25, 'For a coaster please use a board up to 25 mm (1 in) thick.')
}
function buildCoaster(s: Spec): Design {
  const D = s.diameter_mm!, T = s.thickness_mm!
  let body: Region, bbox: [number, number, number], inner: number
  if (s.shape === 'round') { body = disc(0, 0, D); bbox = [D, D, T]; inner = D * 0.78 }
  else if (s.shape === 'square') { body = roundedRect(0, 0, D, D, s.corner_radius_mm || 8); bbox = [D, D, T]; inner = D * 0.8 }
  else { const circ = D / Math.cos(Math.PI / 6); body = regularPolygon(0, 0, 6, circ); bbox = [circ, D, T]; inner = D * 0.7 }
  const part = new Part(T, body)
  if (s.text) {
    s.text_depth_mm = s.text_depth_mm || Math.min(2.0, T / 3)
    s.text_height_mm = fitTextHeight(s.text, inner, inner * 0.6, s.text_height_mm || D * 0.42)
    cutText(part, s, T)
  }
  return design(part, { expected_bbox: bbox, summary: `${s.shape} coaster`, vcarve_z: s.text && s.text_style === 'vcarve' ? T - s.text_depth_mm! : null })
}

// ----------------------------------------------------------------------------- sign / name plate
function normSign(s: Spec) {
  s.shape = s.shape || 'rounded_rect'
  require(['rounded_rect', 'rect', 'round'].includes(s.shape), 'A sign can be a rectangle, a rounded rectangle or round.')
  if (s.shape === 'round') {
    s.diameter_mm = s.diameter_mm || s.width_mm
    require(s.diameter_mm, 'How big across should the round sign be?')
    s.width_mm = s.length_mm = s.diameter_mm
  }
  s.width_mm = s.width_mm || null
  require(s.width_mm, 'How wide should the sign be?')
  s.length_mm = s.length_mm || pyRound(Math.max(40, s.width_mm * 0.4), 1)
  s.corner_radius_mm = s.corner_radius_mm == null ? 10 : s.corner_radius_mm
  s.corner_radius_mm = Math.min(s.corner_radius_mm, Math.min(s.width_mm, s.length_mm) / 2 - 1)
  if (s.shape === 'rect' || s.shape === 'round') s.corner_radius_mm = 0
  require(s.width_mm >= 40, 'A sign should be at least 40 mm (1.6 in) wide.')
  fitInEnvelope(s.width_mm, s.length_mm)
  checkCommon(s)
  require(s.text || s.title === 'plate', 'What should the sign say?')
  if (s.hanging_holes) s.hole_diameter_mm = s.hole_diameter_mm || 6.35
}
function buildSign(s: Spec): Design {
  const W = s.width_mm!, L = s.length_mm!, T = s.thickness_mm!
  const rnd = s.shape === 'round'
  const part = new Part(T, rnd ? disc(0, 0, W) : roundedRect(0, 0, W, L, s.corner_radius_mm || 0))
  const margin = s.hanging_holes ? 14 : 8
  const holesW = s.hanging_holes ? 2 * (s.hole_diameter_mm || 6.35) + 16 : 0
  let availW = W - 2 * margin - holesW
  let availH = L - 2 * margin
  if (rnd) { availW = Math.min(availW, 0.8 * W - holesW); availH = 0.45 * W }
  s.text_depth_mm = s.text_depth_mm || Math.min(2.0, T / 3)
  if (s.text) {
    s.text_height_mm = fitTextHeight(s.text, availW, availH, s.text_height_mm || availH)
    cutText(part, s, T)
  }
  if (s.hanging_holes) {
    const hd = s.hole_diameter_mm!
    const x = W / 2 - 10 - hd / 2
    part.cut(disc(-x, 0, hd).union(disc(x, 0, hd)), -1)
  }
  return design(part, { expected_bbox: [W, L, T], summary: rnd ? 'round sign' : 'sign / name plate',
    vcarve_z: s.text && s.text_style === 'vcarve' ? T - s.text_depth_mm : null })
}

// ----------------------------------------------------------------------------- tray & box
function normPocketed(s: Spec, box: boolean) {
  const kind = box ? 'box' : 'tray'
  require(s.width_mm, `How wide should the ${kind} be?`)
  s.length_mm = s.length_mm || pyRound(s.width_mm * 0.7, 1)
  s.corner_radius_mm = s.corner_radius_mm == null ? 10 : s.corner_radius_mm
  s.wall_mm = s.wall_mm || (box ? 8 : 10)
  s.floor_mm = s.floor_mm || (box ? 6 : 5)
  require(s.width_mm >= 40 && s.length_mm >= 40, `A ${kind} should be at least 40 mm (1.6 in) each way.`)
  fitInEnvelope(s.width_mm, s.length_mm)
  if (box && s.thickness_mm != null)
    require(s.thickness_mm <= MAX_THROUGH_MM + 1e-6, `The deepest pocket your bits can cut is about ${fx(MAX_THROUGH_MM, 0)} mm. Use a thinner block for a box, or add a longer bit under Tools.`)
  else if (s.thickness_mm != null) require(s.thickness_mm <= MAX_THROUGH_MM + 1e-6, throughMsg())
  checkCommon(s)
  const t = s.thickness_mm!
  require(s.floor_mm + 3 <= t, `The board (${fx(t, 0)} mm) is too thin for a ${fx(s.floor_mm, 0)} mm floor plus a pocket.`)
  require(2 * s.wall_mm + 20 <= Math.min(s.width_mm, s.length_mm), 'The walls are too thick for that size.')
  if (box) require(t <= 25, 'The deepest pocket this bit can cut is about 25 mm (1 in). Use a board up to 25 mm thick for a box.')
  s.corner_radius_mm = Math.min(s.corner_radius_mm, Math.min(s.width_mm, s.length_mm) / 2 - 1)
}
function buildPocketed(s: Spec, box: boolean): Design {
  const W = s.width_mm!, L = s.length_mm!, T = s.thickness_mm!, wall = s.wall_mm!, floor = s.floor_mm!, R = s.corner_radius_mm!
  const innerR = Math.max(R - wall, 3.5)
  const part = new Part(T, roundedRect(0, 0, W, L, R))
  part.cut(roundedRect(0, 0, W - 2 * wall, L - 2 * wall, innerR), floor)
  return design(part, { expected_bbox: [W, L, T], summary: box ? 'open box carved from one block' : 'tray',
    notes: box ? ['A lid is not included - make one as a separate flat panel.'] : [] })
}

// ----------------------------------------------------------------------------- shelf bracket
function normBracket(s: Spec) {
  require(s.width_mm, 'How long should the horizontal arm of the bracket be?')
  s.length_mm = s.length_mm || pyRound(s.width_mm * 0.8, 1)
  require(s.width_mm >= 60 && s.length_mm >= 60, 'A bracket needs both arms at least 60 mm (2.4 in).')
  fitInEnvelope(s.width_mm, s.length_mm)
  checkCommon(s)
  s.arm_mm = s.arm_mm || pyRound(0.22 * Math.min(s.width_mm, s.length_mm), 1)
  if (s.hole_diameter_mm == null) s.hole_diameter_mm = (s.thickness_mm || 0) <= 15 ? 5.0 : 8.0
  s.corner_radius_mm = s.corner_radius_mm == null ? 5 : s.corner_radius_mm
  require(s.thickness_mm! <= 22, 'For a bracket please use a board up to 22 mm (7/8 in) thick.')
  require(s.hole_diameter_mm >= 3.2, 'Screw holes must be at least 3.2 mm (1/8 in): that is the smallest bit.')
}
export function bracketLayout(s: Spec) {
  const W = s.width_mm!, L = s.length_mm!, a = s.arm_mm!, hd = s.hole_diameter_mm!
  let holes: Pt[] = [[W * 0.8, a * 0.5 + 2], [W * 0.5, a * 0.5 + 2], [a * 0.5 + 2, L * 0.8], [a * 0.5 + 2, L * 0.5]]
  holes = holes.filter(([x, y]) => (x + hd) / W + (y + hd) / L < 0.98 && x - hd > 3 && y - hd > 3)
  let relief: [number, number, number] | null = null
  const r = 0.12 * Math.min(W, L)
  const cx = W / 3 + a * 0.15, cy = L / 3 + a * 0.15
  if (r >= 6 && (cx + r) / W + (cy + r) / L < 0.9) relief = [cx, cy, r]
  return { holes, relief }
}
function buildBracket(s: Spec): Design {
  const W = s.width_mm!, L = s.length_mm!, T = s.thickness_mm!, hd = s.hole_diameter_mm!
  const lay = bracketLayout(s)
  const part = new Part(T, Region.fromRings([[[0, 0], [W, 0], [0, L]]]))
  const rr = s.corner_radius_mm ? Math.min(s.corner_radius_mm, 0.4 * s.arm_mm!) : 0
  if (rr) part.fillet(rr)
  if (lay.holes.length) part.cut(Region.unionAll(lay.holes.map(([x, y]) => disc(x, y, hd))), -1)
  if (lay.relief) part.cut(disc(lay.relief[0], lay.relief[1], 2 * lay.relief[2]), -1)
  const b = part.bounds
  part.translate(-W / 2, -L / 2)
  return design(part, { expected_bbox: [b[2] - b[0], b[3] - b[1], T], summary: 'shelf bracket' })
}

// ----------------------------------------------------------------------------- cutting board
function normCuttingBoard(s: Spec) {
  require(s.width_mm, 'How long should the cutting board be?')
  s.length_mm = s.length_mm || pyRound(s.width_mm * 0.66, 1)
  if (s.length_mm > s.width_mm) [s.width_mm, s.length_mm] = [s.length_mm, s.width_mm]
  require(s.width_mm >= 120 && s.length_mm >= 100, 'A cutting board should be at least 120 x 100 mm (about 5 x 4 in).')
  fitInEnvelope(s.width_mm, s.length_mm)
  checkCommon(s)
  require(s.thickness_mm! >= 12, 'A cutting board should be at least 12 mm (1/2 in) thick.')
  require(s.thickness_mm! <= MAX_THROUGH_MM + 1e-6, throughMsg())
  s.corner_radius_mm = s.corner_radius_mm == null ? 15 : s.corner_radius_mm
  s.corner_radius_mm = Math.min(s.corner_radius_mm, Math.min(s.width_mm, s.length_mm) / 2 - 1)
  if (s.juice_groove) {
    s.groove_width_mm = s.groove_width_mm || 9.5
    s.groove_depth_mm = s.groove_depth_mm || Math.min(6.0, pyRound(s.thickness_mm! / 3, 1))
    s.groove_inset_mm = s.groove_inset_mm || 19.0
    require(s.groove_width_mm >= 6.5 && s.groove_width_mm <= 20, 'The juice groove should be between 6.5 mm (1/4 in) and 20 mm (3/4 in) wide.')
    require(s.groove_depth_mm >= 1 && s.groove_depth_mm <= s.thickness_mm! - 6, 'The groove must leave at least 6 mm (1/4 in) of wood underneath.')
    require(s.groove_inset_mm - s.groove_width_mm / 2 >= 6, 'The groove is too close to the edge.')
    require(2 * (s.groove_inset_mm + s.groove_width_mm) + 40 <= Math.min(s.width_mm, s.length_mm), 'The board is too small for a juice groove.')
  }
  if (s.text) s.text_depth_mm = s.text_depth_mm || 1.5
}
function buildCuttingBoard(s: Spec): Design {
  const W = s.width_mm!, L = s.length_mm!, T = s.thickness_mm!, R = s.corner_radius_mm!
  const part = new Part(T, roundedRect(0, 0, W, L, R))
  let innerW = W, innerL = L
  if (s.juice_groove) {
    const gw = s.groove_width_mm!, gd = s.groove_depth_mm!, gi = s.groove_inset_mm!
    const ow = W - 2 * (gi - gw / 2), ol = L - 2 * (gi - gw / 2)
    const iw = ow - 2 * gw, il = ol - 2 * gw
    const orr = Math.max(R - (gi - gw / 2), gw / 2 + 0.5)
    const irr = Math.max(orr - gw, 3.5)
    part.cut(roundedRect(0, 0, ow, ol, orr).difference(roundedRect(0, 0, iw, il, irr)), T - gd)
    innerW = iw; innerL = il
  }
  if (s.text) {
    s.text_height_mm = fitTextHeight(s.text, innerW * 0.7, innerL * 0.4, s.text_height_mm || innerL * 0.3)
    cutText(part, s, T)
  }
  return design(part, { expected_bbox: [W, L, T], summary: 'cutting board' + (s.juice_groove ? ' with juice groove' : ''),
    notes: ['Finish with food-safe mineral oil or board butter - not varnish.',
      'Use a closed-grain hardwood (maple, walnut, cherry); avoid soft or open-grain woods for a cutting surface.'] })
}

// ----------------------------------------------------------------------------- sketch cutout / engrave / pocket
/** [polygons (even-odd nesting), open polylines] from the spec's sketch paths. */
export function sketchGeometry(s: Spec): [Region, Ring[]] {
  const closed: Ring[] = [], lines: Ring[] = []
  for (const p of s.sketch_paths ?? []) {
    if (p.points.length < 2) continue
    if (p.closed && p.points.length >= 3) closed.push(p.points.map(q => [q[0], q[1]] as Pt))
    else lines.push(p.points.map(q => [q[0], q[1]] as Pt))
  }
  // each closed path is cleaned on its own (self-crossings), then they combine even-odd
  let region = Region.empty()
  for (const r of closed) {
    const g = Region.fromRings([r])
    if (g.area > 1e-3) region = region.union(g).difference(region.intersection(g))
  }
  return [region, lines]
}
function sketchBounds(s: Spec): [number, number, number, number] {
  const [polys, lines] = sketchGeometry(s)
  require(!polys.isEmpty || lines.length, "I couldn't find any drawing to work with - please draw a shape first.")
  let [x0, y0, x1, y1] = polys.isEmpty ? [Infinity, Infinity, -Infinity, -Infinity] : polys.bounds
  for (const l of lines) for (const [x, y] of l) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  return [x0, y0, x1, y1]
}
function normCutout(s: Spec) {
  s.sketch_mode = s.sketch_mode || 'cutout'
  const [minx, miny, maxx, maxy] = sketchBounds(s)
  const w = maxx - minx, l = maxy - miny
  require((w >= 10 && l >= 10) || s.sketch_mode === 'engrave', 'The drawing is too small - it should be at least 10 mm across.')
  checkCommon(s)
  if (s.sketch_mode === 'cutout') {
    const [polys] = sketchGeometry(s)
    require(!polys.isEmpty, 'To cut a shape out, the outline must be a closed loop. Try closing the shape.')
    s.width_mm = pyRound(w, 2); s.length_mm = pyRound(l, 2)
    fitInEnvelope(w, l)
  } else {
    s.width_mm = pyRound(w + 30, 2); s.length_mm = pyRound(l + 30, 2)
    fitInEnvelope(s.width_mm, s.length_mm)
    s.sketch_depth_mm = s.sketch_depth_mm || 1.5
    require(s.sketch_depth_mm >= 0.2 && s.sketch_depth_mm < s.thickness_mm! - 1, 'The carving depth must leave at least 1 mm of wood underneath.')
    s.line_width_mm = s.line_width_mm || 1.8
  }
}
function buildCutout(s: Spec): Design {
  const [minx, miny, maxx, maxy] = sketchBounds(s)
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2
  const [polys0, lines0] = sketchGeometry(s)
  const polys = polys0.translate(-cx, -cy)
  const lines = lines0.map(l => l.map(([x, y]) => [x - cx, y - cy] as Pt))
  const T = s.thickness_mm!
  if (s.sketch_mode === 'cutout') {
    // biggest polygon is the outline; others inside it become holes, others outside are ignored
    const pieces = polys.polygons().slice().sort((a, b) => Math.abs(area(b.outer)) - Math.abs(area(a.outer)))
    const outer = pieces[0]!
    const outerR = Region.fromPolygon(outer.outer)
    const part = new Part(T, outerR)
    const holes = outer.holes.map(h => Region.fromPolygon(h))
    for (const p of pieces.slice(1)) { const r = Region.fromPolygon(p.outer, p.holes); if (r.within(outerR)) holes.push(Region.fromPolygon(p.outer)) }
    if (holes.length) part.cut(Region.unionAll(holes), -1)
    const b = outerR.bounds
    return design(part, { expected_bbox: [b[2] - b[0], b[3] - b[1], T], summary: 'cut-out shape' })
  }
  const W = s.width_mm!, L = s.length_mm!, depth = s.sketch_depth_mm!
  const part = new Part(T, roundedRect(0, 0, W, L, 6))
  const paths: Design['engrave_paths'] = []
  let cutRegion: Region
  if (s.sketch_mode === 'pocket') cutRegion = polys
  else {
    for (const ln of lines) paths.push({ points: ln, closed: false, depth })
    for (const p of polys.polygons()) for (const ring of [p.outer, ...p.holes]) paths.push({ points: ring, closed: true, depth })
    cutRegion = Region.unionAll(paths.map(pa => Region.strokes([pa.closed ? [...pa.points, pa.points[0]!] : pa.points], s.line_width_mm! / 2, 4).simplify(0.02)))
  }
  part.cut(cutRegion, T - depth)
  return design(part, { expected_bbox: [W, L, T], engrave_paths: paths, summary: paths.length ? 'engraved drawing' : 'carved drawing' })
}
const area = (r: Ring) => { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i]!, q = r[(i + 1) % r.length]!; a += p[0] * q[1] - q[0] * p[1] } return a / 2 }

// ----------------------------------------------------------------------------- registry
export const TEMPLATES: Record<string, Template> = {
  coaster: { key: 'coaster', label: 'Coaster', blurb: 'Round, square or hexagon coaster with your initials engraved.',
    defaults: { shape: 'round', thickness_mm: 19.05, diameter_mm: 101.6, text_depth_mm: 2.0, text_style: 'pocket' },
    params: [P('diameter_mm', 'Size across', { min: 40, max: 400, step: 1 }), P('thickness_mm', 'Thickness', { min: 3, max: 25, step: 0.5 }),
      P('text', 'Initials / text', { unit: '', kind: 'text' }), P('text_depth_mm', 'Engraving depth', { min: 0.5, max: 8, step: 0.5 }),
      P('shape', 'Shape', { unit: '', kind: 'choice', choices: ['round', 'square', 'hexagon'] })],
    ask: ['text', 'material', 'thickness_mm'], normalize: normCoaster, build: buildCoaster },
  sign: { key: 'sign', label: 'Sign / name plate', blurb: 'A name plate or door sign with engraved lettering.',
    defaults: { width_mm: 250, length_mm: 90, thickness_mm: 12.7, hanging_holes: false, text_depth_mm: 2.0 },
    params: [P('width_mm', 'Width', { min: 40, max: 580, step: 5 }), P('length_mm', 'Height', { min: 30, max: 430, step: 5 }),
      P('thickness_mm', 'Thickness', { min: 3, max: 50, step: 0.5 }), P('text', 'Text', { unit: '', kind: 'text' }),
      P('hanging_holes', 'Hanging holes', { unit: '', kind: 'bool' }), P('text_depth_mm', 'Engraving depth', { min: 0.5, max: 8, step: 0.5 }),
      P('shape', 'Shape', { unit: '', kind: 'choice', choices: ['rounded_rect', 'rect', 'round'] })],
    ask: ['text', 'material', 'thickness_mm'], normalize: normSign, build: buildSign },
  tray: { key: 'tray', label: 'Tray', blurb: 'A shallow tray carved from one board.',
    defaults: { width_mm: 250, length_mm: 180, thickness_mm: 19.05, wall_mm: 10, floor_mm: 5 },
    params: [P('width_mm', 'Width', { min: 40, max: 580, step: 5 }), P('length_mm', 'Length', { min: 40, max: 430, step: 5 }),
      P('thickness_mm', 'Board thickness', { min: 8, max: 50, step: 0.5 }), P('wall_mm', 'Wall', { min: 4, max: 40, step: 1 }),
      P('floor_mm', 'Floor', { min: 3, max: 30, step: 1 })],
    ask: ['material', 'thickness_mm'], normalize: s => normPocketed(s, false), build: s => buildPocketed(s, false) },
  box: { key: 'box', label: 'Box', blurb: 'An open box carved from a block (up to 1 in tall).',
    defaults: { width_mm: 120, length_mm: 80, thickness_mm: 25, wall_mm: 8, floor_mm: 6 },
    params: [P('width_mm', 'Width', { min: 40, max: 580, step: 5 }), P('length_mm', 'Length', { min: 40, max: 430, step: 5 }),
      P('thickness_mm', 'Height', { min: 10, max: 25, step: 0.5 }), P('wall_mm', 'Wall', { min: 4, max: 40, step: 1 }),
      P('floor_mm', 'Floor', { min: 3, max: 30, step: 1 })],
    ask: ['material', 'thickness_mm'], normalize: s => normPocketed(s, true), build: s => buildPocketed(s, true) },
  bracket: { key: 'bracket', label: 'Shelf bracket', blurb: 'A triangular shelf bracket with screw holes.',
    defaults: { width_mm: 200, length_mm: 160, thickness_mm: 12.7 },
    params: [P('width_mm', 'Shelf arm', { min: 60, max: 580, step: 5 }), P('length_mm', 'Wall arm', { min: 60, max: 430, step: 5 }),
      P('thickness_mm', 'Thickness', { min: 6, max: 22, step: 0.5 }), P('hole_diameter_mm', 'Screw hole', { min: 3.2, max: 12, step: 0.1 })],
    ask: ['material', 'thickness_mm'], normalize: normBracket, build: buildBracket },
  cutting_board: { key: 'cutting_board', label: 'Cutting board', blurb: 'A cutting or serving board with rounded corners and an optional juice groove.',
    defaults: { width_mm: 304.8, length_mm: 203.2, thickness_mm: 19.05, juice_groove: null, material: 'hardwood', material_label: 'maple' },
    params: [P('width_mm', 'Length', { min: 120, max: 580, step: 5 }), P('length_mm', 'Width', { min: 100, max: 430, step: 5 }),
      P('thickness_mm', 'Thickness', { min: 12, max: 25, step: 0.5 }), P('juice_groove', 'Juice groove', { unit: '', kind: 'bool' }),
      P('text', 'Engraved name (optional)', { unit: '', kind: 'text' })],
    ask: ['juice_groove', 'thickness_mm'], normalize: normCuttingBoard, build: buildCuttingBoard },
  cutout: { key: 'cutout', label: 'Drawing', blurb: 'Cut out, engrave or carve a shape you drew or traced.',
    defaults: { thickness_mm: 12.7, sketch_mode: 'cutout' },
    params: [P('thickness_mm', 'Thickness', { min: 3, max: 25, step: 0.5 }), P('sketch_depth_mm', 'Carving depth', { min: 0.5, max: 10, step: 0.5 })],
    ask: ['material', 'thickness_mm'], normalize: normCutout, build: buildCutout },
}

export const CHIPS: Record<string, { label: string; value: any }[]> = {
  material: [{ label: 'Pine', value: 'pine' }, { label: 'Walnut / hardwood', value: 'hardwood' }, { label: 'Plywood', value: 'plywood' },
    { label: 'MDF', value: 'mdf' }, { label: 'Acrylic', value: 'acrylic' }],
  thickness_mm: STANDARD_THICKNESS_CHIPS.map(([label, value]) => ({ label, value })),
}

export function getTemplate(objectType: string): Template {
  const t = TEMPLATES[objectType]
  if (!t) throw new SpecError(`I don't have a template for '${objectType}' yet.`)
  return t
}

/** Fill defaults from the template and validate. Throws SpecError with a plain-language message. */
export function prepareSpec(spec: Spec, applyDefaults = true): Spec {
  const t = getTemplate(spec.object_type)
  const s: Spec = structuredClone(spec)
  s.provenance = s.provenance ?? {}
  if (applyDefaults) {
    for (const [k, v] of Object.entries(t.defaults)) {
      const cur = (s as any)[k]
      if (cur === null || cur === undefined || cur === '' || (Array.isArray(cur) && !cur.length)) {
        (s as any)[k] = v
        if (!(k in s.provenance)) s.provenance[k] = 'default'
      }
    }
  }
  t.normalize(s)
  return s
}

export function buildDesign(spec: Spec): Design & { spec: Spec } {
  const s = prepareSpec(spec)
  return { ...getTemplate(s.object_type).build(s), spec: s }
}

/** Follow the machine's work area: the largest part and the templates' size sliders. */
export function setMachineLimits(travel: [number, number, number] | number[], marginMm: number) {
  BOARD_MARGIN_MM = marginMm
  MAX_PART_X = Math.max(50, Math.round((travel[0]! - 2 * marginMm) * 10) / 10)
  MAX_PART_Y = Math.max(50, Math.round((travel[1]! - 2 * marginMm) * 10) / 10)
  for (const t of Object.values(TEMPLATES)) for (const pd of t.params) {
    if (pd.name === 'width_mm') pd.max = MAX_PART_X
    else if (pd.name === 'length_mm') pd.max = MAX_PART_Y
    else if (pd.name === 'diameter_mm') pd.max = Math.min(400, MAX_PART_X, MAX_PART_Y)
  }
}

/** The cut-out templates' thickness limits follow the longest bit in the rack. */
export function setMaxThrough(mm: number) {
  MAX_THROUGH_MM = Math.max(0, mm)
  const cap = pyRound(MAX_THROUGH_MM, 1)
  for (const key of ['cutting_board', 'box', 'tray', 'sign']) for (const pd of TEMPLATES[key]!.params) if (pd.name === 'thickness_mm') pd.max = cap > 0 ? Math.min(50, cap) : pd.max
}
