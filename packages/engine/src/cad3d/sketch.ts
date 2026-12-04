// Sketches for the 3D CAD: points, lines, circles and arcs with constraints, solved by FreeCAD's planegcs solver
// (passed in as a GcsWrapper so the engine has no hard dependency on its WebAssembly), and turned into closed profiles.

export interface SkPoint { id: string; x: number; y: number; fixed?: boolean }
export type SkGeom =
  | { id: string; kind: 'line'; p1: string; p2: string; construction?: boolean }
  | { id: string; kind: 'circle'; c: string; r: number; construction?: boolean }
  /** counter-clockwise from s to e around c */
  | { id: string; kind: 'arc'; c: string; s: string; e: string; construction?: boolean }
export type ConsType = 'coincident' | 'horizontal' | 'vertical' | 'parallel' | 'perpendicular' | 'tangent' | 'equal' | 'fix' | 'point_on' | 'midpoint'
  | 'symmetric' | 'distance' | 'distance_x' | 'distance_y' | 'radius' | 'diameter' | 'angle'
export interface SkCons { id: string; type: ConsType; refs: string[]; /** mm or degrees for dimensional constraints */ value?: number }
export interface Sketch { points: SkPoint[]; geoms: SkGeom[]; cons: SkCons[] }

/** The sketch origin: a fixed point every sketch has (id 'O'). */
export const ORIGIN = 'O'
export const emptySketch = (): Sketch => ({ points: [{ id: ORIGIN, x: 0, y: 0, fixed: true }], geoms: [], cons: [] })
export const DIMENSIONAL: ConsType[] = ['distance', 'distance_x', 'distance_y', 'radius', 'diameter', 'angle']

export class SketchError extends Error { constructor(m: string) { super(m); this.name = 'SketchError' } }

/** What a constraint can be applied to, in plain words (for the UI and for errors). */
export const CONS_HELP: Record<ConsType, string> = {
  coincident: 'two points', horizontal: 'a line, or two points', vertical: 'a line, or two points', parallel: 'two lines', perpendicular: 'two lines',
  tangent: 'a line and a circle/arc, or two circles/arcs', equal: 'two lines, or two circles/arcs', fix: 'a point', point_on: 'a point and a line, circle or arc',
  midpoint: 'a point and a line', symmetric: 'two points and a line', distance: 'a line, two points, or a point and a line', distance_x: 'two points, or a line',
  distance_y: 'two points, or a line', radius: 'a circle or arc', diameter: 'a circle or arc', angle: 'two lines',
}

type Kind = 'point' | 'line' | 'circle' | 'arc'
function kinds(s: Sketch) {
  const k = new Map<string, Kind>()
  for (const p of s.points) k.set(p.id, 'point')
  for (const g of s.geoms) k.set(g.id, g.kind)
  return k
}
const ptOf = (s: Sketch) => { const m = new Map(s.points.map(p => [p.id, p])); return (id: string) => { const p = m.get(id); if (!p) throw new SketchError('A sketch point is missing.'); return p } }

/** Check a constraint's references make sense (types and counts). Returns a plain-English problem, or null. */
export function consProblem(s: Sketch, c: SkCons): string | null {
  const k = kinds(s)
  const t = c.refs.map(r => k.get(r))
  if (t.some(x => !x)) return 'It refers to something that was deleted.'
  const is = (...want: (Kind | Kind[])[]) => want.length === t.length && want.every((w, i) => (Array.isArray(w) ? w.includes(t[i]!) : w === t[i]))
  const round: Kind[] = ['circle', 'arc']
  const ok: Record<ConsType, boolean> = {
    coincident: is('point', 'point'), horizontal: is('line') || is('point', 'point'), vertical: is('line') || is('point', 'point'),
    parallel: is('line', 'line'), perpendicular: is('line', 'line'), tangent: is('line', round) || is(round, 'line') || is(round, round),
    equal: is('line', 'line') || is(round, round), fix: is('point'), point_on: is('point', ['line', 'circle', 'arc']), midpoint: is('point', 'line'),
    symmetric: is('point', 'point', 'line'), distance: is('line') || is('point', 'point') || is('point', 'line'), distance_x: is('point', 'point') || is('line'),
    distance_y: is('point', 'point') || is('line'), radius: is(round), diameter: is(round), angle: is('line', 'line'),
  }
  if (!ok[c.type]) return `${c.type.replace('_', ' ')} needs ${CONS_HELP[c.type]}.`
  if (DIMENSIONAL.includes(c.type)) {
    if (typeof c.value !== 'number' || !Number.isFinite(c.value)) return 'It needs a value.'
    if (c.type === 'radius' || c.type === 'diameter' ? c.value <= 0 : c.type === 'distance' ? c.value < 0 : false) return 'The value must be more than 0.'
  }
  return null
}

