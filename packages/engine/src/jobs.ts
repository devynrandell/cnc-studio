// CAM + verification pipeline: plan -> parse the G-code back -> simulate -> safety checks -> report and previews.
import { planCam, planReport, totalTimeS, type Analysis, type CamOptions, type CamPlan, type DesignMeta } from './cam/planner'
import { parseGcode, segLength, segPoints, type Parsed } from './gcode'
import type { Library, MachineProfile } from './library'
import { runChecks, summarize, type CheckResult, type CheckSummary } from './safety'
import { chooseRes, designTarget, simDeepest, simulate, type SimEvent, type SimResult } from './sim'
import { fmtDual } from './units'
import { fx, pyRound } from './util'

export interface VerifiedJob {
  plan: CamPlan
  parsed: Parsed[]
  sim: SimResult
  checks: Record<string, CheckResult[]>
  job_checks: CheckResult[]
  summary: CheckSummary
  design_match: Record<string, number>
}
export const jobOk = (v: VerifiedJob) => v.summary.ok

/** Compare the simulated surface with the intended design where the design is known and flat. */
export function designMatch(plan: CamPlan, sim: SimResult): [Record<string, number>, CheckResult | null] {
  const { H, nx, ny, res } = sim
  const target = designTarget(plan, res, nx, ny)
  const k = Math.round(0.8 / res) + 1
  const N = nx * ny
  const flat = new Uint8Array(N)
  for (let i = 0; i < N; i++) flat[i] = Number.isNaN(target[i]!) ? 0 : 1
  // np.roll by (dy, dx) with wrap-around
  for (const [dy, dx] of [[0, k], [0, -k], [k, 0], [-k, 0]] as [number, number][]) {
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const idx = j * nx + i
        if (!flat[idx]) continue
        const sj = ((j - dy) % ny + ny) % ny, si = ((i - dx) % nx + nx) % nx
        const t2 = target[sj * nx + si]!, t = target[idx]!
        if (!(Math.abs(t2 - t) < 1e-3)) flat[idx] = 0
      }
  }
  for (const [x, y, r] of plan.tab_zones) {
    const rr = (r + 12) ** 2
    const j0 = Math.max(0, Math.floor((y - r - 12) / res) - 1), j1 = Math.min(ny - 1, Math.ceil((y + r + 12) / res) + 1)
    const i0 = Math.max(0, Math.floor((x - r - 12) / res) - 1), i1 = Math.min(nx - 1, Math.ceil((x + r + 12) / res) + 1)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if ((i * res - x) ** 2 + (j * res - y) ** 2 <= rr) flat[j * nx + i] = 0
  }
  let n = 0, over = 0, under = 0, minDiff = Infinity
  for (let i = 0; i < N; i++) {
    if (!flat[i]) continue
    n++
    const d = H[i]! - target[i]!
    if (d < -0.15) over++
    if (d > 0.25) under++
    if (d < minDiff) minDiff = d
  }
  if (!n) return [{}, null]
  const stats = { overcut_pct: pyRound((100 * over) / n, 3), undercut_pct: pyRound((100 * under) / n, 3), max_overcut_mm: minDiff < 0 ? pyRound(-minDiff, 3) : 0 }
  const ok = stats.overcut_pct < 0.3 && stats.undercut_pct < 3.0
  return [stats, { id: 'design_match', name: 'Simulated result matches the design', status: ok ? 'pass' : 'warn',
    detail: `overcut ${stats.overcut_pct}% undercut ${stats.undercut_pct}% of checked area`,
    plain: ok ? '' : 'The simulated result differs from the 3D model in places (rough areas or over-cut).' }]
}

