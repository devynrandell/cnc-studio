// The heavy, pure steps of the app. Plain data in, plain data out, so they can run in a Web Worker.
import { describeSpec } from '../agent'
import { compileModel, type CadModel } from '../cad'
import { camOptions, CamError, type CamOptions } from '../cam/planner'
import { planRelief } from '../cam/relief'
import { finishPart, buildPart, type BuiltPart } from '../design'
import { chamferedLayers, exportDxf, exportSvg, partStl } from '../exports'
import type { FeedOverride } from '../feeds'
import { parseGcode } from '../gcode'
import type { RGBA } from '../image'
import { jobReport, humanSummary, verifyPlan, type VerifiedJob } from '../jobs'
import { Library, type LibraryData, type MachineProfile } from '../library'
import { bedCentre, importModel, layerSlicer, parseStl, placeMesh, planPrint, printMesh, printPreview, PrintError, type Placement, type PrintOptions, type PrintPlan } from '../printer'
import { solidRelief, type SolidReliefOptions } from '../cam/solid'
import { planPlasma, plasmaPreview, PlasmaError, type PlasmaOverride } from '../plasma'
import { laserPreview, laserTestGrid, planLaserDesign, planLaserPhoto, type Gray, type LaserOverride, type LaserPlan, type PhotoMode } from '../laser'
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
  /** plasma only */ plasma_overrides?: PlasmaOverride; through_features?: boolean; lead_in_mm?: number; overcut_mm?: number; copies?: number; part_gap_mm?: number; touch_off?: boolean; switch_offset_mm?: number
  /** laser only */ laser_overrides?: Record<string, LaserOverride>; line_interval_mm?: number; photo_mode?: PhotoMode; invert?: boolean; contrast?: number; brightness?: number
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
/** A 3D CAD solid (binary STL) as a height map for 3D roughing and finishing. */
export async function runSolid(stl: Uint8Array, volume: number | null, o: SolidReliefOptions) {
  const sr = solidRelief(parseStl(stl), volume, o)
  const sh = shadedRelief(sr.relief, 400)
  return { relief: reliefToJSON(sr.relief), thumbnail: await encodePng(sh.data, sh.width, sh.height), part_mm: sr.part_mm, undercut_pct: sr.undercut_pct }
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

// ------------------------------------------------------------------------------------------------ laser
export interface LaserIn {
  spec: Spec; raster?: RasterJSON | null; relief?: ReliefJSON | null; material: string; projectName: string; libData: Partial<LibraryData> | null
  body: CamBody
}
export interface RasterJSON { w: number; h: number; b64: string; width_mm: number }
const b64ToBytes = (b: string) => Uint8Array.from(atob(b), c => c.charCodeAt(0))

function laserReport(plan: LaserPlan, m: MachineProfile) {
  const l = m.laser!
  const tool = `Laser ${l.power_w} W ${(l.source ?? 'diode') === 'co2' ? 'CO2' : (l.source ?? 'diode')}`
  const n = plan.checks.reduce((a, c) => ({ ...a, [`n_${c.status}`]: a[`n_${c.status}` as 'n_pass'] + 1 }), { n_pass: 0, n_warn: 0, n_fail: 0 })
  const ops = plan.ops.filter(o => !o.skipped)
  return {
    stock_mm: plan.stock, origin_offset: [0, 0], material: plan.material.key, est_time_s: plan.est_time_s, warnings: plan.warnings, unreachable: {},
    operations: plan.ops.map(o => ({ id: o.id, kind: o.kind, label: o.label, tool_key: 'laser', tool, skipped: o.skipped })),
    programs: [{ file: plan.filename, tool, tool_key: 'laser', est_time_s: plan.est_time_s, cut_length_mm: plan.burn_len_mm,
      feeds: { rpm: 0, feed: ops[0]?.feed ?? 0, plunge: 0, doc: 0, stepover: 0, chip_load_mm: 0, note: '', source: 'Laser starting points', formula: 'power % and speed per step' },
      ops: ops.map(o => ({ op: `${o.label}: ${o.power_pct}% at ${o.feed} mm/min${o.passes > 1 ? `, ${o.passes} passes` : ''}`, passes: o.passes, kind: o.kind })) }],
    ok: plan.ok, summary: { ok: plan.ok, ...n, blocking_reasons: plan.blocking, warnings: [] }, design_match: null, sim_deepest_mm: 0,
    checks: { [plan.filename]: plan.checks }, job_checks: [], files: [plan.filename, 'preview.png', 'thumbnail.png'], created: Date.now() / 1000,
    laser: { ops: plan.ops, material: plan.material.key, material_name: plan.material.name, burn_m: pyRound(plan.burn_len_mm / 1000, 2) },
  }
}

async function laserOut(plan: LaserPlan, m: MachineProfile, summary: string): Promise<CamOut> {
  const pv = laserPreview(plan, m)
  const th = laserPreview(plan, m, 160)
  return { ok: plan.ok, summary, report: laserReport(plan, m) as any, gcode: { [plan.filename]: plan.gcode },
    preview: await encodePng(pv.data, pv.width, pv.height), thumbnail: await encodePng(th.data, th.width, th.height),
    blocking_reasons: plan.blocking, warnings: plan.warnings }
}

/** Laser job for a project: a 2D design (cut + engrave), an engraved photo, or a 3D carving engraved as a greyscale picture. */
export async function runLaser(i: LaserIn): Promise<CamOut> {
  const lib = libraryFrom(i.libData)
  const m = lib.machine
  const b = i.body
  const opts = { material: i.material, project_name: i.projectName, overrides: b.laser_overrides, skip_ops: b.skip_ops, line_interval_mm: b.line_interval_mm }
  if (i.raster || i.relief) {
    let g: Gray, width: number
    if (i.raster) { g = { w: i.raster.w, h: i.raster.h, data: b64ToBytes(i.raster.b64) }; width = i.raster.width_mm }
    else {
      const r = reliefFromJSON(i.relief!)
      const data = new Uint8Array(r.nx * r.ny)
      for (let j = 0; j < r.ny; j++) for (let x = 0; x < r.nx; x++) data[(r.ny - 1 - j) * r.nx + x] = Math.round(255 * (1 - r.depth[j * r.nx + x]! / Math.max(r.max_depth, 1e-6)))
      g = { w: r.nx, h: r.ny, data }; width = r.width
    }
    const plan = planLaserPhoto(g, m, { ...opts, width_mm: Math.min(width, m.travel_mm[0]! - 4), mode: b.photo_mode ?? (i.relief ? 'grayscale' : 'dither'), invert: b.invert, contrast: b.contrast, brightness: b.brightness })
    return laserOut(plan, m, `Laser photo engraving, ${plan.stock[0].toFixed(0)} x ${plan.stock[1].toFixed(0)} mm on ${plan.material.name.toLowerCase()}`)
  }
  const built = i.spec.cad ? finishPart(i.spec, compileModel(i.spec.cad as CadModel), lib) : buildPart(i.spec, lib)
  const a = built.analysis
  const plan = planLaserDesign({ outline: a.outline, holes: a.through_holes, engrave: a.pockets.map(([, r]) => r), thickness: a.thickness }, m, opts)
  return laserOut(plan, m, `${describeSpec(i.spec)}, laser-cut from ${plan.material.name.toLowerCase()}`)
}

export async function runLaserTest(libData: Partial<LibraryData> | null, material: string, kind: 'engrave' | 'cut', thickness: number): Promise<CamOut> {
  const lib = libraryFrom(libData)
  const plan = laserTestGrid(lib.machine, material, { kind, thickness })
  return laserOut(plan, lib.machine, `Material test grid (${kind}) for ${plan.material.name.toLowerCase()}`)
}

// ------------------------------------------------------------------------------------------------ 3D printing
export interface PrintIn {
  spec?: Spec | null; relief?: ReliefJSON | null; file?: { data: Uint8Array; name: string } | null
  body: PrintOptions & Placement; projectName: string; libData: Partial<LibraryData> | null
}
function printReport(plan: PrintPlan) {
  const tool = `${plan.filament.name}, ${plan.layer_height} mm layers`
  const n = plan.checks.reduce((a, c) => ({ ...a, [`n_${c.status}`]: a[`n_${c.status}` as 'n_pass'] + 1 }), { n_pass: 0, n_warn: 0, n_fail: 0 })
  return {
    stock_mm: plan.size_mm, origin_offset: [0, 0], material: plan.filament.key, est_time_s: plan.est_time_s, warnings: plan.warnings, unreachable: {},
    operations: [],
    programs: [{ file: plan.filename, tool, tool_key: 'nozzle', est_time_s: plan.est_time_s, cut_length_mm: plan.filament_m * 1000,
      feeds: { rpm: 0, feed: plan.settings.speed_mm_s * 60, plunge: 0, doc: plan.layer_height, stepover: plan.settings.line_width, chip_load_mm: 0, note: '', source: 'Filament presets', formula: 'layer height, walls, infill' },
      ops: [{ op: `${plan.layers} layers`, passes: plan.layers, kind: 'print' }] }],
    ok: plan.ok, summary: { ok: plan.ok, ...n, blocking_reasons: plan.blocking, warnings: [] }, design_match: null, sim_deepest_mm: 0,
    checks: { [plan.filename]: plan.checks }, job_checks: [], files: [plan.filename, 'preview.png', 'thumbnail.png'], created: Date.now() / 1000,
    printer: { settings: plan.settings, layers: plan.layers, filament_m: plan.filament_m, filament_g: plan.filament_g, size_mm: plan.size_mm, filament_name: plan.filament.name, overhang_mm2: plan.overhang_mm2 },
  }
}

/** Slice a project's design, its 3D carving, or an uploaded STL/OBJ for the selected 3D printer. */
export async function runPrint(i: PrintIn): Promise<CamOut> {
  const lib = libraryFrom(i.libData)
  const m = lib.machine
  const [cx, cy] = bedCentre(m)
  const opts: PrintOptions = { ...i.body, project_name: i.projectName }
  let plan: PrintPlan
  if (i.file) plan = printMesh(placeMesh(importModel(i.file.data, i.file.name), cx, cy, i.body), m, opts)
  else if (i.relief) plan = printMesh(placeMesh(parseStl(reliefStl(reliefFromJSON(i.relief))), cx, cy, i.body), m, opts)
  else if (i.spec) {
    const built = i.spec.cad ? finishPart(i.spec, compileModel(i.spec.cad as CadModel), lib) : buildPart(i.spec, lib)
    const part = built.design.part
    if ((i.body.scale ?? 1) !== 1 || (i.body.rotate_deg ?? 0) !== 0) plan = printMesh(placeMesh(parseStl(partStl(part)), cx, cy, i.body), m, opts)
    else {
      const [x0, y0, x1, y1] = part.bounds
      plan = planPrint(layerSlicer(chamferedLayers(part), cx - (x0 + x1) / 2, cy - (y0 + y1) / 2), Math.max(...part.layers.map(l => l.z)), m, opts)
    }
  } else throw new PrintError('Choose a design or a model file to print.')
  const pv = printPreview(plan), th = printPreview(plan, 160)
  return { ok: plan.ok, summary: `${plan.size_mm[0]} x ${plan.size_mm[1]} x ${plan.size_mm[2]} mm in ${plan.filament.name}, ${plan.layers} layers`,
    report: printReport(plan) as any, gcode: { [plan.filename]: plan.gcode }, preview: await encodePng(pv.data, pv.width, pv.height),
    thumbnail: await encodePng(th.data, th.width, th.height), blocking_reasons: plan.blocking, warnings: plan.warnings }
}

// ------------------------------------------------------------------------------------------------ plasma
export async function runPlasma(i: CamIn): Promise<CamOut> {
  const lib = libraryFrom(i.libData)
  const m = lib.machine
  if (i.relief) throw new PlasmaError("A 3D carving can't be cut with a plasma torch — it only cuts all the way through. Use the router, or the laser to engrave the picture.")
  const built = i.spec.cad ? finishPart(i.spec, compileModel(i.spec.cad as CadModel), lib) : buildPart(i.spec, lib)
  const a = built.analysis
  const b = i.body
  const plan = planPlasma({ outline: a.outline, holes: a.through_holes, engrave: a.pockets.map(([, r]) => r), thickness: a.thickness }, m, {
    material: i.material, project_name: i.projectName, thickness_mm: a.thickness, overrides: b.plasma_overrides, through_features: b.through_features, lead_in_mm: b.lead_in_mm,
    overcut_mm: b.overcut_mm, copies: b.copies, part_gap_mm: b.part_gap_mm, touch_off: b.touch_off, switch_offset_mm: b.switch_offset_mm })
  const rec = plan.recipe
  const tool = `Plasma ${rec.amps} A`
  const n = plan.checks.reduce((acc, c) => ({ ...acc, [`n_${c.status}`]: acc[`n_${c.status}` as 'n_pass'] + 1 }), { n_pass: 0, n_warn: 0, n_fail: 0 })
  const report = {
    stock_mm: plan.sheet_mm, origin_offset: [0, 0], material: plan.material.key, est_time_s: plan.est_time_s, warnings: plan.warnings, unreachable: {}, operations: [],
    programs: [{ file: plan.filename, tool, tool_key: 'torch', est_time_s: plan.est_time_s, cut_length_mm: plan.cut_len_mm,
      feeds: { rpm: 0, feed: rec.feed, plunge: 0, doc: plan.sheet_mm[2], stepover: 0, chip_load_mm: 0, note: '', source: 'Plasma cut chart', formula: 'speed by amps and thickness' },
      ops: [{ op: `${plan.pierces} pierces, ${(plan.cut_len_mm / 1000).toFixed(2)} m of cutting`, passes: 1, kind: 'cut' }] }],
    ok: plan.ok, summary: { ok: plan.ok, ...n, blocking_reasons: plan.blocking, warnings: [] }, design_match: null, sim_deepest_mm: 0,
    checks: { [plan.filename]: plan.checks }, job_checks: [], files: [plan.filename, 'preview.png', 'thumbnail.png'], created: Date.now() / 1000,
    plasma: { recipe: rec, material: plan.material.key, material_name: plan.material.name, pierces: plan.pierces, cut_m: pyRound(plan.cut_len_mm / 1000, 2), copies: plan.copies, small_holes: plan.small_holes },
  }
  const pv = plasmaPreview(plan), th = plasmaPreview(plan, 160)
  return { ok: plan.ok, summary: `${describeSpec(i.spec)}${plan.copies > 1 ? ` x ${plan.copies}` : ''}, plasma-cut from ${plan.sheet_mm[2]} mm ${plan.material.name.toLowerCase()}`,
    report: report as any, gcode: { [plan.filename]: plan.gcode }, preview: await encodePng(pv.data, pv.width, pv.height), thumbnail: await encodePng(th.data, th.width, th.height),
    blocking_reasons: plan.blocking, warnings: plan.warnings }
}

/** Everything the worker exposes. */
export const COMPUTE = { designFromSpec, cadDesign, cadPreview, runCam, runRelief, reliefFiles, runTrace, runLaser, runLaserTest, runPrint, runPlasma, runSolid }
export type ComputeApi = { [K in keyof typeof COMPUTE]: (...a: Parameters<(typeof COMPUTE)[K]>) => Promise<Awaited<ReturnType<(typeof COMPUTE)[K]>>> }
