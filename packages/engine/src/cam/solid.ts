// 3D CAM from solids (3-axis, from the top): a 3D CAD part's mesh becomes a height map that the 3D carving planner
// roughs and finishes. A margin around the part lets the bit clear its sides; the part stays joined to a base of board
// underneath (cut it free afterwards). Material hidden under overhangs can't be reached from the top and is reported.
import { EngineError, pyRound } from '../util'
import type { Relief } from '../relief'

export class SolidCamError extends EngineError { constructor(m: string) { super(m, 'CamError') } }
export interface SolidReliefOptions { margin_mm?: number; base_mm?: number; max_cells?: number }
export interface SolidRelief { relief: Relief; part_mm: [number, number, number]; /** % of the top-down volume that is under overhangs (not cuttable from the top) */ undercut_pct: number; topdown_volume_mm3: number }

/** Height map of a triangle mesh seen from above (+Z), with a margin and a base. */
export function solidRelief(mesh: Float32Array, solidVolume: number | null, o: SolidReliefOptions = {}): SolidRelief {
  if (!mesh.length || mesh.length % 9) throw new SolidCamError('There is no 3D part to make toolpaths for.')
  const margin = o.margin_mm ?? 8, base = o.base_mm ?? 3
  if (!(margin >= 0 && margin <= 50)) throw new SolidCamError('The margin must be between 0 and 50 mm.')
  if (!(base >= 2 && base <= 50)) throw new SolidCamError('The base under the part must be between 2 and 50 mm.')
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < mesh.length; i += 3) {
    const x = mesh[i]!, y = mesh[i + 1]!, z = mesh[i + 2]!
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z
  }
  const pw = x1 - x0, pl = y1 - y0, H = z1 - z0
  if (!(H > 0.05) || !(pw > 0.05) || !(pl > 0.05)) throw new SolidCamError('The part is flat in one direction, so there is nothing to carve in 3D.')
  const W = pw + 2 * margin, L = pl + 2 * margin
  const res = Math.max(0.15, Math.max(W, L) / (o.max_cells ?? 600))
  const nx = Math.ceil(W / res - 1e-9) + 1, ny = Math.ceil(L / res - 1e-9) + 1      // the board is never narrower than part + margins
  const top = new Float64Array(nx * ny).fill(-1)                       // height above the part's bottom, -1 = nothing
  for (let t = 0; t < mesh.length; t += 9) {
    // board coordinates: the part's lower-left corner sits at (margin, margin)
    const ax = mesh[t]! - x0 + margin, ay = mesh[t + 1]! - y0 + margin, az = mesh[t + 2]! - z0
    const bx = mesh[t + 3]! - x0 + margin, by = mesh[t + 4]! - y0 + margin, bz = mesh[t + 5]! - z0
    const cx = mesh[t + 6]! - x0 + margin, cy = mesh[t + 7]! - y0 + margin, cz = mesh[t + 8]! - z0
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(den) < 1e-12) continue                                  // seen edge-on from the top (a wall)
    const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) / res)), i1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx) / res))
    const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) / res)), j1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy) / res))
    for (let j = j0; j <= j1; j++) {
      const y = j * res
      for (let i = i0; i <= i1; i++) {
        const x = i * res
        const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den, l3 = 1 - l1 - l2
        if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue
        const z = l1 * az + l2 * bz + l3 * cz
        const k = j * nx + i
        if (z > top[k]!) top[k] = z
      }
    }
  }
  const depth = new Float64Array(nx * ny)
  let vol = 0
  for (let k = 0; k < depth.length; k++) { const h = Math.max(0, top[k]!); depth[k] = H - h; vol += h }
  vol *= res * res
  const undercut = solidVolume && vol > 0 ? Math.max(0, Math.min(100, ((vol - solidVolume) / vol) * 100)) : 0
  return {
    relief: { depth, nx, ny, res, width: pyRound((nx - 1) * res, 3), length: pyRound((ny - 1) * res, 3), thickness: pyRound(H + base, 3), max_depth: H, border: 0 },
    part_mm: [pyRound(pw, 2), pyRound(pl, 2), pyRound(H, 2)], undercut_pct: pyRound(undercut, 1), topdown_volume_mm3: pyRound(vol, 1),
  }
}
