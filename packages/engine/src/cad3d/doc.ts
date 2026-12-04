// The 3D CAD document: an ordered feature list (like FreeCAD's model tree). Each primitive or import makes a body;
// a boolean changes its target body and uses up its tool bodies. Pure data + validation, no geometry kernel here.

export type Vec3 = [number, number, number]
export interface Place { at: Vec3; /** degrees about X, then Y, then Z */ rot: Vec3 }
export type Primitive =
  | { kind: 'box'; size: Vec3 }
  | { kind: 'cylinder'; r: number; h: number }
  | { kind: 'sphere'; r: number }
  | { kind: 'cone'; r1: number; r2: number; h: number }
  | { kind: 'tube'; r: number; wall: number; h: number }

interface Base { id: string; name: string; hidden?: boolean; color?: string }
export type SketchPlane = 'XY' | 'XZ' | 'YZ' | 'custom'
/** A plane in space: origin, x direction and normal (for sketches put on a face). */
export interface Basis { o: Vec3; x: Vec3; z: Vec3 }
/** An edge or face picked in the 3D view, remembered by a point on it (its middle) so it can be found again after a rebuild. */
export interface EdgeRef { p: Vec3 }
export interface FaceRef { p: Vec3; n: Vec3 }
export type Axis = 'X' | 'Y' | 'Z'
/** A picked flat face (point + normal) or round edge (point on it) used to place parts together. */
export type Connector = { p: Vec3; n?: Vec3 }
/** fixed: stays put; revolute: turns about the axis (hinge); slider: slides along it; cylindrical: both */
export type JointKind = 'fixed' | 'revolute' | 'slider' | 'cylindrical'
/** What a pad or revolve does: make a new body, join into an existing one, or cut from it. */
export type BodyMode = 'new' | 'join' | 'cut'
export type Feature =
  | (Base & { type: 'sketch'; plane: SketchPlane; /** for plane 'custom' (sketch on a face) */ basis?: Basis; /** along the plane's normal, mm */ offset: number; sketch: Sketch })
  | (Base & { type: 'fillet'; target: string; edges: EdgeRef[]; radius: number })
  | (Base & { type: 'chamfer'; target: string; edges: EdgeRef[]; distance: number })
  | (Base & { type: 'shell'; target: string; /** faces left open */ faces: FaceRef[]; thickness: number })
  | (Base & { type: 'draft'; target: string; faces: FaceRef[]; angle: number; pull: Axis; reversed?: boolean; /** neutral plane position along the pull axis */ neutral: number })
  | (Base & { type: 'hole'; target: string; /** the centres of this sketch's circles */ sketch: string; diameter: number; depth: number; through?: boolean
      kind: 'simple' | 'counterbore' | 'countersink'; cb_diameter?: number; cb_depth?: number; cs_diameter?: number; cs_angle?: number })
  | (Base & { type: 'linear_pattern'; target: string; dir: Vec3; count: number; spacing: number })
  | (Base & { type: 'polar_pattern'; target: string; axis: Axis; center: Vec3; count: number; angle: number })
  | (Base & { type: 'mirror'; target: string; plane: 'XY' | 'XZ' | 'YZ'; offset: number })
  | (Base & { type: 'loft'; sketches: string[]; ruled?: boolean; mode: BodyMode; target?: string })
  | (Base & { type: 'sweep'; profile: string; path: string; mode: BodyMode; target?: string })
  /** another 3D part (project) placed in this one; it updates when that part changes */
  | (Base & { type: 'component'; source: string; source_name: string; place: Place })
  /** puts `child` against `parent`: their picked connectors (flat face or round edge) meet face to face (or aligned if flipped), then offset along and turned about the shared axis */
  | (Base & { type: 'joint'; kind: JointKind; parent: string; child: string; pc: Connector | null; cc: Connector | null; offset: number; angle: number; flip?: boolean })
  | (Base & { type: 'pad'; sketch: string; length: number; reversed?: boolean; symmetric?: boolean; mode: BodyMode; target?: string })
  | (Base & { type: 'pocket'; sketch: string; depth: number; through?: boolean; reversed?: boolean; target: string })
  | (Base & { type: 'revolve'; sketch: string; /** 'h' sketch X axis, 'v' sketch Y axis, or a construction line id */ axis: string; angle: number; mode: BodyMode; target?: string })
  | (Base & { type: 'primitive'; prim: Primitive; place: Place })
  | (Base & { type: 'import'; format: 'step' | 'stl'; filename: string; /** the original file, base64 */ data: string; place: Place; scale?: number })
  | (Base & { type: 'boolean'; op: 'union' | 'cut' | 'intersect'; target: string; tools: string[] })

