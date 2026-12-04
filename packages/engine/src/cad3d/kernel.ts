// Builds a Doc3D into solids with OpenCASCADE (through replicad), and turns them into meshes for the viewer and STEP/STL files.
// The replicad module is passed in after its WebAssembly kernel has been loaded (see initKernel), so the 22 MB kernel only
// loads when someone opens the 3D CAD tab.
import type * as Replicad from 'replicad'
import { Cad3DError, liveBodies, validateDoc, type Doc3D, type Feature, type Place, type SketchPlane } from './doc'
import { sketchProfiles, SketchError, type Loop, type Sketch } from './sketch'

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
  const hint = f.type === 'boolean' || f.type === 'pocket' ? 'Check the bodies actually touch or overlap.' : f.type === 'import' ? 'The file may be damaged or not a solid.'
    : f.type === 'revolve' ? 'The outline must not cross the axis.' : 'Check its sizes.'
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
export function planeBasis(name: SketchPlane, offset: number): PlaneBasis {
  const p: any = kernel().makePlane(name, offset)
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
    return place(s, f.place)
  }
  throw new Cad3DError('Not a body feature.')
}

export interface BodyMesh {
  id: string; name: string; color: string | null
  vertices: Float32Array; normals: Float32Array; triangles: Uint32Array; edges: Float32Array
  bbox: [number, number, number, number, number, number]; volume_mm3: number
}
export interface SketchWire { id: string; name: string; basis: PlaneBasis; lines: Float32Array; construction: Float32Array }
export interface BuildResult { bodies: BodyMesh[]; sketches: SketchWire[]; errors: { id: string; message: string }[]; ms: number }

/** Evaluate the feature list. A feature that fails is reported and skipped; the rest still builds. */
export async function buildShapes(doc: Doc3D): Promise<{ shapes: Map<string, Shape>; errors: { id: string; message: string }[] }> {
  const R = kernel()
  validateDoc(doc)
  const shapes = new Map<string, Shape>()
  const errors: { id: string; message: string }[] = []
  const sketches = new Map<string, Extract<Feature, { type: 'sketch' }>>()
  const bboxDiag = (sh: Shape) => { const [[a, b, c], [d, e, g]] = sh.boundingBox.bounds; return Math.hypot(d - a, e - b, g - c) }
  for (const f of doc.features) {
    try {
      if (f.type === 'sketch') { sketches.set(f.id, f); continue }
      if (f.type === 'pad' || f.type === 'pocket' || f.type === 'revolve') {
        const skf = sketches.get(f.sketch)
        if (!skf) throw new Cad3DError(`'${f.name}': its sketch is missing.`)
        let drawing: any
        try { drawing = sketchDrawing(R, skf.sketch) } catch (e) { throw new Cad3DError(`'${f.name}' can't use '${skf.name}': ${(e as Error).message}`) }
        const target = f.type === 'pocket' || f.mode !== 'new' ? shapes.get(f.target!) : null
        if ((f.type === 'pocket' || f.mode !== 'new') && !target) throw new Cad3DError(`'${f.name}': the body it changes failed to build.`)
        let solid: Shape
        if (f.type === 'pad') {
          const start = skf.offset + (f.symmetric ? -f.length / 2 : f.reversed ? -f.length : 0)
          solid = drawing.sketchOnPlane(skf.plane, start).extrude(f.length)
        } else if (f.type === 'pocket') {
          const d = f.through ? bboxDiag(target) * 2 + 10 : f.depth
          solid = drawing.sketchOnPlane(skf.plane, skf.offset + (f.reversed ? 0 : -d)).extrude(d)
        } else {
          const b = planeBasis(skf.plane, skf.offset)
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
          solid = drawing.sketchOnPlane(skf.plane, skf.offset).revolve(dir, { origin, angle: f.angle })
        }
        const mode = f.type === 'pocket' ? 'cut' : f.mode
        if (mode === 'new') shapes.set(f.id, solid)
        else shapes.set(f.target!, mode === 'join' ? target.fuse(solid) : target.cut(solid))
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
    const b = planeBasis(f.plane, f.offset)
    return { id: f.id, name: f.name, basis: b, ...sketchLines(f.sketch, b) }
  })
}

export async function buildDoc(doc: Doc3D, quality: 'draft' | 'fine' = 'draft'): Promise<BuildResult> {
  const t0 = Date.now()
  const R = kernel()
  const { shapes, errors } = await buildShapes(doc)
  const byId = new Map(doc.features.map(f => [f.id, f]))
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
      bodies.push({ id, name: f.name, color: f.color ?? null, vertices: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), triangles: Uint32Array.from(m.triangles),
        edges: Float32Array.from(e.lines), bbox: [x0, y0, z0, x1, y1, z1], volume_mm3: Math.round(vol * 100) / 100 })
    } catch (e) { errors.push({ id, message: `'${f.name}' could not be shown (${e instanceof Error ? e.message : 'meshing failed'}).` }) }
  }
  let sketches: SketchWire[] = []
  try { sketches = sketchWires(doc) } catch { /* drawn next time */ }
  return { bodies, sketches, errors, ms: Date.now() - t0 }
}

/** STEP or STL of the chosen bodies (all visible ones by default). */
export async function exportDoc(doc: Doc3D, format: 'step' | 'stl', ids?: string[]): Promise<Uint8Array> {
  const R = kernel()
  const { shapes, errors } = await buildShapes(doc)
  if (errors.length) throw new Cad3DError(`Fix this first: ${errors[0]!.message}`)
  const byId = new Map(doc.features.map(f => [f.id, f]))
  const pick = (ids ?? liveBodies(doc).filter(id => !byId.get(id)!.hidden)).map(id => shapes.get(id)).filter(Boolean)
  if (!pick.length) throw new Cad3DError('There is nothing to export.')
  const s = pick.length === 1 ? pick[0] : R.makeCompound(pick)
  const blob: Blob = format === 'step' ? s.blobSTEP() : s.blobSTL({ binary: true, tolerance: 0.02, angularTolerance: 10 })
  return new Uint8Array(await blob.arrayBuffer())
}
