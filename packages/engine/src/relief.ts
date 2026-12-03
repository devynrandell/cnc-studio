// 3D relief carving from a picture: picture -> height map -> 3D model and a shaded preview.
// Light parts stay high and dark parts go deep (or the other way round). A border stays at full height.
// Depths are mm below the top (>= 0); row j is y = j*res with the origin at the board's lower-left corner.
import { gaussian, percentile, resize, toGray, type RGBA } from './image'
import { EngineError, fx, pyRound } from './util'

export const MAX_CELLS = 600
export const MESH_MAX = 220

export class ReliefError extends EngineError { constructor(m: string) { super(m, 'ReliefError') } }

export interface Relief { depth: Float64Array; nx: number; ny: number; res: number; width: number; length: number; thickness: number; max_depth: number; border: number }

export interface ReliefOptions { width_mm: number; depth_mm: number; thickness_mm: number; border_mm?: number; light_is_high?: boolean; smooth?: number }

export function makeRelief(img: RGBA, o: ReliefOptions): Relief {
  const border = o.border_mm ?? 6, lightHigh = o.light_is_high ?? true, smooth = o.smooth ?? 1
  if (!(o.width_mm >= 30 && o.width_mm <= 560)) throw new ReliefError('Size across must be between 30 and 560 mm.')
  if (!(o.depth_mm >= 0.5 && o.depth_mm <= 25)) throw new ReliefError('Carving depth must be between 0.5 and 25 mm.')
  if (o.depth_mm > o.thickness_mm - 2) throw new ReliefError('The carving must leave at least 2 mm of wood underneath. Make it shallower or use a thicker board.')
  if (!(border >= 0 && border <= 50)) throw new ReliefError('The border must be between 0 and 50 mm.')
  const gray = toGray(img)
  if (Math.min(gray.w, gray.h) < 16) throw new ReliefError('That picture is too small. Use one at least 100 pixels across.')
  const W = o.width_mm
  const L = pyRound((W * gray.h) / gray.w, 2)
  if (L > 460 || L < 20) throw new ReliefError(`At ${fx(W, 0)} mm across the picture would be ${fx(L, 0)} mm tall. Pick a size that keeps it between 20 and 460 mm.`)
  const res = Math.max(0.2, Math.max(W, L) / MAX_CELLS)
  const nx = Math.round(W / res) + 1, ny = Math.round(L / res) + 1
  const b = Math.round(border / res)
  const iw = nx - 2 * b, ih = ny - 2 * b
  if (Math.min(iw, ih) < 10) throw new ReliefError('The border leaves no room for the picture. Make the border smaller or the carving bigger.')
  const g = resize(gray, iw, ih)
  const v = Float64Array.from(g.data, x => x / 255)
  const lo = percentile(v, 1), hi = percentile(v, 99)
  if (hi - lo < 0.05) throw new ReliefError('That picture is almost one flat colour, so there is nothing to carve. Try one with more contrast.')
  let d = v.map(x => { const c = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return lightHigh ? 1 - c : c })
  if (smooth > 0) d = gaussian(d, iw, ih, Math.max(0.5, (smooth * 0.6) / res)) as typeof d
  const D = new Float64Array(nx * ny)
  let maxD = 0
  for (let j = 0; j < ih; j++) for (let i = 0; i < iw; i++) {
    const val = Math.min(1, Math.max(0, d[j * iw + i]!)) * o.depth_mm
    // picture rows run downwards; board y runs upwards
    const row = ny - 1 - (b + j)
    D[row * nx + b + i] = val
    if (val > maxD) maxD = val
  }
  return { depth: D, nx, ny, res, width: W, length: L, thickness: o.thickness_mm, max_depth: maxD, border }
}

/** A lit, top-down picture of the carving (deep = darker) as RGBA, row 0 at the top. */
export function shadedRelief(r: Relief, maxPx = 700): { width: number; height: number; data: Uint8ClampedArray } {
  const s = Math.min(1, maxPx / Math.max(r.nx, r.ny))
  const W = Math.max(1, Math.trunc(r.nx * s)), H = Math.max(1, Math.trunc(r.ny * s))
  const out = new Uint8ClampedArray(W * H * 4)
  const at = (i: number, j: number) => r.depth[Math.min(r.ny - 1, Math.max(0, j)) * r.nx + Math.min(r.nx - 1, Math.max(0, i))]!
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const i = Math.min(r.nx - 1, Math.floor(px / s)), j = r.ny - 1 - Math.min(r.ny - 1, Math.floor(py / s))
    const gx = -(at(i + 1, j) - at(i - 1, j)) / (2 * r.res), gy = (at(i, j + 1) - at(i, j - 1)) / (2 * r.res) // picture rows run down: this is -dD/drow as Python had it
    const nz = 1 / Math.sqrt(gx * gx + gy * gy + 1)
    const shade = Math.min(1, Math.max(0, (-gx * -0.5 - gy * 0.6 + 0.62) * nz))
    const tone = 1 - 0.45 * (at(i, j) / Math.max(r.max_depth, 1e-6))
    const v = Math.min(1, Math.max(0, 0.15 + 0.85 * shade * tone))
    const o = (py * W + px) * 4
    out[o] = (0.75 + 0.25 * v) * v * 255; out[o + 1] = (0.55 + 0.4 * v) * v * 255; out[o + 2] = (0.35 + 0.45 * v) * v * 255; out[o + 3] = 255
  }
  return { width: W, height: H, data: out }
}

