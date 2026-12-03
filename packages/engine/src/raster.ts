// Rasterise regions onto a grid whose cell (i, j) sits at (i*res, j*res): the vectorised `contains_xy` of the Python engine.
import type { Region } from './geom'

/** mask[j*nx+i] = 1 where the cell centre (i*res, j*res) lies inside the region (non-zero rule; boundary counts). */
export function rasterize(region: Region, nx: number, ny: number, res: number, x0 = 0, y0 = 0): Uint8Array {
  const out = new Uint8Array(nx * ny)
  const edges: [number, number, number, number, number][] = [] // xa, ya, xb, yb, winding
  for (const ring of region.rings()) {
    for (let k = 0, n = ring.length; k < n; k++) {
      const a = ring[k]!, b = ring[(k + 1) % n]!
      if (a[1] === b[1]) continue
      edges.push(a[1] < b[1] ? [a[0], a[1], b[0], b[1], 1] : [b[0], b[1], a[0], a[1], -1])
    }
  }
  if (!edges.length) return out
  edges.sort((p, q) => p[1] - q[1])
  const xs: [number, number][] = []
  const start = 0
  for (let j = 0; j < ny; j++) {
    const y = y0 + j * res
    xs.length = 0
    for (let e = start; e < edges.length; e++) {
      const [xa, ya, xb, yb, w] = edges[e]!
      if (ya > y) break
      if (yb <= y) continue // half-open [ya, yb)
      xs.push([xa + ((y - ya) * (xb - xa)) / (yb - ya), w])
    }
    if (!xs.length) continue
    xs.sort((p, q) => p[0] - q[0])
    let wind = 0
    for (let k = 0; k < xs.length - 1; k++) {
      wind += xs[k]![1]
      if (wind === 0) continue
      const xl = xs[k]![0], xr = xs[k + 1]![0]
      const i0 = Math.max(0, Math.ceil((xl - x0) / res - 1e-9))
      const i1 = Math.min(nx - 1, Math.floor((xr - x0) / res + 1e-9))
      const row = j * nx
      for (let i = i0; i <= i1; i++) out[row + i] = 1
    }
  }
  return out
}

export const andNot = (a: Uint8Array, b: Uint8Array) => a.map((v, i) => (v && !b[i] ? 1 : 0))
