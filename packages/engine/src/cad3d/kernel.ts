// Builds a Doc3D into solids with OpenCASCADE (through replicad), and turns them into meshes for the viewer and STEP/STL files.
// The replicad module is passed in after its WebAssembly kernel has been loaded (see initKernel), so the 22 MB kernel only
// loads when someone opens the 3D CAD tab.
import type * as Replicad from 'replicad'
import { Cad3DError, liveBodies, validateDoc, type Axis, type Connector, type Doc3D, type EdgeRef, type FaceRef, type Feature, type Place, type Vec3 } from './doc'
import { sketchChain, sketchProfiles, SketchError, type Loop, type Sketch } from './sketch'

type R = typeof Replicad
type Shape = any

let R_: R | null = null
/** Load the kernel once. `factory` is replicad-opencascadejs's default export; `wasmUrl` where its .wasm is served. */
export async function initKernel(replicad: R, factory: (o: any) => Promise<any>, wasmUrl: string): Promise<R> {
  if (R_) return R_
  const OC = await factory({ locateFile: () => wasmUrl })
  replicad.setOC(OC)
  R_ = replicad
  return replicad
}
const kernel = (): R => { if (!R_) throw new Cad3DError('The 3D kernel is still loading.'); return R_ }

const b64ToBytes = (b: string) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u }
/** OpenCASCADE errors come through as opaque objects: turn them into something a person can act on. */
function why(e: unknown, f: Feature): Cad3DError {
  if (e instanceof Cad3DError) return e
  if (e instanceof SketchError) return new Cad3DError(`'${f.name}': ${e.message}`)
  const m = e instanceof Error ? e.message : ''
  const hint = f.type === 'joint' ? 'Pick a flat face or a round edge on each part.' : f.type === 'boolean' || f.type === 'pocket' ? 'Check the bodies actually touch or overlap.' : f.type === 'import' ? 'The file may be damaged or not a solid.'
    : f.type === 'revolve' ? 'The outline must not cross the axis.'
    : f.type === 'shell' ? 'The wall may be as thick as (or thicker than) a rounded edge or a thin part — try a thinner wall, or shell before filleting.'
    : f.type === 'fillet' || f.type === 'chamfer' ? 'The size may be too big for the edges picked — try a smaller one.'
    : f.type === 'draft' ? 'Pick side faces (not the top or bottom), and keep the angle small.'
    : f.type === 'loft' ? 'Each sketch must be one closed outline, on a different level.'
    : f.type === 'sweep' ? 'The profile must be a closed outline at the start of the path, and the path must not turn tighter than the profile is wide.' : 'Check its sizes.'
  return new Cad3DError(`'${f.name}' could not be built. ${hint}${m && !/^\d+$/.test(m) ? ` (${m.slice(0, 120)})` : ''}`)
}

function place(s: Shape, p: Place): Shape {
  let out = s
  const [rx, ry, rz] = p.rot
  if (rx) out = out.rotate(rx, [0, 0, 0], [1, 0, 0])
  if (ry) out = out.rotate(ry, [0, 0, 0], [0, 1, 0])
  if (rz) out = out.rotate(rz, [0, 0, 0], [0, 0, 1])
  if (p.at.some(v => v !== 0)) out = out.translate(p.at)
  return out
}

/** Revolved profile about Z (for cones and tubes): points in (radius, height). */
function revolve(R: R, pts: [number, number][]): Shape {
  let d: any = R.draw(pts[0]!)
  for (const p of pts.slice(1)) d = d.lineTo(p)
  return d.close().sketchOnPlane('XZ').revolve([0, 0, 1])
}

// ------------------------------------------------------------------------------------------------ sketches
export interface PlaneBasis { o: [number, number, number]; x: [number, number, number]; y: [number, number, number]; z: [number, number, number] }
const v3 = (v: any): [number, number, number] => [v.x, v.y, v.z]
type SketchF = Extract<Feature, { type: 'sketch' }>
/** The sketch's plane as a replicad Plane, moved `extra` mm further along its normal. */
function planeOf(skf: SketchF, extra = 0): any {
  const R: any = kernel()
  const d = skf.offset + extra
  if (skf.plane === 'custom') { const b = skf.basis!; return new R.Plane(b.o.map((v, i) => v + b.z[i]! * d), b.x, b.z) }
  return R.makePlane(skf.plane, d)
}
export function planeBasis(skf: SketchF): PlaneBasis {
  const p = planeOf(skf)
  return { o: v3(p.origin), x: v3(p.xDir), y: v3(p.yDir), z: v3(p.zDir) }
}
const toWorld = (b: PlaneBasis, u: number, v: number): [number, number, number] => [0, 1, 2].map(i => b.o[i]! + u * b.x[i]! + v * b.y[i]!) as [number, number, number]

