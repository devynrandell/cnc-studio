// Spec -> validated part: template (or the CAD workspace), analysed and checked against the machine.
import { compileModel, type CadModel } from './cad'
import type { Library } from './library'
import { analyzePart, checkFeaturesInside, validateAnalysis, type Design, type FullAnalysis } from './part'
import { buildDesign, prepareSpec, type Spec } from './templates'

export interface BuiltPart { spec: Spec; design: Design; analysis: FullAnalysis; warnings: string[] }

export function buildPart(spec: Spec, lib: Library): BuiltPart {
  let design: Design, norm: Spec
  if (spec.cad) {
    const c = compileModel(spec.cad as CadModel)
    design = c
    norm = { ...spec, width_mm: c.bbox[0], length_mm: c.bbox[1], thickness_mm: c.bbox[2] }
  } else {
    const d = buildDesign(spec)
    design = d
    norm = d.spec
  }
  return finishPart(norm, design, lib)
}

export function finishPart(spec: Spec, design: Design, lib: Library): BuiltPart {
  const a = analyzePart(design.part)
  const m = lib.machine
  validateAnalysis(a, design.expected_bbox, m.travel_mm, m.stock_margin_mm)
  const warnings = [...a.warnings, ...checkFeaturesInside(a)]
  return { spec, design, analysis: a, warnings }
}

export { prepareSpec }