export function validateSketch(s: Sketch): Sketch {
  if (!s || !Array.isArray(s.points) || !Array.isArray(s.geoms) || !Array.isArray(s.cons)) throw new SketchError('The sketch is damaged.')
  if (s.points.length + s.geoms.length + s.cons.length > 4000) throw new SketchError('A sketch can have up to 4000 items.')
  const ids = new Set<string>()
  for (const x of [...s.points, ...s.geoms, ...s.cons]) {
    if (typeof x.id !== 'string' || !/^[\w-]{1,40}$/.test(x.id) || ids.has(x.id)) throw new SketchError('Every sketch item needs its own id.')
    ids.add(x.id)
  }
  for (const p of s.points) if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 1e6 || Math.abs(p.y) > 1e6) throw new SketchError('A sketch point is out of range.')
  const pt = ptOf(s)
  for (const g of s.geoms) {
    if (g.kind === 'line') { pt(g.p1); pt(g.p2); if (g.p1 === g.p2) throw new SketchError('A line needs two different end points.') }
    else if (g.kind === 'circle') { pt(g.c); if (!(g.r > 0 && g.r < 1e6)) throw new SketchError('A circle needs a radius more than 0.') }
    else if (g.kind === 'arc') { pt(g.c); pt(g.s); pt(g.e) }
    else throw new SketchError('Unknown sketch shape.')
  }
  for (const c of s.cons) { const p = consProblem(s, c); if (p) throw new SketchError(`A constraint is wrong: ${p}`) }
  return s
}

// ------------------------------------------------------------------------------------------------ solving
/** The subset of planegcs's GcsWrapper we use. */
export interface Gcs {
  clear_data(): void
  push_primitives_and_params(p: any[]): void
  solve(alg?: number): number
  apply_solution(): void
  get_gcs_conflicting_constraints(): string[]
  get_gcs_redundant_constraints(): string[]
  sketch_index: { get_primitives(): any[] }
  gcs: { dof(): number }
}

const arcAngles = (c: SkPoint, s: SkPoint, e: SkPoint) => {
  const a0 = Math.atan2(s.y - c.y, s.x - c.x)
  let a1 = Math.atan2(e.y - c.y, e.x - c.x)
  while (a1 <= a0) a1 += 2 * Math.PI
  return [a0, a1] as const
}

