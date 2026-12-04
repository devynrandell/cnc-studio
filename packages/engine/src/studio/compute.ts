// The heavy, pure steps of the app. Plain data in, plain data out, so they can run in a Web Worker.
import { describeSpec } from '../agent'
import { compileModel, type CadModel } from '../cad'
import { camOptions, CamError, type CamOptions } from '../cam/planner'
import { planRelief } from '../cam/relief'
import { finishPart, buildPart, type BuiltPart } from '../design'
import { exportDxf, exportSvg, partStl } from '../exports'
import type { FeedOverride } from '../feeds'
import { parseGcode } from '../gcode'
import type { RGBA } from '../image'
import { jobReport, humanSummary, verifyPlan, type VerifiedJob } from '../jobs'
import { Library, type LibraryData } from '../library'
import { designMeta } from '../part'
import { encodePng } from '../png'
import { renderPreview, renderThumbnail } from '../preview'
import { makeRelief, reliefFromJSON, reliefStl, reliefToJSON, shadedRelief, type ReliefOptions } from '../relief'
import { planCam } from '../cam/planner'
import { setMachineLimits, setMaxThrough, type Spec } from '../templates'
import { traceImage, traceSketchPaths, traceSvg, type TraceOptions } from '../trace'
import { fmtDual } from '../units'
import { pyRound } from '../util'

export type ReliefJSON = ReturnType<typeof reliefToJSON>
export interface Dims { width_mm: number; length_mm: number; thickness_mm: number; display: { width: string; length: string; thickness: string } }
export interface DesignOut { spec: Spec; dims: Dims; summary: string; warnings: string[]; stl: ArrayBuffer; dxf: string; svg: string }

export function libraryFrom(d: Partial<LibraryData> | null | undefined): Library {
  const lib = Library.fromJSON(d)
  setMaxThrough(lib.maxThroughMm())
  setMachineLimits(lib.machine.travel_mm, lib.machine.stock_margin_mm)
  return lib
}

export function dimsOf(x: number, y: number, z: number): Dims {
  return { width_mm: pyRound(x, 2), length_mm: pyRound(y, 2), thickness_mm: pyRound(z, 2), display: { width: fmtDual(x), length: fmtDual(y), thickness: fmtDual(z) } }
}

export function designOut(b: BuiltPart, summary?: string): DesignOut {
  const [x0, y0, z0, x1, y1, z1] = b.analysis.bbox
  return { spec: b.spec, dims: dimsOf(x1 - x0, y1 - y0, z1 - z0), summary: summary ?? describeSpec(b.spec), warnings: b.warnings,
    stl: partStl(b.design.part), dxf: exportDxf(b.analysis), svg: exportSvg(b.analysis) }
}

/** A spec (template, sketch or CAD) -> the checked part and its files. */
export function designFromSpec(spec: Spec, libData: Partial<LibraryData> | null): DesignOut {
  const lib = libraryFrom(libData)
  if (spec.cad) return cadDesign(spec.cad as CadModel, libData, spec)
  return designOut(buildPart(spec, lib))
}

/** The CAD workspace: model -> spec + part. */
export function cadDesign(model: CadModel, libData: Partial<LibraryData> | null, base?: Spec): DesignOut {
  const lib = libraryFrom(libData)
  const comp = compileModel(model)
  const mat = lib.resolveMaterial(model.material ?? 'hardwood').key
  const spec: Spec = { ...(base ?? {}), object_type: 'custom', title: 'CAD part', material: mat, thickness_mm: comp.bbox[2], width_mm: comp.bbox[0], length_mm: comp.bbox[1],
    cad: model as any, provenance: { object_type: 'cad' }, sketch_paths: [], text_style: 'pocket' }
  const built = finishPart(spec, comp, lib)
  const out = designOut(built, comp.summary)
  out.warnings = [...comp.notes, ...built.warnings]
  return out
}

export function cadPreview(model: CadModel) { const c = compileModel(model); return { summary: c.summary, bbox: c.bbox, notes: c.notes } }

export interface CamBody {
  material?: string | null; tabs?: boolean; tab_count?: number | null; tab_width?: number; tab_height?: number; stock_margin?: number | null; ramp_deg?: number
  through_extra?: number; pocket_tool?: string | null; profile_tool?: string | null; engrave_tool?: string | null; feed_overrides?: Record<string, FeedOverride>
  detail?: 'fine' | 'normal' | 'fast'; op_order?: string[] | null; skip_ops?: string[]; include_toolpath?: boolean
}
export interface CamIn { spec: Spec; relief?: ReliefJSON | null; body: CamBody; material: string; projectName: string; libData: Partial<LibraryData> | null }
export interface CamOut {
  ok: boolean; summary: string; report: ReturnType<typeof jobReport>; gcode: Record<string, string>; preview: Uint8Array; thumbnail: Uint8Array
  blocking_reasons: string[]; warnings: string[]
}

function check(n: number | undefined | null, lo: number, hi: number, what: string) {
  if (n != null && !(n >= lo && n <= hi)) throw new CamError(`Please check ${what}: it must be between ${lo} and ${hi}.`)
}