export interface Doc3D { version: 1; units: 'mm'; features: Feature[]; /** technical drawing settings */ drawing?: import('./drawing').DrawingSettings; /** exploded view, 0 (together) to 1 */ explode?: number }

import { validateSketch, type Sketch } from './sketch'

export class Cad3DError extends Error { constructor(m: string) { super(m); this.name = 'Cad3DError' } }

export const emptyDoc = (): Doc3D => ({ version: 1, units: 'mm', features: [] })
export const PRIM_LABEL: Record<Primitive['kind'], string> = { box: 'Box', cylinder: 'Cylinder', sphere: 'Sphere', cone: 'Cone', tube: 'Tube' }
export const PRIM_DEFAULT: Record<Primitive['kind'], Primitive> = {
  box: { kind: 'box', size: [40, 30, 20] }, cylinder: { kind: 'cylinder', r: 10, h: 30 }, sphere: { kind: 'sphere', r: 15 },
  cone: { kind: 'cone', r1: 15, r2: 5, h: 25 }, tube: { kind: 'tube', r: 15, wall: 3, h: 30 },
}
export const MAX_IMPORT_B64 = 28_000_000      // ~20 MB of original file

const num = (v: unknown, lo: number, hi: number, what: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Cad3DError(`${what} must be a number from ${lo} to ${hi}.`)
}
const vec = (v: unknown, lo: number, hi: number, what: string) => {
  if (!Array.isArray(v) || v.length !== 3) throw new Cad3DError(`${what} needs three numbers.`)
  v.forEach((x, i) => num(x, lo, hi, `${what} ${'XYZ'[i]}`))
}

/** Does this feature make a new body (rather than change one, or being a sketch)? */
export const makesBody = (f: Feature) => f.type === 'primitive' || f.type === 'import' || f.type === 'component' || ((f.type === 'pad' || f.type === 'revolve' || f.type === 'loft' || f.type === 'sweep') && f.mode === 'new')
const MODIFIERS = ['boolean', 'pocket', 'fillet', 'chamfer', 'shell', 'draft', 'hole', 'linear_pattern', 'polar_pattern', 'mirror'] as const
/** The body a feature changes, if it changes one. */
export const changesBody = (f: Feature): string | null => ((MODIFIERS as readonly string[]).includes(f.type) ? (f as { target: string }).target
  : (f.type === 'pad' || f.type === 'revolve' || f.type === 'loft' || f.type === 'sweep') && f.mode !== 'new' ? f.target ?? null : null)
/** Sketches a feature uses. */
export const sketchesUsed = (f: Feature): string[] => f.type === 'pad' || f.type === 'pocket' || f.type === 'revolve' || f.type === 'hole' ? [f.sketch]
  : f.type === 'loft' ? f.sketches : f.type === 'sweep' ? [f.profile, f.path] : []

/** Bodies that exist after the whole feature list (ids of the features that made them). */
export function liveBodies(doc: Doc3D): string[] {
  const live: string[] = []
  for (const f of doc.features) {
    if (f.type === 'boolean') for (const t of f.tools) { const i = live.indexOf(t); if (i >= 0) live.splice(i, 1) }
    else if (makesBody(f)) live.push(f.id)
  }
  return live
}

