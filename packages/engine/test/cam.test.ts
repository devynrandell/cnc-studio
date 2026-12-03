import { expect, test } from 'bun:test'
import gold from './golden/cam.json'
import { Region } from '../src/geom'
import { Library } from '../src/library'
import { camOptions, planCam } from '../src/cam/planner'
import { analysisFrom } from './helpers/analysis'
import { verifyPlan } from '../src/jobs'

const lib = new Library()
for (const [name, g] of Object.entries(gold as Record<string, any>)) {
  test(`CAM matches Python: ${name}`, () => {
    const opts = camOptions(g.opts)
    const t0 = performance.now()
    const plan = planCam(analysisFrom(g.analysis), g.meta, lib, opts)
    const vj = verifyPlan(plan, lib, opts)
    const ms = performance.now() - t0
    const want = g.result
    expect(plan.operations).toEqual(want.ops)
    expect(plan.stock.map(v => +v.toFixed(3))).toEqual(want.stock.map((v: number) => +v.toFixed(3)))
    expect(plan.warnings).toEqual(want.warnings)
    expect(plan.programs.map(p => p.tool.key)).toEqual(want.programs.map((p: any) => p.tool))
    plan.programs.forEach((p, i) => {
      const w = want.programs[i]
      expect(p.est_time_s / w.est).toBeLessThan(1.08)  // never meaningfully slower than the Python planner
      const norm = (s: string) => s.replace(/peck drill [0-9.]+ mm/, 'peck drill N mm')
      expect(p.ops.map(o => norm(o.op))).toEqual(w.ops.map((o: any) => norm(o.op)))
    })
    for (const [k, v] of Object.entries(want.unreachable)) expect(Math.abs((plan.unreachable[k] ?? -99) - (v as number))).toBeLessThan(0.5)
    expect(vj.summary.ok).toBe(want.summary.ok)
    expect(vj.summary.n_fail).toBe(want.summary.n_fail)
    expect(vj.summary.n_warn).toBe(want.summary.n_warn)
    expect(vj.design_match.overcut_pct).toBeLessThan(0.3)
    console.log(name, Math.round(ms), 'ms', vj.design_match, plan.programs.map(p => Math.round(p.est_time_s)), want.programs.map((p: any) => Math.round(p.est)))
  }, 60000)
}