export function verifyPlan(plan: CamPlan, lib: Library, opts: CamOptions): VerifiedJob {
  const parsed = plan.programs.map(p => parseGcode(p.gcode))
  const res = chooseRes(plan.stock), snx = Math.trunc(plan.stock[0] / res) + 2, sny = Math.trunc(plan.stock[1] / res) + 2
  const sim = simulate(parsed.map((pr, i) => [pr, plan.programs[i]!.tool]), plan.stock, res,
    { machine: lib.machine, docs: plan.programs.map(p => p.fs.doc), target: designTarget(plan, res, snx, sny) })
  const checks: Record<string, CheckResult[]> = {}
  plan.programs.forEach((p, i) => {
    const unreach: Record<string, number> = {}
    for (const o of p.ops) if (o.kind === 'pocket') unreach[o.op] = o.unreachable_pct ?? 0
    checks[p.filename] = runChecks(parsed[i]!, { tool: p.tool, fs: p.fs, stock: plan.stock, machine: lib.machine, material: plan.material, plan_ops: p.ops,
      unreachable: unreach, plan_warnings: plan.warnings, sim: sim.progs[i], expect_tabs: opts.tabs && p.has_outline_cut })
  })
  const [stats, dm] = designMatch(plan, sim)
  const jobChecks: CheckResult[] = dm ? [dm] : []
  for (const [k, v] of Object.entries(plan.unreachable))
    if (k.startsWith('hole') && v >= 100) jobChecks.push({ id: 'hole_skipped', name: 'Every hole can be made with the available bits', status: 'warn', detail: k,
      plain: 'A hole is smaller than the smallest bit and will not be cut.' })
  const all = [...Object.values(checks).flat(), ...jobChecks]
  const summary = summarize(all)
  summary.by_program = Object.fromEntries(Object.entries(checks).map(([f, cs]) => [f, summarize(cs)]))
  return { plan, parsed, sim, checks, job_checks: jobChecks, summary, design_match: stats }
}

/** '6 in round coaster, walnut 3/4 in, initials 2 mm deep, about 2 min, 1 bit' */
export function humanSummary(specSummary: string, plan: CamPlan, thickness: number, materialLabel: string, text?: string | null, textDepth?: number | null) {
  const mins = Math.max(1, pyRound(totalTimeS(plan) / 60))
  const bits = plan.programs.length
  const parts = [specSummary, `${materialLabel} ${fmtDual(thickness)}`]
  if (text) parts.push(textDepth ? `'${text}' ${fx(textDepth, 1)} mm deep` : `'${text}'`)
  parts.push(`about ${mins} min`)
  parts.push(`${bits} bit${bits !== 1 ? 's' : ''}`)
  return parts.join(', ')
}

export const TOOL_COLORS = ['#1f77b4', '#d62728', '#2ca02c', '#9467bd', '#ff7f0e']

/** Compact data for the 3D/2D viewer. kind per point: 0 rapid, 1 cut, 2 ramp/plunge (descending cut). */
export interface ToolpathExtra {
  mode?: 'router' | 'laser' | 'plasma'
  /** per program: the bit's real shape (routers and mills) */
  bits?: (Record<string, unknown> | null)[]
  /** problems the cut simulation found, timed on the same clock as the playback */
  events?: SimEvent[]
  kerf_mm?: number
}
export function toolpathJson(parsed: [string, string, Parsed][], machine: MachineProfile, stock: [number, number, number], maxPoints = 60000, extra: ToolpathExtra = {}) {
  const progs: any[] = []
  let tTotal = 0
  const r3 = (p: number[]) => p.map(v => pyRound(v, 3))
  parsed.forEach(([fname, toolName, p], pi) => {
    let pts: number[][] = [], kinds: number[] = [], times: number[] = [], power: number[] = []
    const laser = extra.mode === 'laser', sMax = machine.laser?.s_max || 1000
    let t = 0
    let last: number[] | null = null
    for (const s of p.segs) {
      const poly = s.kind === 'arc' ? segPoints(s, 0.05) : [s.p0, s.p1]
      if ((last === null || Math.hypot(last[0]! - poly[0]![0], last[1]! - poly[0]![1], last[2]! - poly[0]![2]) > 1e-6) && !pts.length) {
        pts.push(r3(poly[0]!)); kinds.push(0); times.push(pyRound(t, 3)); if (laser) power.push(0)
      }
      const L = segLength(s)
      const speed = (s.kind === 'rapid' ? machine.rapid_mm_min : Math.max(s.feed, 1)) / 60
      const dur = L > 0 ? (L / speed) * 1.12 : 0
      const cum = [0]
      for (let k = 1; k < poly.length; k++) cum.push(cum[k - 1]! + Math.hypot(poly[k]![0] - poly[k - 1]![0], poly[k]![1] - poly[k - 1]![1], poly[k]![2] - poly[k - 1]![2]))
      const tot = cum[cum.length - 1]! > 0 ? cum[cum.length - 1]! : 1
      const kind = s.kind === 'rapid' ? 0 : s.p1[2] < s.p0[2] - 1e-6 ? 2 : 1
      const pw = laser && s.kind !== 'rapid' ? pyRound(Math.min(1, Math.max(0, s.rpm / sMax)), 3) : 0
      for (let k = 1; k < poly.length; k++) { pts.push(r3(poly[k]!)); kinds.push(kind); times.push(pyRound(t + (dur * cum[k]!) / tot, 3)); if (laser) power.push(pw) }
      t += dur
      last = poly[poly.length - 1]!
    }
    if (pts.length > maxPoints) {
      const step = Math.ceil(pts.length / maxPoints)
      const keep = pts.map((_, i) => i).filter(i => i % step === 0 || i === pts.length - 1 || (i && kinds[i] !== kinds[i - 1]))
      pts = keep.map(i => pts[i]!); kinds = keep.map(i => kinds[i]!); times = keep.map(i => times[i]!); if (laser) power = keep.map(i => power[i]!)
    }
    progs.push({ file: fname, tool: toolName, color: TOOL_COLORS[pi % TOOL_COLORS.length], points: pts, kinds, times, duration_s: pyRound(t, 1),
      ...(laser ? { power } : {}), bit: extra.bits?.[pi] ?? null, events: (extra.events ?? []).filter(e => e.prog === pi) })
    tTotal += t
  })
  return { unit: 'mm', mode: extra.mode ?? 'router', kerf_mm: extra.kerf_mm ?? null, stock: [...stock], programs: progs, duration_s: pyRound(tTotal, 1), kind_legend: { 0: 'rapid', 1: 'cut', 2: 'ramp / plunge' } }
}

