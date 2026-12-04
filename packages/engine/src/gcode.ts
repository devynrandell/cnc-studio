// G-code parser (GRBL/FluidNC subset) -> segments, with arcs interpolated on demand.
import { pmod } from './cam/toolpath'
import type { P3 } from './cam/toolpath'
import { fmtG } from './util'

const ALLOWED_G = new Set([0, 1, 2, 3, 4, 17, 21, 54, 90, 94])
const ALLOWED_M = new Set([3, 5, 2, 30])
/** a laser also uses M4 (dynamic power) and M8/M9 (air assist) */
const LASER_M = new Set([3, 4, 5, 2, 30, 8, 9])
const WORD = () => /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g

export interface Seg {
  kind: 'rapid' | 'line' | 'arc'
  p0: P3; p1: P3
  feed: number; spindle: boolean; rpm: number; lineNo: number
  center: [number, number] | null
  cw: boolean
  radiusErr: number
  sweep: number // radians (signed: + ccw)
}

export function segXYLen(s: Seg): number {
  if (s.kind === 'arc' && s.center) return Math.abs(s.sweep) * Math.hypot(s.p0[0] - s.center[0], s.p0[1] - s.center[1])
  return Math.hypot(s.p1[0] - s.p0[0], s.p1[1] - s.p0[1])
}
export const segLength = (s: Seg) => Math.hypot(segXYLen(s), s.p1[2] - s.p0[2])

/** Polyline from p0 to p1 (arcs interpolated, helices included). */
export function segPoints(s: Seg, deflection = 0.02): P3[] {
  if (s.kind !== 'arc' || !s.center) return [s.p0, s.p1]
  const [cx, cy] = s.center
  const r = Math.hypot(s.p0[0] - cx, s.p0[1] - cy)
  const a0 = Math.atan2(s.p0[1] - cy, s.p0[0] - cx)
  const dth = r > deflection ? 2 * Math.acos(Math.max(0, 1 - deflection / Math.max(r, deflection * 2))) : Math.PI / 4
  const n = Math.max(2, Math.ceil(Math.abs(s.sweep) / Math.max(dth, 1e-3)) + 1)
  const pts: P3[] = []
  for (let k = 0; k < n; k++) {
    const t = n === 1 ? 0 : k / (n - 1)
    const ang = a0 + s.sweep * t
    pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang), s.p0[2] + (s.p1[2] - s.p0[2]) * t])
  }
  pts[0] = [...s.p0]; pts[n - 1] = [...s.p1]
  return pts
}

export interface Parsed {
  segs: Seg[]
  issues: [number, string][]
  unknown: [number, string][]
  spindleRpms: number[]
  firstMotionLine: number | null
  unitsMmBeforeMotion: boolean
  absBeforeMotion: boolean
  spindleOnLine: number | null
  dwellAfterSpindle: boolean
  endsSpindleOff: boolean
  ended: boolean
  lines: number
}