export async function runCam(i: CamIn, onProgress?: (f: number, what: string) => void): Promise<CamOut> {
  const lib = libraryFrom(i.libData)
  const b = i.body
  check(b.tab_count, 0, 12, 'the number of tabs'); check(b.tab_width, 2, 40, 'the tab width'); check(b.tab_height, 0.5, 15, 'the tab height')
  check(b.stock_margin, 3, 100, 'the stock margin'); check(b.ramp_deg, 0.5, 30, 'the ramp angle'); check(b.through_extra, 0, 2, 'the cut-through depth')
  for (const k of Object.keys(b.feed_overrides ?? {})) if (!lib.tools.has(k)) throw new CamError(`Unknown bit '${k}' in your speeds and feeds.`)
  const opts: CamOptions = camOptions({ material: i.material, project_name: i.projectName, feed_overrides: b.feed_overrides ?? {}, skip_ops: b.skip_ops ?? [],
    ramp_deg: b.ramp_deg ?? 3, pocket_tool: b.pocket_tool ?? null, engrave_tool: b.engrave_tool ?? null,
    ...(i.relief ? { tabs: false } : { tabs: b.tabs ?? true, tab_count: b.tab_count ?? null, tab_width: b.tab_width ?? 8, tab_height: b.tab_height ?? 2.5,
      stock_margin: b.stock_margin ?? null, through_extra: b.through_extra ?? 0.3, profile_tool: b.profile_tool ?? null, op_order: b.op_order ?? null }) })
  let vj: VerifiedJob, summary: string
  const matLabel = i.spec.material_label || i.material
  if (i.relief) {
    const r = reliefFromJSON(i.relief)
    const plan = planRelief(r, lib, opts, b.detail ?? 'normal', (f, w) => onProgress?.(f * 0.8, w))
    onProgress?.(0.82, 'Checking every move in the simulator')
    vj = verifyPlan(plan, lib, opts)
    summary = humanSummary(`3D carving ${r.width.toFixed(0)} x ${r.length.toFixed(0)} mm`, plan, r.thickness, matLabel)
  } else {
    onProgress?.(0.05, 'Building the part')
    const built = i.spec.cad ? (() => { const c = compileModel(i.spec.cad as CadModel); return finishPart(i.spec, c, lib) })() : buildPart(i.spec, lib)
    onProgress?.(0.15, 'Planning toolpaths')
    const plan = planCam(built.analysis, designMeta(built.design), lib, opts)
    onProgress?.(0.5, 'Checking every move in the simulator')
    vj = verifyPlan(plan, lib, opts)
    summary = humanSummary(describeSpec(i.spec), plan, built.analysis.thickness, matLabel)
  }
  onProgress?.(0.92, 'Drawing the preview')
  const plan = vj.plan
  const parsed = plan.programs.map((p, k) => [p.filename, p.tool.name, vj.parsed[k] ?? parseGcode(p.gcode)] as [string, string, ReturnType<typeof parseGcode>])
  const pv = renderPreview(vj.sim.H, vj.sim.nx, vj.sim.ny, vj.sim.res, plan.stock, parsed)
  const th = renderThumbnail(vj.sim.H, vj.sim.nx, vj.sim.ny, vj.sim.res, plan.stock)
  const report = jobReport(vj)
  report.files = [...report.files, 'toolpath.json', 'preview.png', 'thumbnail.png']
  const out: CamOut = { ok: vj.summary.ok, summary, report, gcode: Object.fromEntries(plan.programs.map(p => [p.filename, p.gcode])),
    preview: await encodePng(pv.data, pv.width, pv.height), thumbnail: await encodePng(th.data, th.width, th.height),
    blocking_reasons: vj.summary.blocking_reasons, warnings: [...vj.summary.warnings, ...report.warnings] }
  onProgress?.(1, 'Done')
  return out
}

export interface ReliefOut { relief: ReliefJSON; preview: Uint8Array; stl: ArrayBuffer; width: number; length: number; max_depth: number }
export async function runRelief(img: RGBA, o: ReliefOptions, previewPx = 700): Promise<ReliefOut> {
  const r = makeRelief(img, o)
  const sh = shadedRelief(r, previewPx)
  return { relief: reliefToJSON(r), preview: await encodePng(sh.data, sh.width, sh.height), stl: reliefStl(r), width: r.width, length: r.length, max_depth: r.max_depth }
}
export async function reliefFiles(j: ReliefJSON, thickness?: number) {
  const r = reliefFromJSON(j)
  if (thickness != null) r.thickness = thickness
  const sh = shadedRelief(r, 400)
  return { relief: reliefToJSON(r), stl: reliefStl(r), thumbnail: await encodePng(sh.data, sh.width, sh.height) }
}

export function runTrace(img: RGBA, o: TraceOptions, strokeOnly: boolean, mode: 'outline' | 'filled') {
  const t = traceImage(img, o)
  return { svg: traceSvg(t, strokeOnly), notes: t.notes, reminder: t.reminder, shapes: t.polygons.length, width_mm: pyRound(t.width_mm, 1), height_mm: pyRound(t.height_mm, 1),
    paths: traceSketchPaths(t), mode }
}

/** Everything the worker exposes. */
export const COMPUTE = { designFromSpec, cadDesign, cadPreview, runCam, runRelief, reliefFiles, runTrace }
export type ComputeApi = { [K in keyof typeof COMPUTE]: (...a: Parameters<(typeof COMPUTE)[K]>) => Promise<Awaited<ReturnType<(typeof COMPUTE)[K]>>> }