function loopDrawing(R: R, l: Loop): any {
  if (l.kind === 'circle') return R.drawCircle(l.r).translate(l.c[0], l.c[1])
  let pen: any = R.draw(l.segs[0]!.a)
  for (const sg of l.segs) pen = sg.kind === 'line' ? pen.lineTo(sg.b) : pen.threePointsArcTo(sg.b, sg.mid)
  return pen.close()
}
/** The sketch's closed outlines as one 2D drawing (outlines joined, holes cut). */
function sketchDrawing(R: R, sk: Sketch): any {
  const profiles = sketchProfiles(sk)
  let all: any = null
  for (const pr of profiles) {
    let d = loopDrawing(R, pr.outer)
    for (const h of pr.holes) d = d.cut(loopDrawing(R, h))
    all = all ? all.fuse(d) : d
  }
  return all
}
/** An open or closed chain of lines/arcs as a 2D drawing (for sweep paths). */
function chainDrawing(R: R, sk: Sketch): any {
  const { segs, closed } = sketchChain(sk)
  let pen: any = R.draw(segs[0]!.a)
  for (const sg of segs) pen = sg.kind === 'line' ? pen.lineTo(sg.b) : pen.threePointsArcTo(sg.b, sg.mid)
  return closed ? pen.close() : pen.done()
}

// ------------------------------------------------------------------------------------------------ picked edges and faces
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const diagOf = (sh: Shape) => { const [[a, b, c], [d, e, g]] = sh.boundingBox.bounds; return Math.hypot(d - a, e - b, g - c) }
export const edgeMid = (e: any): Vec3 => v3(e.pointAt(0.5))
/** A face's reference point (its centre of mass) and normal (at the middle of its surface, which works for curved faces too). */
export const faceInfo = (f: any): { p: Vec3; n: Vec3 } => {
  const p = v3(f.center)
  let n: Vec3 = [0, 0, 1]
  try { n = v3(f.normalAt()) } catch { try { n = v3(f.normalAt(f.center)) } catch { /* keep a default */ } }
  return { p, n }
}
/** The shape's edges nearest to each picked point (a pick that no longer matches anything is reported). */
function findEdges(sh: Shape, refs: EdgeRef[], what: string): any[] {
  const edges: any[] = sh.edges, tol = Math.max(0.02, diagOf(sh) * 0.01)
  return refs.map((r, i) => {
    let best: any = null, bd = Infinity
    for (const e of edges) { const d = dist3(edgeMid(e), r.p); if (d < bd) { bd = d; best = e } }
    if (!best || bd > tol) throw new Cad3DError(`${what}: picked edge ${i + 1} isn't there any more (the shape changed). Pick the edges again.`)
    return best
  })
}
function findFaces(sh: Shape, refs: FaceRef[], what: string): any[] {
  const faces: any[] = sh.faces, tol = Math.max(0.02, diagOf(sh) * 0.01)
  return refs.map((r, i) => {
    let best: any = null, bd = Infinity
    for (const f of faces) {
      const fi = faceInfo(f)
      const d = dist3(fi.p, r.p) + (fi.n[0] * r.n[0] + fi.n[1] * r.n[1] + fi.n[2] * r.n[2] < 0.9 ? 1e3 : 0)
      if (d < bd) { bd = d; best = f }
    }
    if (!best || bd > tol) throw new Cad3DError(`${what}: picked face ${i + 1} isn't there any more (the shape changed). Pick the faces again.`)
    return best
  })
}
const AXIS: Record<Axis, Vec3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }

/** Turn a tool built along +Z (from the origin) so +Z points along `d`, then move it to `at`. */
function orientZ(s: Shape, d: Vec3, at: Vec3): Shape {
  const L = Math.hypot(...d), n: Vec3 = [d[0] / L, d[1] / L, d[2] / L]
  const dot = n[2]
  let out = s
  if (dot < 1 - 1e-9) {
    let ax: Vec3 = [-n[1], n[0], 0]                  // z × n
    if (Math.hypot(...ax) < 1e-9) ax = [1, 0, 0]
    out = out.rotate((Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI, [0, 0, 0], ax)
  }
  return out.translate(at)
}

// ------------------------------------------------------------------------------------------------ assemblies
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const mul3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm3 = (a: Vec3): Vec3 => { const L = Math.hypot(...a) || 1; return mul3(a, 1 / L) }
/** Rotate point v about an axis through the origin (Rodrigues). */
const rot3 = (v: Vec3, axis: Vec3, deg: number): Vec3 => {
  const k = norm3(axis), t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t)
  return add3(add3(mul3(v, c), mul3(cross3(k, v), s)), mul3(k, dot3(k, v) * (1 - c)))
}
export interface Frame { o: Vec3; z: Vec3 }
/** Where a connector is and which way it points: a flat face's centre and normal, a round edge's centre and axis,
 *  or a straight edge's middle and direction. */
function frameOf(sh: Shape, c: Connector, what: string): Frame {
  if (c.n) { const f = findFaces(sh, [{ p: c.p, n: c.n }], what)[0]; const fi = faceInfo(f); return { o: fi.p, z: norm3(fi.n) } }
  const e = findEdges(sh, [{ p: c.p }], what)[0]
  const p0 = v3(e.pointAt(0)), p1 = v3(e.pointAt(1 / 3)), p2 = v3(e.pointAt(2 / 3))
  const u = sub3(p1, p0), v = sub3(p2, p0), w = cross3(u, v), w2 = dot3(w, w)
  if (w2 < 1e-12) return { o: v3(e.pointAt(0.5)), z: norm3(sub3(v3(e.pointAt(1)), p0)) }      // straight edge
  const centre = add3(p0, mul3(add3(mul3(cross3(v, w), dot3(u, u)), mul3(cross3(w, u), dot3(v, v))), 1 / (2 * w2)))
  // a circle's axis could point either way: point it away from the middle of the part, like a face's outward normal
  const [lo, hi] = sh.boundingBox.bounds as [Vec3, Vec3]
  let z = norm3(w)
  if (dot3(z, sub3(centre, mul3(add3(lo, hi), 0.5))) < 0) z = mul3(z, -1)
  return { o: centre, z }
}
/** Move the child so its connector meets the parent's: facing each other (or the same way if flipped), then slid
 *  `offset` along the shared axis and turned `angle` about it. */
function jointMove(child: Shape, C: Frame, P: Frame, f: { offset: number; angle: number; flip?: boolean }): Shape {
  const zt = f.flip ? P.z : mul3(P.z, -1)
  let s = child, oc = C.o
  const d = Math.max(-1, Math.min(1, dot3(C.z, zt)))
  if (d < 1 - 1e-9) {
    let ax = cross3(C.z, zt)
    if (Math.hypot(...ax) < 1e-9) ax = Math.abs(C.z[0]) < 0.9 ? cross3(C.z, [1, 0, 0]) : cross3(C.z, [0, 1, 0])
    const deg = (Math.acos(d) * 180) / Math.PI
    s = s.rotate(deg, [0, 0, 0], ax); oc = rot3(oc, ax, deg)
  }
  if (f.angle) { s = s.rotate(f.angle, [0, 0, 0], zt); oc = rot3(oc, zt, f.angle) }
  return s.translate(sub3(add3(P.o, mul3(P.z, f.offset)), oc))
}
/** Exploded view: every visible body moved out from the middle of the assembly. */
function explodeShapes(shapes: Map<string, Shape>, ids: string[], k: number) {
  if (!(k > 0) || ids.length < 2) return
  const box = (sh: Shape) => sh.boundingBox.bounds as [Vec3, Vec3]
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (const id of ids) { const [a, b] = box(shapes.get(id)); lo = lo.map((v, i) => Math.min(v, a[i]!)) as Vec3; hi = hi.map((v, i) => Math.max(v, b[i]!)) as Vec3 }
  const mid = mul3(add3(lo, hi), 0.5), size = Math.hypot(...sub3(hi, lo))
  ids.forEach((id, i) => {
    const [a, b] = box(shapes.get(id))
    let dir = sub3(mul3(add3(a, b), 0.5), mid)
    if (Math.hypot(...dir) < size * 1e-3) dir = [Math.cos(i * 2.4), Math.sin(i * 2.4), 0.5]      // a part right in the middle
    shapes.set(id, shapes.get(id).translate(mul3(norm3(dir), k * size * 0.6)))
  })
}

