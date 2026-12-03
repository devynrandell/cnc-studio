import { expect, test } from 'bun:test'
import { makeRelief } from '../src/relief'
import { planRelief } from '../src/cam/relief'
import { camOptions } from '../src/cam/planner'
import { verifyPlan } from '../src/jobs'
import { Library } from '../src/library'
import { loadRgba } from './helpers/rgba'

const lib = new Library()
const cases: [string, number, number, string][] = [['picture', 150, 10, 'fine'], ['picture', 150, 5, 'fast'], ['landscape', 240, 8, 'normal']]
for (const [name, w, dep, det] of cases) {
  test(`relief carving passes every safety check: ${name} ${w} mm, ${dep} mm deep, ${det}`, () => {
    const r = makeRelief(loadRgba(name), { width_mm: w, depth_mm: dep, thickness_mm: 19.05, border_mm: name === 'picture' ? 6 : 10 })
    expect(r.max_depth).toBeGreaterThan(dep * 0.9)
    const opts = camOptions({ material: 'hardwood', tabs: false })
    const t0 = performance.now()
    const plan = planRelief(r, lib, opts, det)
    const t1 = performance.now()
    const vj = verifyPlan(plan, lib, opts)
    const fails = Object.values(vj.checks).flat().filter(c => c.status === 'fail').map(c => `${c.name}: ${c.detail}`)
    console.log(name, w, dep, det, 'plan', Math.round(t1 - t0), 'ms, verify', Math.round(performance.now() - t1), 'ms', plan.programs.map(p => [p.tool.key, Math.round(p.est_time_s / 60) + ' min',
      vj.sim.progs[p.index - 1]!.max_engagement.toFixed(2), vj.sim.progs[p.index - 1]!.max_plunge_into_stock.toFixed(2)]), fails)
    expect(fails).toEqual([])
    expect(plan.operations.map(o => o.kind)).toContain('finish3d')
  }, 900000)
}
