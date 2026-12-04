// Safety checks run on the PARSED G-code (never on the planner's own objects) plus Z-map simulation metrics.
// Every check returns pass / warn / fail with a plain-language explanation. Any FAIL blocks sending to the machine.
import type { FeedsSpeeds } from './feeds'
import type { Parsed } from './gcode'
import { segPoints, segXYLen } from './gcode'
import type { MachineProfile, Material, Tool } from './library'
import type { ProgSim } from './sim'
import { fx, pyf } from './util'

export interface CheckResult { id: string; name: string; status: 'pass' | 'warn' | 'fail'; detail: string; plain: string }

export interface CheckContext {
  tool: Tool
  fs: FeedsSpeeds
  stock: [number, number, number]
  machine: MachineProfile
  material?: Material | null
  plan_ops?: Record<string, any>[]
  unreachable?: Record<string, number>
  plan_warnings?: string[]
  sim?: ProgSim | null
  expect_tabs?: boolean
}

function allPoints(parsed: Parsed, cuttingOnly = false, deflection = 0.05): [number, number, number][] {
  const pts: [number, number, number][] = []
  for (const s of parsed.segs) {
    if (cuttingOnly && s.kind === 'rapid') continue
    for (const p of s.kind === 'arc' ? segPoints(s, deflection) : [s.p0, s.p1]) pts.push(p)
  }
  return pts
}

const pyList = (xs: [number, string][]) => '[' + xs.map(([n, m]) => `(${n}, '${m}')`).join(', ') + ']'