/** Every sketch line in 3D (construction included), for drawing the sketch in the 3D view. */
function sketchLines(sk: Sketch, b: PlaneBasis): { lines: Float32Array; construction: Float32Array } {
  const pts = new Map(sk.points.map(p => [p.id, p]))
  const L: number[] = [], C: number[] = []
  const seg = (out: number[], u0: number, v0: number, u1: number, v1: number) => out.push(...toWorld(b, u0, v0), ...toWorld(b, u1, v1))
  for (const g of sk.geoms) {
    const out = g.construction ? C : L
    if (g.kind === 'line') { const a = pts.get(g.p1)!, c = pts.get(g.p2)!; seg(out, a.x, a.y, c.x, c.y); continue }
    const c = pts.get(g.c)!
    let a0 = 0, a1 = 2 * Math.PI, r = 0
    if (g.kind === 'circle') r = g.r
    else {
      const st = pts.get(g.s)!, e = pts.get(g.e)!
      r = Math.hypot(st.x - c.x, st.y - c.y); a0 = Math.atan2(st.y - c.y, st.x - c.x); a1 = Math.atan2(e.y - c.y, e.x - c.x)
      while (a1 <= a0) a1 += 2 * Math.PI
    }
    const n = Math.max(8, Math.ceil(((a1 - a0) / (2 * Math.PI)) * 64))
    for (let i = 0; i < n; i++) { const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n; seg(out, c.x + r * Math.cos(t0), c.y + r * Math.sin(t0), c.x + r * Math.cos(t1), c.y + r * Math.sin(t1)) }
  }
  return { lines: Float32Array.from(L), construction: Float32Array.from(C) }
}

/** Imported shapes are kept between rebuilds (key = feature id + file size + scale) so editing other features stays quick. */
const importCache = new Map<string, Shape>()

async function makeFeatureShape(R: R, f: Feature): Promise<Shape> {
  if (f.type === 'primitive') {
    const p = f.prim
    let s: Shape
    if (p.kind === 'box') s = R.makeBox([0, 0, 0], p.size)
    else if (p.kind === 'cylinder') s = R.makeCylinder(p.r, p.h)
    else if (p.kind === 'sphere') s = R.makeSphere(p.r)
    else if (p.kind === 'cone') s = revolve(R, [[0, 0], [p.r1, 0], [p.r2, p.h], [0, p.h]].filter((q, i, a) => i === 0 || q[0] !== a[i - 1]![0] || q[1] !== a[i - 1]![1]) as [number, number][])
    else s = revolve(R, [[p.r - p.wall, 0], [p.r, 0], [p.r, p.h], [p.r - p.wall, p.h]])
    return place(s, f.place)
  }
  if (f.type === 'import') {
    const key = `${f.id}:${f.data.length}:${f.data.slice(0, 64)}:${f.scale ?? 1}`
    let s = importCache.get(key)
    if (!s) {
      const blob = new Blob([b64ToBytes(f.data)])
      s = f.format === 'step' ? await R.importSTEP(blob) : await R.importSTL(blob)
      if (f.scale && f.scale !== 1) s = s.scale(f.scale, [0, 0, 0])
      importCache.set(key, s)
    }
    return place(s.clone(), f.place)
  }
  throw new Cad3DError('Not a body feature.')
}

export interface BodyMesh {
  id: string; name: string; color: string | null
  vertices: Float32Array; normals: Float32Array; triangles: Uint32Array; edges: Float32Array
  /** which triangles (index offsets into `triangles`) and edge lines (float offsets into `edges`) belong to each face / edge, with the point used to pick it again */
  faces: { start: number; count: number; p: Vec3; n: Vec3 }[]; edgeList: { start: number; count: number; p: Vec3 }[]
  bbox: [number, number, number, number, number, number]; volume_mm3: number
}
export interface SketchWire { id: string; name: string; basis: PlaneBasis; lines: Float32Array; construction: Float32Array }
export interface BuildResult { bodies: BodyMesh[]; sketches: SketchWire[]; errors: { id: string; message: string }[]; ms: number }

/** Evaluate the feature list. A feature that fails is reported and skipped; the rest still builds. */
/** Documents of the parts placed as components, by project id. */
export type Refs = Record<string, Doc3D>
const componentCache = new Map<string, Shape>()
const hashStr = (t: string) => { let h = 2166136261; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0).toString(36) + t.length }