/** Shaded wood-coloured RGBA image of a height map (row 0 at the top = largest y). */
export function shadeHeightmap(H: Float32Array, nx: number, ny: number, res: number, depthRange?: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(nx * ny * 4)
  let lo = 0
  for (const v of H) if (v < lo) lo = v
  const range = depthRange ?? Math.max(1, -lo)
  const lx = -0.5, ly = 0.6, lz = 0.62
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const h = H[j * nx + i]!
      const hx = H[j * nx + Math.min(nx - 1, i + 1)]! - H[j * nx + Math.max(0, i - 1)]!
      const hy = H[Math.min(ny - 1, j + 1) * nx + i]! - H[Math.max(0, j - 1) * nx + i]!
      const nxv = -hx / (2 * res), nyv = -hy / (2 * res)
      const nl = Math.hypot(nxv, nyv, 1)
      const lam = Math.max(0.25, (nxv * lx + nyv * ly + lz) / nl)
      const d = Math.min(1, -h / range)
      const base = [222 - 70 * d, 184 - 75 * d, 135 - 70 * d]
      const o = ((ny - 1 - j) * nx + i) * 4
      out[o] = base[0]! * lam * 1.15; out[o + 1] = base[1]! * lam * 1.15; out[o + 2] = base[2]! * lam * 1.15; out[o + 3] = 255
    }
  return out
}

export interface JobReport extends ReturnType<typeof planReport> {
  ok: boolean
  summary: CheckSummary
  design_match: Record<string, number>
  sim_deepest_mm: number
  checks: Record<string, CheckResult[]>
  job_checks: CheckResult[]
  events: SimEvent[]
  files: string[]
  created: number
}

export function jobReport(vj: VerifiedJob): JobReport {
  return { ...planReport(vj.plan), ok: vj.summary.ok, summary: vj.summary, design_match: vj.design_match, sim_deepest_mm: pyRound(simDeepest(vj.sim), 3),
    checks: vj.checks, job_checks: vj.job_checks, files: vj.plan.programs.map(p => p.filename), created: Date.now() / 1000, events: vj.sim.events ?? [] }
}

export function runCamPipeline(analysis: Analysis, meta: DesignMeta, lib: Library, opts: CamOptions): [VerifiedJob, JobReport] {
  const plan = planCam(analysis, meta, lib, opts)
  const vj = verifyPlan(plan, lib, opts)
  return [vj, jobReport(vj)]
}
