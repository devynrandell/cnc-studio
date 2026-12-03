import { Region } from '../../src/geom'
import type { Analysis } from '../../src/cam/planner'

const R = (ps: any[]) => Region.fromPolygons(ps.map((p: any) => ({ outer: p.outer, holes: p.holes })))
export function analysisFrom(a: any): Analysis {
  return { thickness: a.thickness, outline: R(a.outline), through_holes: a.through_holes.map(R), pockets: a.pockets.map(([z, p]: any) => [z, R(p)]), warnings: a.warnings }
}