export async function buildShapes(doc: Doc3D, refs: Refs = {}, chain: string[] = []): Promise<{ shapes: Map<string, Shape>; errors: { id: string; message: string }[] }> {
  const R = kernel()
  validateDoc(doc)
  const shapes = new Map<string, Shape>()
  const errors: { id: string; message: string }[] = []
  const sketches = new Map<string, Extract<Feature, { type: 'sketch' }>>()
  const bboxDiag = (sh: Shape) => { const [[a, b, c], [d, e, g]] = sh.boundingBox.bounds; return Math.hypot(d - a, e - b, g - c) }
  for (const f of doc.features) {
    try {
      if (f.type === 'sketch') { sketches.set(f.id, f); continue }
      if (f.type === 'component') {
        const sub = refs[f.source]
        if (!sub) throw new Cad3DError(`'${f.name}': the part '${f.source_name}' couldn't be loaded (deleted, or not shared with you).`)
        if (chain.includes(f.source) || chain.length > 6) throw new Cad3DError(`'${f.name}': '${f.source_name}' contains this part, so it can't go inside it (a loop).`)
        const key = `${f.source}:${hashStr(JSON.stringify(sub.features))}`
        let whole = componentCache.get(key)
        if (!whole) {
          const built = await buildShapes({ ...sub, explode: 0 }, refs, [...chain, f.source])
          if (built.errors.length) throw new Cad3DError(`'${f.name}': '${f.source_name}' has a problem — ${built.errors[0]!.message}`)
          const subBy = new Map(sub.features.map(x => [x.id, x]))
          const parts = liveBodies(sub).filter(id => !subBy.get(id)!.hidden).map(id => built.shapes.get(id)).filter(Boolean)
          if (!parts.length) throw new Cad3DError(`'${f.name}': '${f.source_name}' is empty.`)
          whole = parts.length === 1 ? parts[0] : R.makeCompound(parts)
          componentCache.set(key, whole)
          if (componentCache.size > 60) componentCache.delete(componentCache.keys().next().value!)
        }
        shapes.set(f.id, place(whole.clone(), f.place))
        continue
      }
      if (f.type === 'joint') {
        const parent = shapes.get(f.parent), child = shapes.get(f.child)
        if (!parent || !child) throw new Cad3DError(`'${f.name}': one of its parts failed to build.`)
        if (!f.pc || !f.cc) throw new Cad3DError(`'${f.name}': pick a face or round edge on each part (click them in the 3D view).`)
        const P = frameOf(parent, f.pc, `'${f.name}' (first part)`), C = frameOf(child, f.cc, `'${f.name}' (second part)`)
        shapes.set(f.child, jointMove(child, C, P, f))
        continue
      }
      if (f.type === 'pad' || f.type === 'pocket' || f.type === 'revolve') {
        const skf = sketches.get(f.sketch)
        if (!skf) throw new Cad3DError(`'${f.name}': its sketch is missing.`)
        let drawing: any
        try { drawing = sketchDrawing(R, skf.sketch) } catch (e) { throw new Cad3DError(`'${f.name}' can't use '${skf.name}': ${(e as Error).message}`) }
        const target = f.type === 'pocket' || f.mode !== 'new' ? shapes.get(f.target!) : null
        if ((f.type === 'pocket' || f.mode !== 'new') && !target) throw new Cad3DError(`'${f.name}': the body it changes failed to build.`)
        let solid: Shape
        if (f.type === 'pad') {
          const start = f.symmetric ? -f.length / 2 : f.reversed ? -f.length : 0
          solid = drawing.sketchOnPlane(planeOf(skf, start)).extrude(f.length)
        } else if (f.type === 'pocket') {
          const d = f.through ? bboxDiag(target) * 2 + 10 : f.depth
          solid = drawing.sketchOnPlane(planeOf(skf, f.reversed ? 0 : -d)).extrude(d)
        } else {
          const b = planeBasis(skf)
          let origin = b.o, dir = f.axis === 'v' ? b.y : b.x
          if (f.axis !== 'h' && f.axis !== 'v') {
            const ln = skf.sketch.geoms.find(g => g.id === f.axis)
            if (!ln || ln.kind !== 'line') throw new Cad3DError(`'${f.name}': its axis line is missing from the sketch.`)
            const pts = new Map(skf.sketch.points.map(p => [p.id, p]))
            const p1 = pts.get(ln.p1)!, p2 = pts.get(ln.p2)!
            origin = toWorld(b, p1.x, p1.y)
            const q2 = toWorld(b, p2.x, p2.y)
            dir = [q2[0] - origin[0], q2[1] - origin[1], q2[2] - origin[2]]
          }
          solid = drawing.sketchOnPlane(planeOf(skf)).revolve(dir, { origin, angle: f.angle })
        }
        const mode = f.type === 'pocket' ? 'cut' : f.mode
        if (mode === 'new') shapes.set(f.id, solid)
        else shapes.set(f.target!, mode === 'join' ? target.fuse(solid) : target.cut(solid))
        continue
      }
      if (f.type === 'fillet' || f.type === 'chamfer' || f.type === 'shell' || f.type === 'draft' || f.type === 'hole' || f.type === 'linear_pattern' || f.type === 'polar_pattern' || f.type === 'mirror') {
        const target = shapes.get(f.target)
        if (!target) throw new Cad3DError(`'${f.name}': the body it changes failed to build.`)
        let out: Shape = target
        if (f.type === 'fillet' || f.type === 'chamfer') {
          if (!f.edges.length) throw new Cad3DError(`'${f.name}': pick the edges to ${f.type === 'fillet' ? 'round' : 'bevel'} (click them in the 3D view).`)
          const picked = findEdges(target, f.edges, `'${f.name}'`)
          const size = f.type === 'fillet' ? f.radius : f.distance
          const pick = (e: any) => (picked.some(p => p.isSame(e)) ? size : null)
          out = f.type === 'fillet' ? target.fillet(pick) : target.chamfer(pick)
        } else if (f.type === 'shell') {
          if (!f.faces.length) throw new Cad3DError(`'${f.name}': pick the face(s) to leave open (click them in the 3D view).`)
          const picked = findFaces(target, f.faces, `'${f.name}'`)
          out = target.shell(f.thickness, (ff: any) => ff.when(({ element }: any) => picked.some(p => p.isSame(element))))
        } else if (f.type === 'draft') {
          if (!f.faces.length) throw new Cad3DError(`'${f.name}': pick the faces to taper (click them in the 3D view).`)
          const picked = findFaces(target, f.faces, `'${f.name}'`)
          const oc: any = R.getOC()
          const ax = AXIS[f.pull].map(v => (f.reversed ? -v : v)) as Vec3
          const dir = new oc.gp_Dir(ax[0], ax[1], ax[2])
          const pln = new oc.gp_Pln(new oc.gp_Pnt(ax[0] * f.neutral * (f.reversed ? -1 : 1), ax[1] * f.neutral * (f.reversed ? -1 : 1), ax[2] * f.neutral * (f.reversed ? -1 : 1)), dir)
          const api = new oc.BRepOffsetAPI_DraftAngle(target.wrapped)
          for (const fc of picked) api.Add(fc.wrapped, dir, (f.angle * Math.PI) / 180, pln, true)
          api.Build(new oc.Message_ProgressRange())
          if (!api.IsDone()) throw new Cad3DError(`'${f.name}': the taper didn't work on those faces. Pick side faces (not the top or bottom).`)
          out = (R as any).cast(api.Shape())
        } else if (f.type === 'hole') {
          const skf = sketches.get(f.sketch)
          if (!skf) throw new Cad3DError(`'${f.name}': its sketch is missing.`)
          const b = planeBasis(skf)
          const pts = new Map(skf.sketch.points.map(p => [p.id, p]))
          const centres = skf.sketch.geoms.filter(g => g.kind === 'circle' && !g.construction).map(g => pts.get((g as { c: string }).c)!)
          if (!centres.length) throw new Cad3DError(`'${f.name}': draw a circle in '${skf.name}' where each hole goes (only its centre is used).`)
          const D = f.through ? diagOf(target) * 2 + 10 : f.depth, r = f.diameter / 2, e = 0.01
          const prof: [number, number][] = f.kind === 'counterbore' ? [[0, -e], [f.cb_diameter! / 2, -e], [f.cb_diameter! / 2, f.cb_depth!], [r, f.cb_depth!], [r, D], [0, D]]
            : f.kind === 'countersink' ? (() => { const R2 = f.cs_diameter! / 2, h = (R2 - r) / Math.tan(((f.cs_angle! / 2) * Math.PI) / 180); return [[0, -e], [R2, -e], [R2, 0], [r, h], [r, D], [0, D]] as [number, number][] })()
            : [[0, -e], [r, -e], [r, D], [0, D]]
          const into: Vec3 = [-b.z[0], -b.z[1], -b.z[2]]
          for (const c of centres) {
            const at = [0, 1, 2].map(i => b.o[i]! + c.x * b.x[i]! + c.y * b.y[i]!) as Vec3
            out = out.cut(orientZ(revolve(R, prof), into, at))
          }
        } else if (f.type === 'linear_pattern') {
          const L = Math.hypot(...f.dir), u = f.dir.map(v => v / L) as Vec3
          for (let k = 1; k < f.count; k++) out = out.fuse(target.clone().translate(u.map(v => v * f.spacing * k) as Vec3))
        } else if (f.type === 'polar_pattern') {
          const step = f.angle >= 360 ? 360 / f.count : f.angle / (f.count - 1)
          for (let k = 1; k < f.count; k++) out = out.fuse(target.clone().rotate(step * k, f.center, AXIS[f.axis]))
        } else {
          const origin: Vec3 = f.plane === 'XY' ? [0, 0, f.offset] : f.plane === 'XZ' ? [0, f.offset, 0] : [f.offset, 0, 0]
          out = out.fuse(target.clone().mirror(f.plane, origin))
        }
        shapes.set(f.target, out)
        continue
      }
      if (f.type === 'loft' || f.type === 'sweep') {
        const get = (id: string) => { const s2 = sketches.get(id); if (!s2) throw new Cad3DError(`'${f.name}': a sketch it uses is missing.`); return s2 }
        let solid: Shape
        if (f.type === 'loft') {
          const placed = f.sketches.map(id => { const s2 = get(id); return sketchDrawing(R, s2.sketch).sketchOnPlane(planeOf(s2)) })
          solid = placed[0].loftWith(placed.slice(1), { ruled: !!f.ruled })
        } else {
          const prof = get(f.profile), path = get(f.path)
          const pd = sketchDrawing(R, prof.sketch)
          solid = chainDrawing(R, path.sketch).sketchOnPlane(planeOf(path)).sweepSketch((plane: any, origin: any) => pd.sketchOnPlane(plane, origin))
        }
        if (f.mode === 'new') shapes.set(f.id, solid)
        else {
          const target = shapes.get(f.target!)
          if (!target) throw new Cad3DError(`'${f.name}': the body it changes failed to build.`)
          shapes.set(f.target!, f.mode === 'join' ? target.fuse(solid) : target.cut(solid))
        }
        continue
      }
      if (f.type === 'boolean') {
        const target = shapes.get(f.target)
        const tools = f.tools.map(t => shapes.get(t)).filter(Boolean)
        for (const t of f.tools) shapes.delete(t)
        if (!target || !tools.length) throw new Cad3DError(`'${f.name}' uses a body that failed to build.`)
        let s = target
        for (const t of tools) s = f.op === 'union' ? s.fuse(t) : f.op === 'cut' ? s.cut(t) : s.intersect(t)
        shapes.set(f.target, s)
      } else shapes.set(f.id, await makeFeatureShape(R, f))
    } catch (e) { errors.push({ id: f.id, message: why(e, f).message }) }
  }
  return { shapes, errors }
}