export function runChecks(parsed: Parsed, ctx: CheckContext): CheckResult[] {
  const res: CheckResult[] = []
  const { tool, fs, machine } = ctx
  const T = ctx.stock[2]
  const add = (id: string, name: string, ok: boolean, detail: string, plain = '', warn = false) =>
    res.push({ id, name, status: ok ? 'pass' : warn ? 'warn' : 'fail', detail, plain: ok ? '' : plain })
  const segs = parsed.segs
  // 1. only known-safe codes
  const bad = parsed.unknown
  add('codes', 'Only safe, known G-code commands', !bad.length && !parsed.issues.length,
    !(bad.length || parsed.issues.length) ? 'all codes in the GRBL subset' : `unexpected: ${pyList(bad.slice(0, 5))} ${pyList(parsed.issues.slice(0, 3))}`,
    'The file contains commands this app does not allow (for example a different unit system, relative moves or unknown codes).')
  // 2. preamble / ending
  const firstCut = segs.find(s => s.kind !== 'rapid')?.lineNo ?? 1e9
  const preOk = parsed.unitsMmBeforeMotion && parsed.absBeforeMotion && parsed.spindleOnLine !== null && parsed.firstMotionLine !== null &&
    parsed.spindleOnLine <= firstCut
  const pyb = (b: boolean) => (b ? 'True' : 'False')
  add('preamble', 'Safe start (mm, absolute, spindle on before cutting) and safe end (spindle off)', preOk && parsed.endsSpindleOff && parsed.ended,
    `G21/G90 first: ${pyb(parsed.unitsMmBeforeMotion && parsed.absBeforeMotion)}, M3 line ${parsed.spindleOnLine ?? 'None'}, ends with M5: ${pyb(parsed.endsSpindleOff)}`,
    'The program does not start or end safely (units, absolute mode, spindle on/off).')
  if (!segs.length) { add('empty', 'Program contains moves', false, 'no moves', 'The program is empty.'); return res }
  const allp = allPoints(parsed)
  const cutp = allPoints(parsed, true)
  // 3. machine travel
  const [tx, ty, tz] = machine.travel_mm
  const [ox, oy] = machine.work_origin_mm
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity, zmin = Infinity, zmax = -Infinity
  for (const [x, y, z] of allp) {
    if (x < xmin) xmin = x; if (x > xmax) xmax = x; if (y < ymin) ymin = y; if (y > ymax) ymax = y; if (z < zmin) zmin = z; if (z > zmax) zmax = z
  }
  xmin += ox; xmax += ox; ymin += oy; ymax += oy
  add('travel', "Everything stays inside the machine's travel",
    xmin >= -1e-6 && xmax <= tx + 1e-6 && ymin >= -1e-6 && ymax <= ty + 1e-6 && zmax - zmin <= tz,
    `X ${fx(xmin, 1)}..${fx(xmax, 1)}, Y ${fx(ymin, 1)}..${fx(ymax, 1)}, Z ${fx(zmin, 1)}..${fx(zmax, 1)} (travel ${fx(tx, 0)} x ${fx(ty, 0)} x ${fx(tz, 0)})`,
    `The job would move the machine outside its ${fx(tx, 0)} x ${fx(ty, 0)} mm work area. Use a smaller part.`)
  // 4. stays on stock
  const r = tool.diameter / 2 + 0.01
  const [sx, sy] = ctx.stock
  const below = cutp.filter(p => p[2] < -1e-6)
  const ok4 = !below.length || below.every(p => p[0] >= -r && p[0] <= sx + r && p[1] >= -r && p[1] <= sy + r)
  add('on_stock', 'Cutting stays on the board', ok4, `board ${fx(sx, 1)} x ${fx(sy, 1)} mm, bit radius ${fx(tool.diameter / 2, 2)}`,
    'The bit would cut outside the edge of the board. Use a bigger board or a smaller part.')
  // 5. depth vs stock + spoilboard
  const lim = T + machine.spoilboard_allowance_mm
  add('max_depth', 'Never cuts deeper than the board plus a little spoilboard', zmin >= -lim - 1e-6, `deepest Z ${fx(zmin, 2)} mm, limit ${fx(-lim, 2)} mm`,
    `The job would cut ${fx(-zmin, 1)} mm deep, deeper than the ${fx(T, 1)} mm board plus the spoilboard allowance (${pyf(machine.spoilboard_allowance_mm)} mm).`)
  // 6. flute length
  const depth = Math.max(0, -zmin)
  add('flute_length', "Cut depth is within the bit's cutting length", depth <= tool.flute_length + 1e-6,
    `${fx(depth, 2)} mm deep vs ${pyf(tool.flute_length)} mm flutes`,
    `This job cuts ${fx(depth, 1)} mm deep but the ${tool.name} can only cut ${fx(tool.flute_length, 1)} mm deep. Use a thinner board or a longer bit.`)
  // 7. stickout / holder clearance
  add('stickout', 'The bit sticks out far enough that the holder will not touch the board', tool.stickout >= depth + 3 && tool.stickout >= tool.flute_length,
    `stickout ${pyf(tool.stickout)} mm vs depth ${fx(depth, 2)} + 3 mm clearance`,
    'The bit does not stick out of the collet far enough for this depth; the collet nut could hit the board.')
  // 8. feeds
  const feeds = segs.filter(s => s.kind !== 'rapid').map(s => s.feed)
  const mx = feeds.length ? Math.max(...feeds) : 0, mn = feeds.length ? Math.min(...feeds) : 0
  add('feed_max', 'Feed rates are within the machine limit', feeds.length > 0 && mn > 0 && mx <= machine.max_feed_mm_min + 1e-6,
    `F ${fx(mn, 0)}..${fx(mx, 0)} (machine max ${fx(machine.max_feed_mm_min, 0)})`, 'A feed rate is zero or faster than the machine can safely move.')
  // 9. rapids only in free air
  const badR = segs.filter(s => s.kind === 'rapid' && Math.min(s.p0[2], s.p1[2]) < -1e-6 && (segXYLen(s) > 1e-6 || s.p1[2] < s.p0[2] - 1e-6))
  add('rapids', 'Fast (G0) moves happen only above the board', !badR.length, !badR.length ? 'all G0 moves are at Z >= 0 or straight up' : `line ${badR[0]!.lineNo}`,
    'A fast move would rush the bit through the wood.')
  // 10. spindle on while cutting
  const badS = segs.filter(s => s.kind !== 'rapid' && !s.spindle)
  add('spindle', 'Spindle is on for every cutting move', !badS.length, !badS.length ? 'M3 precedes all feed moves' : `line ${badS[0]!.lineNo}`,
    'The program tries to cut with the spindle off.')
  // 11. rpm
  const [lo, hi] = machine.spindle_rpm
  const rp = parsed.spindleRpms
  add('rpm', "Spindle speed within the spindle's range", rp.length > 0 && rp.every(v => lo <= v && v <= hi),
    `S ${fx(rp.length ? Math.min(...rp) : 0, 0)}..${fx(rp.length ? Math.max(...rp) : 0, 0)} (range ${lo}-${hi})`,
    `The spindle speed must be between ${lo} and ${hi} rpm.`)
  // 12. step-down per pass (material-aware, from the simulation)
  if (ctx.sim) {
    const eng = Math.max(ctx.sim.max_engagement, ctx.sim.max_plunge_into_stock)
    add('step_down', 'Each pass removes no more than the allowed depth of cut', eng <= fs.doc * 1.05 + 0.02,
      `deepest single-pass engagement ${fx(eng, 2)} mm vs DOC ${pyf(fs.doc)} mm (line ${ctx.sim.worst_line})`,
      `A pass would take ${fx(eng, 1)} mm in one go; the safe limit for this bit and material is ${pyf(fs.doc)} mm.`)
  }
  // 13. ramp / plunge rate
  let worstAngle = 0
  let badRamp: (typeof segs)[number] | null = null, badPlunge: (typeof segs)[number] | null = null
  const surface = (ctx.plan_ops ?? []).some(o => o.kind === 'finish3d' || o.kind === 'rest3d')
  for (const s of segs) {
    if (s.kind === 'rapid') continue
    const dz = s.p0[2] - s.p1[2]
    if (dz <= 1e-6 || s.p1[2] >= 0) continue
    if (surface && s.p0[2] <= 1e-3) continue          // surface-following moves (into roughed wood) are judged by the step-down simulation; entries from the air still count
    const xy = segXYLen(s)
    if (xy >= 1e-6 && xy < 0.05 && dz < 0.01) continue
    if (xy < 1e-6) {
      if (s.feed > Math.min(fs.plunge, machine.max_plunge_mm_min) * 1.01 + 1e-6 && !badPlunge) badPlunge = s
    } else {
      const ang = (Math.atan2(dz, xy) * 180) / Math.PI
      worstAngle = Math.max(worstAngle, ang)
      if ((ang > machine.max_ramp_deg + 1e-6 || s.feed > fs.feed + 1e-6) && !badRamp) badRamp = s
    }
  }
  add('ramp_plunge', 'Bit enters the wood by a gentle ramp/helix or a slow plunge', !badRamp && !badPlunge,
    `steepest ramp ${fx(worstAngle, 1)}° (limit ${pyf(machine.max_ramp_deg)}°), plunge limit ${fx(Math.min(fs.plunge, machine.max_plunge_mm_min), 0)} mm/min`,
    'The bit would dive into the wood too steeply or too fast.')
  // 14. arcs valid for GRBL
  const badArc = segs.filter(s => s.kind === 'arc' && s.radiusErr > 0.005 &&
    (s.radiusErr > 0.5 || s.radiusErr > 0.001 * Math.hypot(s.p0[0] - s.center![0], s.p0[1] - s.center![1])))
  add('arcs', 'All arcs (G2/G3) are valid for the controller', !badArc.length,
    !badArc.length ? `${segs.filter(s => s.kind === 'arc').length} arcs` : `line ${badArc[0]!.lineNo}`,
    'An arc in the file is inconsistent and the controller would reject it mid-job.')
  // 15. unreachable detail (warning)
  const un = ctx.unreachable ?? {}
  const worst = Math.max(0, ...Object.values(un))
  add('unreachable', 'Fine detail is not narrower than the bit', worst <= 1.0,
    Object.keys(un).length ? `worst unreachable area ${fx(worst, 1)}%` : 'nothing unreachable',
    `About ${fx(worst, 1)}% of the carved area is too narrow for this bit (e.g. tight corners of letters) and will be left a little rough.`, true)
  // 16. simulation: rapids that gouge
  if (ctx.sim) add('sim_rapids', 'Simulation: no fast move ploughs through the board', ctx.sim.rapid_cuts === 0, `${ctx.sim.rapid_cuts} gouging rapids`,
    'The simulation shows a fast move cutting into the wood.')
  // 17. holding tabs on through cuts (warning)
  if (ctx.expect_tabs) {
    const hasTab = (ctx.plan_ops ?? []).some(o => o.kind === 'profile_outside' && (o.tabs ?? 0) >= 3)
    add('tabs', 'Through-cut part is held by tabs', hasTab, hasTab ? 'tabs on the outside profile' : 'no tabs',
      'The part is cut completely free and could move or be thrown by the bit.', true)
  }
  // 18. advanced material
  if (ctx.material?.advanced) add('material', 'Material is a standard shop material', false, ctx.material.name,
    `${ctx.material.name} is an advanced material: clamp rigidly, use lubricant or an air blast and watch the first cuts.`, true)
  return res
}

export interface CheckSummary { ok: boolean; n_pass: number; n_warn: number; n_fail: number; blocking_reasons: string[]; warnings: string[]; by_program?: Record<string, CheckSummary> }

export function summarize(results: CheckResult[]): CheckSummary {
  const fails = results.filter(r => r.status === 'fail'), warns = results.filter(r => r.status === 'warn')
  return { ok: !fails.length, n_pass: results.filter(r => r.status === 'pass').length, n_warn: warns.length, n_fail: fails.length,
    blocking_reasons: fails.map(r => r.plain || r.name), warnings: warns.map(r => r.plain || r.name) }
}
