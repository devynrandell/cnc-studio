// Exports: STL (mesh of the layered part), DXF and SVG (2D top view of outline and features).
import earcut from 'earcut'
import { Region, type Polygon, type Ring } from './geom'
import type { FullAnalysis } from './part'
import type { Part } from './part'

type Tri = [number, number, number, number, number, number, number, number, number]

function triangulate(p: Polygon, z: number, up: boolean, out: Tri[]) {
  const flat: number[] = []
  const holes: number[] = []
  const pts: Ring = [...p.outer]
  for (const h of p.holes) { holes.push(pts.length); pts.push(...h) }
  for (const [x, y] of pts) flat.push(x, y)
  const idx = earcut(flat, holes, 2)
  for (let k = 0; k < idx.length; k += 3) {
    const a = pts[idx[k]!]!, b = pts[idx[k + 1]!]!, c = pts[idx[k + 2]!]!
    // earcut keeps the input winding; make the face point up (+z) or down
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    const ccw = cross > 0
    if (ccw === up) out.push([a[0], a[1], z, b[0], b[1], z, c[0], c[1], z])
    else out.push([a[0], a[1], z, c[0], c[1], z, b[0], b[1], z])
  }
}

/** The part's layers with its top outer edge chamfered: the 45°/30° bevel the V-bit cuts, as fine steps that follow the
 *  slope (at distance d in from the edge the top is size·d/width below… down to size at the very edge). */
export function chamferedLayers(part: Part): { z: number; region: Region }[] {
  const ch = part.chamfer
  if (!ch || ch.size <= 0 || ch.width <= 0) return part.layers
  const T = Math.max(...part.layers.map(l => l.z))
  const fp = part.footprint
  const N = Math.min(24, Math.max(6, Math.ceil(ch.size / 0.25)))
  const insets = Array.from({ length: N + 1 }, (_, k) => (k === 0 ? fp : fp.buffer(-(ch.width * k) / N, 24)))
  const out: { z: number; region: Region }[] = []
  for (const l of part.layers) {
    if (l.z <= T - ch.size + 1e-6) { out.push(l); continue }
    for (let k = 0; k < N; k++) {
      const ring = l.region.intersection(insets[k]!.difference(insets[k + 1]!))
      if (!ring.isEmpty) out.push({ z: Math.min(l.z, T - ch.size + (ch.size * (k + 1)) / N), region: ring })
    }
    const core = l.region.intersection(insets[N]!)
    if (!core.isEmpty) out.push({ z: l.z, region: core })
  }
  return out
}

/** Triangles of the part: every layer as a prism from the bottom to its height (outer walls face outwards). */
export function partTriangles(part: Part): Tri[] {
  const tris: Tri[] = []
  for (const l of chamferedLayers(part)) {
    if (l.z <= 1e-6) continue
    for (const p of l.region.polygons()) {
      triangulate(p, l.z, true, tris)
      triangulate(p, 0, false, tris)
      // walls: outer ring CCW -> outward normals with (a, b, b-top, a-top); holes CW -> same rule faces into the hole
      for (const ring of [p.outer, ...p.holes]) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!, b = ring[(i + 1) % ring.length]!
          tris.push([a[0], a[1], 0, b[0], b[1], 0, b[0], b[1], l.z])
          tris.push([a[0], a[1], 0, b[0], b[1], l.z, a[0], a[1], l.z])
        }
      }
    }
  }
  return tris
}

/** Binary STL of the part (millimetres). */
export function partStl(part: Part): ArrayBuffer {
  const tris = partTriangles(part)
  const buf = new ArrayBuffer(84 + tris.length * 50)
  const dv = new DataView(buf)
  const head = 'CNC Studio part (mm)'
  for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i))
  dv.setUint32(80, tris.length, true)
  let o = 84
  for (const t of tris) {
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const L = Math.hypot(nx, ny, nz) || 1
    nx /= L; ny /= L; nz /= L
    for (const v of [nx, ny, nz, ...t]) { dv.setFloat32(o, v, true); o += 4 }
    dv.setUint16(o, 0, true); o += 2
  }
  return buf
}

