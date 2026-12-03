// Board placement sensing and correction: the probe finds the board's edges; a rotated board is handled by rotating
// every move of the job about the work origin (GRBL/FluidNC have no G68), arcs included. Pure maths, no I/O.
import { parseGcode } from '../gcode'

export const MAX_ANGLE_DEG = 15
type P = [number, number]

export interface Placement {
  corner: P; angle_deg: number; top_z: number; size: [number | null, number | null]; expected: [number, number] | null
  size_min: [boolean, boolean]; notes: string[]; ok: boolean; problem: string | null
}
export const placementToJSON = (p: Placement) => ({ ...p, angle_deg: Math.round(p.angle_deg * 1000) / 1000, corner: p.corner.map(v => Math.round(v * 1000) / 1000) })

export const edgeAngle = (p1: P, p2: P) => Math.atan2(p1[0] - p2[0], p2[1] - p1[1])
export const leftEdgePoint = (c: P, r: number, t: number): P => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]
export const frontEdgePoint = (c: P, r: number, t: number): P => [c[0] - r * Math.sin(t), c[1] + r * Math.cos(t)]
export const rightEdgePoint = (c: P, r: number, t: number): P => [c[0] - r * Math.cos(t), c[1] - r * Math.sin(t)]
export const backEdgePoint = (c: P, r: number, t: number): P => [c[0] + r * Math.sin(t), c[1] - r * Math.cos(t)]

export function cornerFromEdges(left: P, front: P, t: number): P {
  const u: P = [Math.cos(t), Math.sin(t)], v: P = [-Math.sin(t), Math.cos(t)]
  const dx = front[0] - left[0], dy = front[1] - left[1]
  const det = v[0] * -u[1] - v[1] * -u[0]
  const a = (dx * -u[1] - dy * -u[0]) / det
  return [left[0] + a * v[0], left[1] + a * v[1]]
}
export function toBoard(p: P, corner: P, t: number): P {
  const dx = p[0] - corner[0], dy = p[1] - corner[1], c = Math.cos(t), s = Math.sin(t)
  return [dx * c + dy * s, -dx * s + dy * c]
}
export function fromBoard(p: P, corner: P, t: number): P {
  const c = Math.cos(t), s = Math.sin(t)
  return [corner[0] + p[0] * c - p[1] * s, corner[1] + p[0] * s + p[1] * c]
}

function fmt(v: number): string {
  const s = v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
  return s === '-0' || s === '' ? '0' : s
}
const WORD = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g

/** Rotate every X/Y position (and arc centre offset I/J) of a GRBL program about the work origin. */
export function rotateGcode(text: string, angleDeg: number): string {
  if (Math.abs(angleDeg) < 1e-9) return text
  const th = (angleDeg * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th)
  const rot = (x: number, y: number): P => [x * c - y * s, x * s + y * c]
  let x = 0, y = 0
  let motion: number | null = null
  const out: string[] = []
  const lines = text.split(/\r?\n/)
  if (text.endsWith('\n')) lines.pop()
  for (const raw of lines) {
    const pi = raw.indexOf('('), code = pi < 0 ? raw : raw.slice(0, pi), comment = pi < 0 ? null : raw.slice(pi + 1)
    const si = code.indexOf(';'), code2 = si < 0 ? code : code.slice(0, si), comment2 = si < 0 ? null : code.slice(si + 1)
    const words = [...code2.matchAll(WORD)].map(m => [m[1]!, m[2]!] as [string, string])
    const letters = new Set(words.map(([k]) => k.toUpperCase()))
    const gs = words.filter(([k]) => k.toUpperCase() === 'G').map(([, v]) => Number(v))
    if (gs.includes(91)) throw new Error("Relative positioning (G91) can't be rotated safely.")
    if (gs.includes(53)) { out.push(raw); continue }
    for (const g of gs) if ([0, 1, 2, 3].includes(g)) motion = g
    if (!['X', 'Y', 'I', 'J'].some(l => letters.has(l)) || motion === null || gs.some(g => Math.trunc(g) === 4)) { out.push(raw); continue }
    const vals: Record<string, number> = {}
    for (const [k, v] of words) vals[k.toUpperCase()] = Number(v)
    const nx = vals.X ?? x, ny = vals.Y ?? y
    const [rx, ry] = rot(nx, ny)
    const parts = words.filter(([k]) => !['X', 'Y', 'I', 'J'].includes(k.toUpperCase())).map(([k, v]) => `${k.toUpperCase()}${v}`)
    const head = parts.filter(p => p.startsWith('G') || p.startsWith('M')), tail = parts.filter(p => !(p.startsWith('G') || p.startsWith('M')))
    const xy = [`X${fmt(rx)}`, `Y${fmt(ry)}`]
    if ((motion === 2 || motion === 3) && ('I' in vals || 'J' in vals)) { const [ri, rj] = rot(vals.I ?? 0, vals.J ?? 0); xy.push(`I${fmt(ri)}`, `J${fmt(rj)}`) }
    let line = [...head, ...xy, ...tail].join(' ')
    if (comment2 !== null) line += ' ;' + comment2
    if (comment !== null) line += ' (' + comment
    out.push(line)
    x = nx; y = ny
  }
  return out.join('\n') + (text.endsWith('\n') ? '\n' : '')
}

export function programXYBounds(text: string): [number, number, number, number] | null {
  const pts: P[] = []
  for (const s of parseGcode(text).segs) {
    pts.push([s.p0[0], s.p0[1]], [s.p1[0], s.p1[1]])
    if (s.kind === 'arc' && s.center) {
      // only the part of the circle the arc sweeps: its end points plus any axis extremes inside the sweep
      const [cx, cy] = s.center, r = Math.hypot(s.p0[0] - cx, s.p0[1] - cy)
      const a0 = Math.atan2(s.p0[1] - cy, s.p0[0] - cx)
      for (let k = -8; k <= 8; k++) {
        const a = (k * Math.PI) / 2, d = s.sweep >= 0 ? a - a0 : a0 - a
        if (d > 0 && d < Math.abs(s.sweep)) pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
      }
    }
  }
  if (!pts.length) return null
  return [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))]
}

export function judge(pl: Placement, tol = 0.8): Placement {
  if (Math.abs(pl.angle_deg) > MAX_ANGLE_DEG) {
    pl.ok = false
    pl.problem = `The board is turned ${pl.angle_deg.toFixed(1)}° — more than ${MAX_ANGLE_DEG}°. Straighten it roughly and scan again.`
    return pl
  }
  if (pl.expected) {
    for (const [name, got, need] of [['wide', pl.size[0], pl.expected[0]], ['long', pl.size[1], pl.expected[1]]] as const) {
      if (got != null && got + tol < need) {
        pl.ok = false
        pl.problem = `The board is only ${got.toFixed(1)} mm ${name} but the job needs ${need.toFixed(1)} mm. Use a bigger board, or make the part smaller.`
        return pl
      }
    }
  }
  if (Math.abs(pl.angle_deg) >= 0.05) pl.notes.push(`Board is turned ${pl.angle_deg >= 0 ? '+' : ''}${pl.angle_deg.toFixed(2)}°: the toolpaths will be rotated to match.`)
  return pl
}