/** planegcs primitives for a sketch. Constraint ids are kept so conflicts can be reported against them. */
export function toPrimitives(s: Sketch, drag?: { id: string; x: number; y: number }): any[] {
  const pt = ptOf(s)
  const k = kinds(s)
  const out: any[] = []
  const fixedByCons = new Set(s.cons.filter(c => c.type === 'fix').map(c => c.refs[0]))
  for (const p of s.points) out.push({ id: p.id, type: 'point', x: p.x, y: p.y, fixed: !!p.fixed || p.id === ORIGIN || fixedByCons.has(p.id) })
  for (const g of s.geoms) {
    if (g.kind === 'line') out.push({ id: g.id, type: 'line', p1_id: g.p1, p2_id: g.p2 })
    else if (g.kind === 'circle') out.push({ id: g.id, type: 'circle', c_id: g.c, radius: g.r })
    else {
      const c = pt(g.c), st = pt(g.s), e = pt(g.e)
      const [a0, a1] = arcAngles(c, st, e)
      out.push({ id: g.id, type: 'arc', c_id: g.c, start_id: g.s, end_id: g.e, radius: Math.hypot(st.x - c.x, st.y - c.y) || 1, start_angle: a0, end_angle: a1 })
      out.push({ id: `${g.id}__rules`, type: 'arc_rules', a_id: g.id })
    }
  }
  const geom = new Map(s.geoms.map(g => [g.id, g]))
  const ends = (lid: string) => { const g = geom.get(lid) as Extract<SkGeom, { kind: 'line' }>; return [g.p1, g.p2] as const }
  for (const c of s.cons) {
    const [a, b, d] = c.refs as [string, string, string]
    const ta = k.get(a), tb = k.get(b)
    const id = c.id
    const rad = (x: string) => (k.get(x) === 'arc' ? 'a' : 'c')
    switch (c.type) {
      case 'coincident': out.push({ id, type: 'p2p_coincident', p1_id: a, p2_id: b }); break
      case 'horizontal': out.push(ta === 'line' ? { id, type: 'horizontal_l', l_id: a } : { id, type: 'horizontal_pp', p1_id: a, p2_id: b }); break
      case 'vertical': out.push(ta === 'line' ? { id, type: 'vertical_l', l_id: a } : { id, type: 'vertical_pp', p1_id: a, p2_id: b }); break
      case 'parallel': out.push({ id, type: 'parallel', l1_id: a, l2_id: b }); break
      case 'perpendicular': out.push({ id, type: 'perpendicular_ll', l1_id: a, l2_id: b }); break
      case 'tangent':
        if (ta === 'line') out.push(tb === 'arc' ? { id, type: 'tangent_la', l_id: a, a_id: b } : { id, type: 'tangent_lc', l_id: a, c_id: b })
        else if (tb === 'line') out.push(ta === 'arc' ? { id, type: 'tangent_la', l_id: b, a_id: a } : { id, type: 'tangent_lc', l_id: b, c_id: a })
        else if (ta === 'circle' && tb === 'circle') out.push({ id, type: 'tangent_cc', c1_id: a, c2_id: b })
        else if (ta === 'arc' && tb === 'arc') out.push({ id, type: 'tangent_aa', a1_id: a, a2_id: b })
        else out.push(ta === 'circle' ? { id, type: 'tangent_ca', c_id: a, a_id: b } : { id, type: 'tangent_ca', c_id: b, a_id: a })
        break
      case 'equal':
        if (ta === 'line') out.push({ id, type: 'equal_length', l1_id: a, l2_id: b })
        else if (ta === 'circle' && tb === 'circle') out.push({ id, type: 'equal_radius_cc', c1_id: a, c2_id: b })
        else if (ta === 'arc' && tb === 'arc') out.push({ id, type: 'equal_radius_aa', a1_id: a, a2_id: b })
        else out.push(ta === 'circle' ? { id, type: 'equal_radius_ca', c1_id: a, a2_id: b } : { id, type: 'equal_radius_ca', c1_id: b, a2_id: a })
        break
      case 'fix': break   // the point is pushed as fixed
      case 'point_on':
        out.push(tb === 'line' ? { id, type: 'point_on_line_pl', p_id: a, l_id: b } : tb === 'arc' ? { id, type: 'point_on_arc', p_id: a, a_id: b } : { id, type: 'point_on_circle', p_id: a, c_id: b })
        break
      case 'midpoint': {
        const [p1, p2] = ends(b)
        out.push({ id, type: 'p2p_symmetric_ppp', p1_id: p1, p2_id: p2, p_id: a })
        break
      }
      case 'symmetric': out.push({ id, type: 'p2p_symmetric_ppl', p1_id: a, p2_id: b, l_id: d }); break
      case 'distance':
        if (ta === 'line') { const [p1, p2] = ends(a); out.push({ id, type: 'p2p_distance', p1_id: p1, p2_id: p2, distance: c.value }) }
        else if (tb === 'line') out.push({ id, type: 'p2l_distance', p_id: a, l_id: b, distance: c.value })
        else out.push({ id, type: 'p2p_distance', p1_id: a, p2_id: b, distance: c.value })
        break
      case 'distance_x': case 'distance_y': {
        const [p1, p2] = ta === 'line' ? ends(a) : [a, b]
        const prop = c.type === 'distance_x' ? 'x' : 'y'
        out.push({ id, type: 'difference', param1: { o_id: p1, prop }, param2: { o_id: p2, prop }, difference: c.value })
        break
      }
      case 'radius': out.push({ id, type: rad(a) === 'a' ? 'arc_radius' : 'circle_radius', [rad(a) === 'a' ? 'a_id' : 'c_id']: a, radius: c.value }); break
      case 'diameter': out.push({ id, type: rad(a) === 'a' ? 'arc_diameter' : 'circle_diameter', [rad(a) === 'a' ? 'a_id' : 'c_id']: a, diameter: c.value }); break
      case 'angle': out.push({ id, type: 'l2l_angle_ll', l1_id: a, l2_id: b, angle: ((c.value ?? 0) * Math.PI) / 180 }); break
    }
  }
  if (drag) {
    out.push({ id: '__drag_x', type: 'coordinate_x', p_id: drag.id, x: drag.x, temporary: true })
    out.push({ id: '__drag_y', type: 'coordinate_y', p_id: drag.id, y: drag.y, temporary: true })
  }
  return out
}

export interface SolveResult {
  sketch: Sketch
  ok: boolean
  /** degrees of freedom left: 0 = fully constrained */ dof: number
  conflicting: string[]; redundant: string[]
}