function isCircle(r: Ring, tol = 0.01): [number, number, number] | null {
  if (r.length < 24) return null
  let cx = 0, cy = 0
  for (const [x, y] of r) { cx += x; cy += y }
  cx /= r.length; cy /= r.length
  const rs = r.map(([x, y]) => Math.hypot(x - cx, y - cy))
  const R = rs.reduce((s, v) => s + v, 0) / rs.length
  return Math.max(...rs.map(v => Math.abs(v - R))) < tol ? [cx, cy, R] : null
}

/** DXF (R12, mm) of the top view: OUTLINE, HOLES and FEATURE_DEPTH_x_xx layers. */
export function exportDxf(a: FullAnalysis): string {
  const L: string[] = []
  const g = (code: number, v: string | number) => L.push(String(code), typeof v === 'number' ? v.toFixed(4) : v)
  g(0, 'SECTION'); g(2, 'HEADER'); g(9, '$INSUNITS'); L.push('70', '4'); g(0, 'ENDSEC')
  g(0, 'SECTION'); g(2, 'ENTITIES')
  const poly = (ring: Ring, layer: string) => {
    g(0, 'POLYLINE'); g(8, layer); L.push('66', '1', '70', '1')
    for (const [x, y] of ring) { g(0, 'VERTEX'); g(8, layer); g(10, x); g(20, y); g(30, 0) }
    g(0, 'SEQEND'); g(8, layer)
  }
  const add = (ring: Ring, layer: string, circle: [number, number, number] | null) => {
    if (circle) { g(0, 'CIRCLE'); g(8, layer); g(10, circle[0]); g(20, circle[1]); g(30, 0); g(40, circle[2]) } else poly(ring, layer)
  }
  for (const p of a.outline.polygons()) add(p.outer, 'OUTLINE', a.circle_outline ? isCircle(p.outer) : null)
  for (const h of a.through_holes) for (const p of h.polygons()) add(p.outer, 'HOLES', isCircle(p.outer))
  for (const [z, reg] of a.pockets) {
    const layer = `FEATURE_DEPTH_${(a.thickness - z).toFixed(2)}`.replace('.', '_')
    for (const p of reg.polygons()) { add(p.outer, layer, null); for (const h of p.holes) add(h, layer, null) }
  }
  g(0, 'ENDSEC'); g(0, 'EOF')
  return L.join('\n') + '\n'
}

/** True-scale SVG (mm) of the top view: outline black, through holes red, pockets blue. */
export function exportSvg(a: FullAnalysis, margin = 5): string {
  const [minx, miny, maxx, maxy] = a.outline.bounds
  const w = maxx - minx + 2 * margin, h = maxy - miny + 2 * margin
  const ox = margin - minx, flip = h - (margin - miny)
  const d = (p: Polygon) => [p.outer, ...p.holes].map(r => 'M' + r.map(([x, y]) => `${(x + ox).toFixed(3)},${(flip - y).toFixed(3)}`).join(' L') + ' Z').join(' ')
  const body: string[] = []
  for (const p of a.outline.polygons()) body.push(`<path d="${d(p)}" fill="#f3e5c8" stroke="black" stroke-width="0.4"/>`)
  for (const hole of a.through_holes) for (const p of hole.polygons()) body.push(`<path d="${d(p)}" fill="white" stroke="#c00" stroke-width="0.4"/>`)
  for (const [z, reg] of a.pockets) for (const p of reg.polygons())
    body.push(`<path d="${d(p)}" fill="#8aa7d6" fill-opacity="0.6" stroke="#245" stroke-width="0.2" fill-rule="evenodd"><title>pocket ${(a.thickness - z).toFixed(2)} mm deep</title></path>`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(2)}mm" height="${h.toFixed(2)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">\n${body.join('\n')}\n</svg>\n`
}
