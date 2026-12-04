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
export type SketchPlane = 'XY' | 'XZ' | 'YZ'
/** What a pad or revolve does: make a new body, join into an existing one, or cut from it. */
export type BodyMode = 'new' | 'join' | 'cut'
export type Feature =
  | (Base & { type: 'sketch'; plane: SketchPlane; /** along the plane's normal, mm */ offset: number; sketch: Sketch })
  | (Base & { type: 'pad'; sketch: string; length: number; reversed?: boolean; symmetric?: boolean; mode: BodyMode; target?: string })
  | (Base & { type: 'pocket'; sketch: string; depth: number; through?: boolean; reversed?: boolean; target: string })
  | (Base & { type: 'revolve'; sketch: string; /** 'h' sketch X axis, 'v' sketch Y axis, or a construction line id */ axis: string; angle: number; mode: BodyMode; target?: string })
  | (Base & { type: 'primitive'; prim: Primitive; place: Place })
  | (Base & { type: 'import'; format: 'step' | 'stl'; filename: string; /** the original file, base64 */ data: string; place: Place; scale?: number })
  | (Base & { type: 'boolean'; op: 'union' | 'cut' | 'intersect'; target: string; tools: string[] })

export interface Doc3D { version: 1; units: 'mm'; features: Feature[] }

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
export const makesBody = (f: Feature) => f.type === 'primitive' || f.type === 'import' || ((f.type === 'pad' || f.type === 'revolve') && f.mode === 'new')
/** The body a feature changes, if it changes one. */
export const changesBody = (f: Feature): string | null => (f.type === 'boolean' || f.type === 'pocket' ? f.target : (f.type === 'pad' || f.type === 'revolve') && f.mode !== 'new' ? f.target ?? null : null)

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
    if (f.type === 'primitive' || f.type === 'import') {
      vec(f.place?.at, -1e5, 1e5, `${f.name}: position`); vec(f.place?.rot, -3600, 3600, `${f.name}: rotation`)
    }
    if (f.type === 'sketch') {
      if (!['XY', 'XZ', 'YZ'].includes(f.plane)) throw new Cad3DError(`${f.name}: choose the XY, XZ or YZ plane.`)
      num(f.offset, -1e5, 1e5, `${f.name}: offset`)
      try { validateSketch(f.sketch) } catch (e) { throw new Cad3DError(`${f.name}: ${(e as Error).message}`) }
      sketches.add(f.id)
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
  if (bytes > MAX_IMPORT_B64) throw new Cad3DError('The imported files are too big in total (over about 20 MB).')
  return d
}

/** Remove a feature and everything that depends on it (booleans that use it, and their dependants). */
export function deleteFeature(doc: Doc3D, id: string): Doc3D {
  const gone = new Set([id])
  const features: Feature[] = []
  for (const f of doc.features) {
    if (gone.has(f.id)) continue
    const uses = f.type === 'boolean' ? [f.target, ...f.tools] : f.type === 'pad' || f.type === 'pocket' || f.type === 'revolve' ? [f.sketch, ...(f.target ? [f.target] : [])] : []
    if (uses.some(u => gone.has(u))) { gone.add(f.id); continue }
    features.push(f)
  }
  return { ...doc, features }
}