/** Sketches as 3D lines for the viewer. */
export function sketchWires(doc: Doc3D) {
  return doc.features.filter((f): f is Extract<Feature, { type: 'sketch' }> => f.type === 'sketch' && !f.hidden).map(f => {
    const b = planeBasis(f)
    return { id: f.id, name: f.name, basis: b, ...sketchLines(f.sketch, b) }
  })
}

export async function buildDoc(doc: Doc3D, quality: 'draft' | 'fine' = 'draft', refs: Refs = {}): Promise<BuildResult> {
  const t0 = Date.now()
  const R = kernel()
  const { shapes, errors } = await buildShapes(doc, refs)
  const byId = new Map(doc.features.map(f => [f.id, f]))
  explodeShapes(shapes, liveBodies(doc).filter(id => shapes.has(id) && !byId.get(id)!.hidden), doc.explode ?? 0)
  const bodies: BodyMesh[] = []
  for (const id of liveBodies(doc)) {
    const s = shapes.get(id)
    const f = byId.get(id)!
    if (!s || f.hidden) continue
    try {
      const tol = quality === 'fine' ? 0.02 : 0.1
      const m = s.mesh({ tolerance: tol, angularTolerance: quality === 'fine' ? 10 : 20 })
      const e = s.meshEdges({ tolerance: tol, angularTolerance: 20 })
      const [[x0, y0, z0], [x1, y1, z1]] = s.boundingBox.bounds
      let vol = 0
      try { vol = R.measureVolume(s) } catch { /* meshes from STL have no volume */ }
      const fById = new Map<number, any>(), eById = new Map<number, any>()
      for (const fc of s.faces) fById.set(fc.hashCode, fc)
      for (const ed of s.edges) eById.set(ed.hashCode, ed)
      const faces = m.faceGroups.map((g: any) => { const fc = fById.get(g.faceId); const fi = fc ? faceInfo(fc) : { p: [0, 0, 0] as Vec3, n: [0, 0, 1] as Vec3 }; return { start: g.start, count: g.count, ...fi } })
      const edgeList = e.edgeGroups.map((g: any) => { const ed = eById.get(g.edgeId); return { start: g.start, count: g.count, p: ed ? edgeMid(ed) : [0, 0, 0] as Vec3 } })
      bodies.push({ id, name: f.name, color: f.color ?? null, vertices: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), triangles: Uint32Array.from(m.triangles),
        edges: Float32Array.from(e.lines), faces, edgeList, bbox: [x0, y0, z0, x1, y1, z1], volume_mm3: Math.round(vol * 100) / 100 })
    } catch (e) { errors.push({ id, message: `'${f.name}' could not be shown (${e instanceof Error ? e.message : String((e as any)?.message ?? 'meshing failed')}).` }) }
  }
  let sketches: SketchWire[] = []
  try { sketches = sketchWires(doc) } catch { /* drawn next time */ }
  return { bodies, sketches, errors, ms: Date.now() - t0 }
}