/** Closed mesh (binary STL): carved top, four walls, flat bottom. Centred on X/Y, bottom at Z=0. */
export function reliefStl(r: Relief): ArrayBuffer {
  const step = Math.max(1, Math.ceil(Math.max(r.nx, r.ny) / MESH_MAX))
  const idx = (n: number) => { const a: number[] = []; for (let k = 0; k < n; k += step) a.push(k); if (a[a.length - 1] !== n - 1) a.push(n - 1); return a }
  const iy = idx(r.ny), ix = idx(r.nx)
  const xs = ix.map(i => Math.min(i * r.res, r.width) - r.width / 2), ys = iy.map(j => Math.min(j * r.res, r.length) - r.length / 2)
  const Z = (a: number, b: number) => r.thickness - r.depth[iy[a]! * r.nx + ix[b]!]!
  const tris: number[][] = []
  const P = (a: number, b: number) => [xs[b]!, ys[a]!, Z(a, b)]
  for (let a = 0; a < iy.length - 1; a++) for (let b = 0; b < ix.length - 1; b++) {
    const p00 = P(a, b), p01 = P(a, b + 1), p11 = P(a + 1, b + 1), p10 = P(a + 1, b)
    tris.push([...p00, ...p01, ...p11], [...p00, ...p11, ...p10])
  }
  const wall = (top: number[][], outwardCcw: boolean) => {
    for (let k = 0; k < top.length - 1; k++) {
      const t0 = top[k]!, t1 = top[k + 1]!, b0 = [t0[0]!, t0[1]!, 0], b1 = [t1[0]!, t1[1]!, 0]
      if (outwardCcw) tris.push([...b0, ...b1, ...t1], [...b0, ...t1, ...t0])
      else tris.push([...b0, ...t1, ...b1], [...b0, ...t0, ...t1])
    }
  }
  wall(ix.map((_, b) => P(0, b)), true)
  wall(ix.map((_, b) => P(iy.length - 1, b)), false)
  wall(iy.map((_, a) => P(a, 0)), false)
  wall(iy.map((_, a) => P(a, ix.length - 1)), true)
  const x0 = xs[0]!, x1 = xs[xs.length - 1]!, y0 = ys[0]!, y1 = ys[ys.length - 1]!
  tris.push([x0, y0, 0, x1, y1, 0, x1, y0, 0], [x0, y0, 0, x0, y1, 0, x1, y1, 0])
  const buf = new ArrayBuffer(84 + tris.length * 50)
  const dv = new DataView(buf)
  const head = 'CNC Studio relief'
  for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i))
  dv.setUint32(80, tris.length, true)
  let o = 84
  for (const t of tris) {
    const ux = t[3]! - t[0]!, uy = t[4]! - t[1]!, uz = t[5]! - t[2]!, vx = t[6]! - t[0]!, vy = t[7]! - t[1]!, vz = t[8]! - t[2]!
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const L = Math.hypot(nx, ny, nz) || 1
    for (const v of [nx / L, ny / L, nz / L, ...t]) { dv.setFloat32(o, v, true); o += 4 }
    dv.setUint16(o, 0, true); o += 2
  }
  return buf
}

/** Plain JSON for storage (depths quantised to 0.01 mm). */
export function reliefToJSON(r: Relief) {
  const q = new Uint16Array(r.depth.length)
  for (let i = 0; i < q.length; i++) q[i] = Math.round(r.depth[i]! * 100)
  let bin = ''
  const bytes = new Uint8Array(q.buffer)
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { nx: r.nx, ny: r.ny, res: r.res, width: r.width, length: r.length, thickness: r.thickness, max_depth: r.max_depth, border: r.border, depth_b64: btoa(bin) }
}
export function reliefFromJSON(j: ReturnType<typeof reliefToJSON>): Relief {
  const bin = atob(j.depth_b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const q = new Uint16Array(bytes.buffer)
  return { depth: Float64Array.from(q, v => v / 100), nx: j.nx, ny: j.ny, res: j.res, width: j.width, length: j.length, thickness: j.thickness, max_depth: j.max_depth, border: j.border }
}