/** `mode`: true for a laser (M4, M8/M9); 'plasma' also allows touch-off probing (G38.2, G92). */
export function parseGcode(text: string, mode: boolean | 'plasma' = false): Parsed {
  const laser = mode === true
  const allowedG = mode === 'plasma' ? new Set([...ALLOWED_G, 38.2, 92]) : ALLOWED_G
  const P: Parsed = { segs: [], issues: [], unknown: [], spindleRpms: [], firstMotionLine: null, unitsMmBeforeMotion: false,
    absBeforeMotion: false, spindleOnLine: null, dwellAfterSpindle: false, endsSpindleOff: false, ended: false, lines: 0 }
  let pos: P3 = [0, 0, 0]
  let feed = 0, motion = 0, absolute = true, spindle = false, rpm = 0
  let unitsMm = false, absSet = false
  const rawLines = text.split(/\r\n|\r|\n/)
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop()
  rawLines.forEach((raw, idx) => {
    const n = idx + 1
    P.lines = n
    let line = raw.replace(/\(.*?\)/g, '')
    line = line.split(';')[0]!.trim().toUpperCase()
    if (!line || line === '%') return
    const words = [...line.matchAll(WORD())].map(m => [m[1]!, parseFloat(m[2]!)] as [string, number])
    const leftover = line.replace(WORD(), '').trim()
    if (leftover) P.issues.push([n, `Could not understand '${leftover}'`])
    const d: Record<string, number> = {}
    const gcodes: number[] = [], mcodes: number[] = []
    for (const [k, v] of words) {
      if (k === 'G') gcodes.push(v)
      else if (k === 'M') mcodes.push(v)
      else if (k === 'N') continue
      else d[k] = v
    }
    if ('F' in d) feed = d.F!
    if ('S' in d) { rpm = d.S!; P.spindleRpms.push(rpm) }
    for (const g of gcodes) if (!allowedG.has(g)) P.unknown.push([n, `G${fmtG(g)}`])
    for (const m of mcodes) {
      const mi = Math.trunc(m)
      if (!(laser ? LASER_M : ALLOWED_M).has(mi)) P.unknown.push([n, `M${fmtG(m)}`])
      if (mi === 3) { spindle = true; if (P.spindleOnLine === null) P.spindleOnLine = n }
      else if (mi === 5) spindle = false
      else if (mi === 2 || mi === 30) { P.ended = true; P.endsSpindleOff = !spindle }
    }
    if (gcodes.includes(21)) unitsMm = true
    if (gcodes.includes(90)) { absolute = true; absSet = true }
    if (gcodes.includes(91)) { absolute = false; P.unknown.push([n, 'G91']) }
    const dwell = gcodes.includes(4)
    if (dwell && P.spindleOnLine !== null) P.dwellAfterSpindle = true
    for (const g of gcodes) if (g === 0 || g === 1 || g === 2 || g === 3) motion = g
    const hasAxes = 'X' in d || 'Y' in d || 'Z' in d
    const hasIJK = 'I' in d || 'J' in d || 'K' in d
    if (!hasAxes && !((motion === 2 || motion === 3) && hasIJK)) return
    if (dwell && !gcodes.some(g => g === 0 || g === 1 || g === 2 || g === 3)) return
    if (P.firstMotionLine === null) { P.firstMotionLine = n; P.unitsMmBeforeMotion = unitsMm; P.absBeforeMotion = absSet }
    const nw: P3 = [...pos]
    ;(['X', 'Y', 'Z'] as const).forEach((a, i) => { if (a in d) nw[i] = absolute ? d[a]! : pos[i]! + d[a]! })
    const p0: P3 = [...pos], p1: P3 = [...nw]
    const base = { spindle, rpm, lineNo: n, center: null, cw: false, radiusErr: 0, sweep: 0 }
    if (motion === 0) P.segs.push({ ...base, kind: 'rapid', p0, p1, feed: 0 })
    else if (motion === 1) {
      if (feed <= 0) P.issues.push([n, 'Feed move without a feed rate'])
      P.segs.push({ ...base, kind: 'line', p0, p1, feed })
    } else {
      const cw = motion === 2
      if (feed <= 0) P.issues.push([n, 'Arc without a feed rate'])
      let cx: number, cy: number
      if ('R' in d) {
        const R = d.R!
        const dx = nw[0] - pos[0], dy = nw[1] - pos[1]
        const q = Math.hypot(dx, dy)
        if (q < 1e-9 || Math.abs(R) < q / 2 - 1e-9) { P.issues.push([n, 'Arc radius too small for its end points']); pos = nw; return }
        const h = Math.sqrt(Math.max(R * R - (q / 2) ** 2, 0))
        const mx = pos[0] + dx / 2, my = pos[1] + dy / 2
        let sgn = cw ? -1 : 1
        if (R < 0) sgn = -sgn
        cx = mx - (sgn * h * dy) / q; cy = my + (sgn * h * dx) / q
      } else { cx = pos[0] + (d.I ?? 0); cy = pos[1] + (d.J ?? 0) }
      const r0 = Math.hypot(pos[0] - cx, pos[1] - cy), r1 = Math.hypot(nw[0] - cx, nw[1] - cy)
      const a0 = Math.atan2(pos[1] - cy, pos[0] - cx), a1 = Math.atan2(nw[1] - cy, nw[0] - cx)
      let sweep: number
      if (cw) { sweep = -pmod(a0 - a1, 2 * Math.PI); if (Math.abs(sweep) < 1e-9) sweep = -2 * Math.PI }
      else { sweep = pmod(a1 - a0, 2 * Math.PI); if (Math.abs(sweep) < 1e-9) sweep = 2 * Math.PI }
      P.segs.push({ ...base, kind: 'arc', p0, p1, feed, center: [cx, cy], cw, radiusErr: Math.abs(r0 - r1), sweep })
    }
    pos = nw
  })
  if (!P.ended) P.endsSpindleOff = false
  return P
}