/** Solve: returns the sketch with points (and circle radii) moved to satisfy the constraints. */
export function solveSketch(g: Gcs, s: Sketch, drag?: { id: string; x: number; y: number }): SolveResult {
  g.clear_data()
  g.push_primitives_and_params(toPrimitives(s, drag))
  const status = g.solve()
  const conflicting = g.get_gcs_conflicting_constraints().filter(id => !id.startsWith('__'))
  const redundant = g.get_gcs_redundant_constraints().filter(id => !id.startsWith('__'))
  const ok = (status === 0 || status === 1) && !conflicting.length
  let dof = 0
  try { dof = g.gcs.dof() } catch { dof = -1 }
  if (!ok) return { sketch: s, ok, dof, conflicting, redundant }
  g.apply_solution()
  const prim = new Map(g.sketch_index.get_primitives().map((p: any) => [p.id, p]))
  const out: Sketch = {
    points: s.points.map(p => { const q = prim.get(p.id); return q ? { ...p, x: q.x, y: q.y } : p }),
    geoms: s.geoms.map(gm => (gm.kind === 'circle' ? { ...gm, r: prim.get(gm.id)?.radius ?? gm.r } : gm)),
    cons: s.cons,
  }
  return { sketch: out, ok, dof, conflicting, redundant }
}

// ------------------------------------------------------------------------------------------------ profiles
export type Seg = { kind: 'line'; a: [number, number]; b: [number, number] } | { kind: 'arc'; a: [number, number]; b: [number, number]; mid: [number, number]; c: [number, number]; r: number }
export type Loop = { kind: 'circle'; c: [number, number]; r: number } | { kind: 'path'; segs: Seg[] }
export interface Profile { outer: Loop; holes: Loop[] }