/** Throws a plain-English Cad3DError if the document is malformed. Returns it unchanged otherwise. */
export function validateDoc(doc: unknown): Doc3D {
  const d = doc as Doc3D
  if (!d || d.version !== 1 || !Array.isArray(d.features)) throw new Cad3DError('That is not a CNC Studio 3D document.')
  if (d.features.length > 500) throw new Cad3DError('A 3D part can have up to 500 features.')
  const seen = new Set<string>(), live = new Set<string>(), sketches = new Set<string>()
  let bytes = 0
  for (const f of d.features) {
    if (!f || typeof f.id !== 'string' || !/^[\w-]{1,40}$/.test(f.id) || seen.has(f.id)) throw new Cad3DError('Every feature needs its own id.')
    if (typeof f.name !== 'string' || f.name.length > 80) throw new Cad3DError('Feature names can be up to 80 characters.')
    seen.add(f.id)
    if (f.type === 'component') {
      if (typeof f.source !== 'string' || !/^[\w-]{1,64}$/.test(f.source)) throw new Cad3DError(`${f.name}: the part it uses is missing.`)
      vec(f.place?.at, -1e5, 1e5, `${f.name}: position`); vec(f.place?.rot, -3600, 3600, `${f.name}: rotation`)
      live.add(f.id)
      continue
    }
    if (f.type === 'joint') {
      if (!['fixed', 'revolute', 'slider', 'cylindrical'].includes(f.kind)) throw new Cad3DError(`${f.name}: unknown joint type.`)
      if (!live.has(f.parent) || !live.has(f.child) || f.parent === f.child) throw new Cad3DError(`${f.name}: choose two different parts.`)
      for (const c of [f.pc, f.cc]) if (c) { vec(c.p, -1e6, 1e6, `${f.name}: picked point`); if (c.n) vec(c.n, -1.001, 1.001, `${f.name}: picked direction`) }
      num(f.offset, -1e5, 1e5, `${f.name}: offset`); num(f.angle, -3600, 3600, `${f.name}: angle`)
      continue
    }
    if (f.type === 'primitive' || f.type === 'import') {
      vec(f.place?.at, -1e5, 1e5, `${f.name}: position`); vec(f.place?.rot, -3600, 3600, `${f.name}: rotation`)
    }
    if (f.type === 'sketch') {
      if (!['XY', 'XZ', 'YZ', 'custom'].includes(f.plane)) throw new Cad3DError(`${f.name}: choose the XY, XZ or YZ plane.`)
      if (f.plane === 'custom') {
        vec(f.basis?.o, -1e5, 1e5, `${f.name}: plane origin`); vec(f.basis?.x, -1, 1, `${f.name}: plane direction`); vec(f.basis?.z, -1, 1, `${f.name}: plane normal`)
        const [x, z] = [f.basis!.x, f.basis!.z], nx = Math.hypot(...x), nz = Math.hypot(...z), dot = x[0] * z[0] + x[1] * z[1] + x[2] * z[2]
        if (Math.abs(nx - 1) > 1e-3 || Math.abs(nz - 1) > 1e-3 || Math.abs(dot) > 1e-3) throw new Cad3DError(`${f.name}: its plane is damaged — put the sketch on the face again.`)
      }
      num(f.offset, -1e5, 1e5, `${f.name}: offset`)
      try { validateSketch(f.sketch) } catch (e) { throw new Cad3DError(`${f.name}: ${(e as Error).message}`) }
      sketches.add(f.id)
      continue
    }
    const needTarget = (t: string | undefined, what: string) => { if (!t || !live.has(t)) throw new Cad3DError(`${f.name}: choose the body it ${what}.`) }
    if (f.type === 'fillet' || f.type === 'chamfer' || f.type === 'shell' || f.type === 'draft') {
      needTarget(f.target, 'changes')
      const refs: { p: Vec3; n?: Vec3 }[] = f.type === 'fillet' || f.type === 'chamfer' ? f.edges : f.faces
      if (!Array.isArray(refs) || refs.length > 500) throw new Cad3DError(`${f.name}: too many edges or faces picked.`)
      refs.forEach(r => { vec(r.p, -1e6, 1e6, `${f.name}: picked point`); if (r.n) vec(r.n, -1.001, 1.001, `${f.name}: picked direction`) })
      if (f.type === 'fillet') num(f.radius, 0.001, 1e4, `${f.name}: radius`)
      if (f.type === 'chamfer') num(f.distance, 0.001, 1e4, `${f.name}: size`)
      if (f.type === 'shell') num(f.thickness, -1e3, 1e3, `${f.name}: thickness`)
      if (f.type === 'draft') { num(f.angle, -60, 60, `${f.name}: angle`); num(f.neutral, -1e5, 1e5, `${f.name}: neutral plane`); if (!['X', 'Y', 'Z'].includes(f.pull)) throw new Cad3DError(`${f.name}: choose X, Y or Z.`) }
      continue
    }
    if (f.type === 'hole') {
      needTarget(f.target, 'drills into')
      if (!sketches.has(f.sketch)) throw new Cad3DError(`${f.name}: its sketch no longer exists.`)
      num(f.diameter, 0.01, 1e4, `${f.name}: diameter`)
      if (!f.through) num(f.depth, 0.01, 1e5, `${f.name}: depth`)
      if (!['simple', 'counterbore', 'countersink'].includes(f.kind)) throw new Cad3DError(`${f.name}: unknown hole type.`)
      if (f.kind === 'counterbore') { num(f.cb_diameter, f.diameter + 0.01, 1e4, `${f.name}: counterbore diameter`); num(f.cb_depth, 0.01, 1e4, `${f.name}: counterbore depth`) }
      if (f.kind === 'countersink') { num(f.cs_diameter, f.diameter + 0.01, 1e4, `${f.name}: countersink diameter`); num(f.cs_angle, 60, 120, `${f.name}: countersink angle`) }
      continue
    }
    if (f.type === 'linear_pattern' || f.type === 'polar_pattern' || f.type === 'mirror') {
      needTarget(f.target, 'copies')
      if (f.type === 'linear_pattern') { vec(f.dir, -1, 1, `${f.name}: direction`); if (Math.hypot(...f.dir) < 1e-6) throw new Cad3DError(`${f.name}: choose a direction.`); num(f.count, 2, 200, `${f.name}: count`); num(f.spacing, -1e5, 1e5, `${f.name}: spacing`) }
      if (f.type === 'polar_pattern') { if (!['X', 'Y', 'Z'].includes(f.axis)) throw new Cad3DError(`${f.name}: choose X, Y or Z.`); vec(f.center, -1e5, 1e5, `${f.name}: centre`); num(f.count, 2, 360, `${f.name}: count`); num(f.angle, 0.1, 360, `${f.name}: angle`) }
      if (f.type === 'mirror') { if (!['XY', 'XZ', 'YZ'].includes(f.plane)) throw new Cad3DError(`${f.name}: choose a mirror plane.`); num(f.offset, -1e5, 1e5, `${f.name}: offset`) }
      if ((f.type === 'linear_pattern' || f.type === 'polar_pattern') && !Number.isInteger(f.count)) throw new Cad3DError(`${f.name}: the count must be a whole number.`)
      continue
    }
    if (f.type === 'loft' || f.type === 'sweep') {
      const used = sketchesUsed(f)
      if (f.type === 'loft' && (!Array.isArray(f.sketches) || f.sketches.length < 2 || f.sketches.length > 20)) throw new Cad3DError(`${f.name}: a loft needs 2 to 20 sketches.`)
      if (used.some(id => !sketches.has(id))) throw new Cad3DError(`${f.name}: one of its sketches no longer exists.`)
      if (f.type === 'sweep' && f.profile === f.path) throw new Cad3DError(`${f.name}: the profile and the path must be different sketches.`)
      if (!['new', 'join', 'cut'].includes(f.mode)) throw new Cad3DError(`${f.name}: unknown mode.`)
      if (f.mode !== 'new') needTarget(f.target, f.mode === 'cut' ? 'cuts into' : 'joins')
      else live.add(f.id)
      continue
    }
    if (f.type === 'pad' || f.type === 'pocket' || f.type === 'revolve') {
      if (!sketches.has(f.sketch)) throw new Cad3DError(`${f.name}: its sketch no longer exists.`)
      if (f.type === 'pad') num(f.length, 0.001, 1e5, `${f.name}: length`)
      if (f.type === 'pocket' && !f.through) num(f.depth, 0.001, 1e5, `${f.name}: depth`)
      if (f.type === 'revolve') num(f.angle, 0.01, 360, `${f.name}: angle`)
      const mode = f.type === 'pocket' ? 'cut' : f.mode
      if (!['new', 'join', 'cut'].includes(mode)) throw new Cad3DError(`${f.name}: unknown mode.`)
      if (mode !== 'new' && (!f.target || !live.has(f.target))) throw new Cad3DError(`${f.name}: choose the body it ${mode === 'cut' ? 'cuts into' : 'joins'}.`)
      if (mode === 'new') live.add(f.id)
      continue
    }
    if (f.type === 'primitive') {
      const p = f.prim, L = 1e5
      if (p?.kind === 'box') vec(p.size, 0.001, L, `${f.name}: size`)
      else if (p?.kind === 'cylinder') { num(p.r, 0.001, L, `${f.name}: radius`); num(p.h, 0.001, L, `${f.name}: height`) }
      else if (p?.kind === 'sphere') num(p.r, 0.001, L, `${f.name}: radius`)
      else if (p?.kind === 'cone') {
        num(p.r1, 0, L, `${f.name}: bottom radius`); num(p.r2, 0, L, `${f.name}: top radius`); num(p.h, 0.001, L, `${f.name}: height`)
        if (p.r1 + p.r2 <= 0) throw new Cad3DError(`${f.name}: at least one radius must be more than 0.`)
      } else if (p?.kind === 'tube') {
        num(p.r, 0.002, L, `${f.name}: outer radius`); num(p.h, 0.001, L, `${f.name}: height`); num(p.wall, 0.001, p.r - 0.001, `${f.name}: wall`)
      } else throw new Cad3DError(`${f.name}: unknown shape.`)
      live.add(f.id)
    } else if (f.type === 'import') {
      if (f.format !== 'step' && f.format !== 'stl') throw new Cad3DError(`${f.name}: only STEP and STL files can be imported.`)
      if (typeof f.data !== 'string' || !f.data) throw new Cad3DError(`${f.name}: the file is missing.`)
      if (f.scale != null) num(f.scale, 1e-4, 1e4, `${f.name}: scale`)
      bytes += f.data.length
      live.add(f.id)
    } else if (f.type === 'boolean') {
      if (!['union', 'cut', 'intersect'].includes(f.op)) throw new Cad3DError(`${f.name}: unknown operation.`)
      if (!live.has(f.target)) throw new Cad3DError(`${f.name}: the body it changes no longer exists.`)
      if (!Array.isArray(f.tools) || !f.tools.length) throw new Cad3DError(`${f.name}: choose at least one other body.`)
      for (const t of f.tools) {
        if (t === f.target || !live.has(t)) throw new Cad3DError(`${f.name}: one of the bodies it uses no longer exists.`)
        live.delete(t)
      }
    } else throw new Cad3DError('Unknown feature type.')
  }
  if (d.explode != null) num(d.explode, 0, 1, 'Explode')
  if (bytes > MAX_IMPORT_B64) throw new Cad3DError('The imported files are too big in total (over about 20 MB).')
  return d
}

/** Remove a feature and everything that depends on it (booleans that use it, and their dependants). */
export function deleteFeature(doc: Doc3D, id: string): Doc3D {
  const gone = new Set([id])
  const features: Feature[] = []
  for (const f of doc.features) {
    if (gone.has(f.id)) continue
    const t = changesBody(f)
    const uses = f.type === 'boolean' ? [f.target, ...f.tools] : f.type === 'joint' ? [f.parent, f.child] : [...sketchesUsed(f), ...(t ? [t] : [])]
    if (uses.some(u => gone.has(u))) { gone.add(f.id); continue }
    features.push(f)
  }
  return { ...doc, features }
}

/** Other parts (projects) this document places as components. */
export const componentSources = (doc: Doc3D): string[] => [...new Set(doc.features.filter(f => f.type === 'component').map(f => (f as { source: string }).source))]