/** STEP or STL of the chosen bodies (all visible ones by default). */
export async function exportDoc(doc: Doc3D, format: 'step' | 'stl', ids?: string[], refs: Refs = {}): Promise<Uint8Array> {
  const R = kernel()
  const { shapes, errors } = await buildShapes(doc, refs)
  if (errors.length) throw new Cad3DError(`Fix this first: ${errors[0]!.message}`)
  const byId = new Map(doc.features.map(f => [f.id, f]))
  const pick = (ids ?? liveBodies(doc).filter(id => !byId.get(id)!.hidden)).map(id => shapes.get(id)).filter(Boolean)
  if (!pick.length) throw new Cad3DError('There is nothing to export.')
  const s = pick.length === 1 ? pick[0] : R.makeCompound(pick)
  const blob: Blob = format === 'step' ? s.blobSTEP() : s.blobSTL({ binary: true, tolerance: 0.02, angularTolerance: 10 })
  return new Uint8Array(await blob.arrayBuffer())
}

// ------------------------------------------------------------------------------------------------ drawings
const CAMS: Record<'front' | 'top' | 'right' | 'iso', [Vec3, Vec3, Vec3]> = {
  // [direction from the part towards the viewer, the view's x axis, a unit offset for the camera position].
  // Path y then comes out pointing down the sheet, so the drawing code flips it (yDown).
  front: [[0, -1, 0], [1, 0, 0], [0, -1, 0]], top: [[0, 0, 1], [1, 0, 0], [0, 0, 1]], right: [[1, 0, 0], [0, 1, 0], [1, 0, 0]],
  iso: [[1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)], [1 / Math.SQRT2, 1 / Math.SQRT2, 0], [1, -1, 1]],
}
const flat = (p: any): string[] => (Array.isArray(p) ? p.flatMap(flat) : [p])
/** Hidden-line projections of the visible bodies (or the chosen ones) for a technical drawing. */
export async function projectDoc(doc: Doc3D, ids?: string[], refs: Refs = {}): Promise<import('./drawing').ViewPaths[]> {
  const R: any = kernel()
  const { shapes, errors } = await buildShapes(doc, refs)
  if (errors.length) throw new Cad3DError(`Fix this first: ${errors[0]!.message}`)
  const byId = new Map(doc.features.map(f => [f.id, f]))
  explodeShapes(shapes, liveBodies(doc).filter(id => shapes.has(id) && !byId.get(id)!.hidden), doc.explode ?? 0)
  const pick = (ids ?? liveBodies(doc).filter(id => !byId.get(id)!.hidden)).map(id => shapes.get(id)).filter(Boolean)
  if (!pick.length) throw new Cad3DError('There is nothing to draw.')
  const s = pick.length === 1 ? pick[0] : R.makeCompound(pick)
  const d = diagOf(s) * 4 + 100
  return (Object.keys(CAMS) as (keyof typeof CAMS)[]).map(name => {
    const [dir, x, off] = CAMS[name]
    const cam = new R.ProjectionCamera(off.map(v => v * d), dir, x)
    const { visible, hidden } = R.drawProjection(s, cam)
    return { name, visible: flat(visible.toSVGPaths()), hidden: flat(hidden.toSVGPaths()), yDown: true }
  })
}