const q = (x: number, y: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)}`

/** Sample a loop as a polygon (for nesting tests). */
export function loopPolygon(l: Loop, n = 48): [number, number][] {
  if (l.kind === 'circle') return Array.from({ length: n }, (_, i) => [l.c[0] + l.r * Math.cos((2 * Math.PI * i) / n), l.c[1] + l.r * Math.sin((2 * Math.PI * i) / n)])
  const out: [number, number][] = []
  for (const s of l.segs) {
    if (s.kind === 'line') out.push(s.a)
    else {
      const a0 = Math.atan2(s.a[1] - s.c[1], s.a[0] - s.c[0]), am = Math.atan2(s.mid[1] - s.c[1], s.mid[0] - s.c[0]), a1 = Math.atan2(s.b[1] - s.c[1], s.b[0] - s.c[0])
      // go from a through mid to b
      let d1 = am - a0, d2 = a1 - am
      while (d1 > Math.PI) d1 -= 2 * Math.PI; while (d1 < -Math.PI) d1 += 2 * Math.PI
      while (d2 > Math.PI) d2 -= 2 * Math.PI; while (d2 < -Math.PI) d2 += 2 * Math.PI
      const sweep = d1 + d2, k = Math.max(4, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * n))
      for (let i = 0; i < k; i++) { const t = a0 + (sweep * i) / k; out.push([s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)]) }
    }
  }
  return out
}
const inside = (p: [number, number], poly: [number, number][]) => {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}
const area = (poly: [number, number][]) => poly.reduce((s, p, i) => { const q2 = poly[(i + 1) % poly.length]!; return s + p[0] * q2[1] - q2[0] * p[1] }, 0) / 2

/** Closed outlines of the sketch (construction geometry left out), nested into outer + holes. Throws if an outline is open. */
export function sketchProfiles(s: Sketch): Profile[] {
  const pt = ptOf(s)
  const loops: Loop[] = []
  const segs: Seg[] = []
  for (const g of s.geoms) {
    if (g.construction) continue
    if (g.kind === 'circle') { const c = pt(g.c); loops.push({ kind: 'circle', c: [c.x, c.y], r: g.r }); continue }
    if (g.kind === 'line') { const a = pt(g.p1), b = pt(g.p2); if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-6) segs.push({ kind: 'line', a: [a.x, a.y], b: [b.x, b.y] }); continue }
    const c = pt(g.c), a = pt(g.s), b = pt(g.e)
    const [a0, a1] = arcAngles(c, a, b)
    const r = Math.hypot(a.x - c.x, a.y - c.y), m = (a0 + a1) / 2
    segs.push({ kind: 'arc', a: [a.x, a.y], b: [c.x + r * Math.cos(a1), c.y + r * Math.sin(a1)], mid: [c.x + r * Math.cos(m), c.y + r * Math.sin(m)], c: [c.x, c.y], r })
  }
  // chain segments end to end
  const at = new Map<string, number[]>()
  segs.forEach((sg, i) => { for (const p of [sg.a, sg.b]) { const k = q(p[0], p[1]); at.set(k, [...(at.get(k) ?? []), i]) } })
  for (const [k, l] of at) if (l.length !== 2) {
    const [x, y] = k.split(',').map(v => +v / 1e4)
    throw new SketchError(l.length === 1 ? `The outline isn't closed: an end at (${x!.toFixed(2)}, ${y!.toFixed(2)}) doesn't connect to anything. Join it to another end, or make that line construction geometry.`
      : `${l.length} lines meet at (${x!.toFixed(2)}, ${y!.toFixed(2)}). Each corner of an outline must join exactly two lines.`)
  }
  const used = new Uint8Array(segs.length)
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue
    const chain: Seg[] = []
    let cur = i, from = segs[i]!.a
    for (;;) {
      used[cur] = 1
      let sg = segs[cur]!
      if (q(sg.a[0], sg.a[1]) !== q(from[0], from[1])) sg = sg.kind === 'line' ? { kind: 'line', a: sg.b, b: sg.a } : { ...sg, a: sg.b, b: sg.a }
      chain.push(sg)
      from = sg.b
      const next = (at.get(q(from[0], from[1])) ?? []).find(j => !used[j])
      if (next === undefined) break
      cur = next
    }
    loops.push({ kind: 'path', segs: chain })
  }
  if (!loops.length) throw new SketchError('The sketch has no closed outline to use. Draw a closed shape (or a circle).')
  // nesting by containment depth
  const polys = loops.map(l => loopPolygon(l))
  const sample = polys.map(p => p[0]!)
  const depth = loops.map((_, i) => polys.reduce((d, poly, j) => d + (i !== j && Math.abs(area(poly)) > Math.abs(area(polys[i]!)) && inside(sample[i]!, poly) ? 1 : 0), 0))
  const out: Profile[] = []
  loops.forEach((l, i) => {
    if (depth[i]! % 2) return
    const holes = loops.filter((_, j) => depth[j] === depth[i]! + 1 && inside(sample[j]!, polys[i]!))
    out.push({ outer: l, holes })
  })
  return out
}

/** The sketch's lines and arcs as one connected chain (open or closed), in order — for sweep paths. */
export function sketchChain(s: Sketch): { segs: Seg[]; closed: boolean } {
  const pt = ptOf(s)
  const segs: Seg[] = []
  for (const g of s.geoms) {
    if (g.construction || g.kind === 'circle') continue
    if (g.kind === 'line') { const a = pt(g.p1), b = pt(g.p2); segs.push({ kind: 'line', a: [a.x, a.y], b: [b.x, b.y] }); continue }
    const c = pt(g.c), a = pt(g.s), b = pt(g.e)
    const [a0, a1] = arcAngles(c, a, b)
    const r = Math.hypot(a.x - c.x, a.y - c.y), m = (a0 + a1) / 2
    segs.push({ kind: 'arc', a: [a.x, a.y], b: [c.x + r * Math.cos(a1), c.y + r * Math.sin(a1)], mid: [c.x + r * Math.cos(m), c.y + r * Math.sin(m)], c: [c.x, c.y], r })
  }
  if (!segs.length) throw new SketchError('The path sketch needs lines or arcs.')
  const at = new Map<string, number[]>()
  segs.forEach((sg, i) => { for (const p of [sg.a, sg.b]) { const k = q(p[0], p[1]); at.set(k, [...(at.get(k) ?? []), i]) } })
  const ends = [...at.entries()].filter(([, l]) => l.length === 1)
  if ([...at.values()].some(l => l.length > 2) || (ends.length !== 0 && ends.length !== 2)) throw new SketchError('The path must be one connected line (no branches or gaps).')
  const used = new Uint8Array(segs.length)
  let cur = ends.length ? ends[0]![1][0]! : 0
  let from = ends.length ? ends[0]![0].split(',').map(v => +v / 1e4) as [number, number] : segs[0]!.a
  const chain: Seg[] = []
  for (;;) {
    used[cur] = 1
    let sg = segs[cur]!
    if (q(sg.a[0], sg.a[1]) !== q(from[0], from[1])) sg = sg.kind === 'line' ? { kind: 'line', a: sg.b, b: sg.a } : { ...sg, a: sg.b, b: sg.a }
    chain.push(sg); from = sg.b
    const next = (at.get(q(from[0], from[1])) ?? []).find(j => !used[j])
    if (next === undefined) break
    cur = next
  }
  if (chain.length !== segs.length) throw new SketchError('The path must be one connected line (no separate pieces).')
  return { segs: chain, closed: ends.length === 0 }
}
