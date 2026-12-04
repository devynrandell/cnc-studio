// The app's back end, running in the browser: what the Python server's routes did, over a pluggable store
// (Kinotic entities in the app, memory in tests) and a compute service (a Web Worker in the app, direct calls in tests).
import { Agent, describeSpec, newConvState, type AgentReply, type ConvState } from '../agent'
import { AiError, ClaudeAI, DEFAULT_AI_MODEL, type FetchLike } from '../ai'
import { validateModel } from '../cad'
import { geometryKey, starterModel, type CadModel } from '../cad'
import { convertPost, postExtension } from '../cam/post'
import { computeFeeds } from '../feeds'
import { parseGcode } from '../gcode'
import { toolpathJson } from '../jobs'
import { Library, MACHINE_KINDS, machineKind, machinePreset, validateMachine, type Connection, type LibraryData, type MachineKind, type MachineProfile, type Material, type Tool } from '../library'
import {
  FluidNCClient, GrblSerialClient, MachineController, MachineError, MachineRefused, SimulatedMachine, fromBoard, placementToJSON, requestSerialPort,
  type MachineStatus, type SerialLike,
} from '../machine'
import { movesFromGcode, printToolpath } from '../printer'
import { emptyDoc, validateDoc, type Doc3D } from '../cad3d/doc'
import { sendToMoonraker } from '../machine/klipper'
import { CATALOG, MACHINE_GUIDE, PROCESS_SELECTION, catalogModel, profileFromCatalog } from '../machine/catalog'
import { sendJobTo } from '../machine/hosts'
import { importDrawing } from '../importer'
import { bytesToB64 } from '../png'
import { cleanupStrokes, cleanSvg } from '../sketch'
import { MAX_PART_X, MAX_PART_Y, TEMPLATES, newSpec, setMachineLimits, setMaxThrough, type Spec } from '../templates'
import { EngineError, pyRound } from '../util'
import { fmtDual } from '../units'
import { COMPUTE, type CamBody, type ComputeApi, type DesignOut, type Dims, type ReliefJSON } from './compute'
import type { RGBA } from '../image'

export const VERSION = '2.0.0-kinotic'

// ------------------------------------------------------------------------------------------------ records & store
export interface ProjectRec {
  id: string; name: string; created: number; updated: number; object_type: string | null; material: string | null; status: string
  spec: Spec | null; state: ConvState | null; params: { dims?: Dims; summary?: string; warnings?: string[] } | null
  conversation: { role: 'user' | 'assistant'; text: string }[] | null; thumbnail: string | null; relief: ReliefJSON | null
  /** 3D CAD document (Advanced) */ cad3d?: Doc3D | null
}
export interface JobRec {
  id: string; project_id: string | null; created: number; kind: 'plan' | 'run'; status: string; ok: boolean | null; files: string[]; material: string | null
  est_time_s: number | null; finished: number | null; notes: string | null; report: any; checks: any; gcode: Record<string, string>; preview: string | null
}
export interface StudioStore {
  listProjects(): Promise<ProjectRec[]>
  getProject(id: string): Promise<ProjectRec | null>
  putProject(p: ProjectRec): Promise<void>
  deleteProject(id: string): Promise<void>
  listJobs(projectId?: string | null): Promise<JobRec[]>
  getJob(id: string): Promise<JobRec | null>
  putJob(j: JobRec): Promise<void>
  deleteJob(id: string): Promise<void>
  getLibrary(): Promise<LibraryData | null>
  putLibrary(d: LibraryData): Promise<void>
  /** Small per-person settings (the AI assistant's key and model). */
  getSettings(): Promise<Record<string, any>>
  putSettings(s: Record<string, any>): Promise<void>
}

export class MemoryStore implements StudioStore {
  p = new Map<string, ProjectRec>(); j = new Map<string, JobRec>(); lib: LibraryData | null = null
  private c = <T>(x: T): T => structuredClone(x)
  async listProjects() { return [...this.p.values()].map(this.c) }
  async getProject(id: string) { const v = this.p.get(id); return v ? this.c(v) : null }
  async putProject(x: ProjectRec) { this.p.set(x.id, this.c(x)) }
  async deleteProject(id: string) { this.p.delete(id) }
  async listJobs(pid?: string | null) { return [...this.j.values()].filter(x => !pid || x.project_id === pid).map(this.c) }
  async getJob(id: string) { const v = this.j.get(id); return v ? this.c(v) : null }
  async putJob(x: JobRec) { this.j.set(x.id, this.c(x)) }
  async deleteJob(id: string) { this.j.delete(id) }
  async getLibrary() { return this.lib ? this.c(this.lib) : null }
  async putLibrary(d: LibraryData) { this.lib = this.c(d) }
  settings: Record<string, any> = {}
  async getSettings() { return this.c(this.settings) }
  async putSettings(x: Record<string, any>) { this.settings = this.c(x) }
}

/** Errors the UI shows as they are (status like the old HTTP codes; refused = a safety refusal). */
export class StudioError extends Error {
  constructor(public status: number, msg: string, public refused = false) { super(msg); this.name = 'StudioError' }
}
export function toStudioError(e: unknown): StudioError {
  if (e instanceof StudioError) return e
  if (e instanceof MachineRefused) return new StudioError(409, e.message, true)
  if (e instanceof MachineError) return new StudioError(502, e.message)
  if (e instanceof EngineError) return new StudioError(422, e.message)
  if (e instanceof Error && /^(SpecError|ValidationError|CamError|ReliefError|TraceError|LaserError|PrintError|PlasmaError|UnknownMaterial|ForbiddenMaterial|ToolRejected)$/.test(e.name)) return new StudioError(422, e.message)
  return new StudioError(500, e instanceof Error ? e.message : String(e))
}

/** Direct (same-thread) compute, for tests and as a fallback. */
export const directCompute: ComputeApi = Object.fromEntries(Object.entries(COMPUTE).map(([k, f]) => [k, async (...a: any[]) => (f as any)(...a)])) as any

export interface UrlMaker { make(data: ArrayBuffer | Uint8Array | string, mime: string): string; revoke(url: string): void }
export const dataUrls: UrlMaker = {
  make: (d, mime) => `data:${mime};base64,` + (typeof d === 'string' ? btoa(unescape(encodeURIComponent(d))) : bytesToB64(d instanceof Uint8Array ? d : new Uint8Array(d))),
  revoke: () => {},
}

const uid = () => (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '').slice(0, 10)
const now = () => Date.now() / 1000
const pngUrl = (b: Uint8Array) => 'data:image/png;base64,' + bytesToB64(b)

export type ConnectKind = 'simulator' | 'fluidnc' | 'grbl'
export interface ConnectOpts { host?: string; ws_port?: number; http_port?: number; port?: SerialLike; baud?: number }

// ------------------------------------------------------------------------------------------------ the studio
export class Studio {
  lib = new Library()
  agent = new Agent(this.lib)
  machine: MachineController | null = null
  machineMode: 'none' | ConnectKind = 'none'
  runJobId: string | null = null
  private files = new Map<string, { key: string; urls: Record<string, string> }>()
  private ready: Promise<void>

  ai: ClaudeAI | null = null
  private aiInfo: { model: string; hint: string } | null = null

  constructor(public store: StudioStore, public compute: ComputeApi = directCompute, public urls: UrlMaker = dataUrls, public simSpeed = 1, public aiFetch?: FetchLike) {
    this.ready = (async () => {
      const d = await store.getLibrary()
      if (d) this.setLib(Library.fromJSON(d))
      const st = await store.getSettings().catch(() => ({} as Record<string, any>))
      if (st.ai_key) this.useAi(st.ai_key, st.ai_model)
    })()
  }
  private useAi(key: string | null, model?: string | null) {
    if (!key) { this.ai = null; this.aiInfo = null; return }
    const m = model || DEFAULT_AI_MODEL
    this.ai = new ClaudeAI(key, m, this.aiFetch)
    this.aiInfo = { model: m, hint: key.length > 8 ? '…' + key.slice(-4) : '…' }
  }

  // -------------------------------------------------------------------------------------------- AI assistant settings
  aiSettings() { return this.run(async () => ({ configured: !!this.ai, model: this.aiInfo?.model ?? DEFAULT_AI_MODEL, key_hint: this.aiInfo?.hint ?? null })) }
  /** Save (after checking it works) or remove the person's AI key. It is kept in their own account only. */
  setAi(b: { key?: string | null; model?: string | null }) {
    return this.run(async () => {
      const st = await this.store.getSettings().catch(() => ({} as Record<string, any>))
      const key = (b.key ?? '').trim()
      if (!key) { delete st.ai_key; delete st.ai_model; await this.store.putSettings(st); this.useAi(null); return this.aiSettings() }
      if (!/^sk-[A-Za-z0-9_\-]{20,}$/.test(key)) throw new StudioError(422, "That doesn't look like an Anthropic API key (they start with 'sk-').")
      const model = (b.model || DEFAULT_AI_MODEL).trim()
      try { await new ClaudeAI(key, model, this.aiFetch).check() } catch (e) { throw new StudioError(422, (e as Error).message) }
      st.ai_key = key; st.ai_model = model
      await this.store.putSettings(st)
      this.useAi(key, model)
      return this.aiSettings()
    })
  }
  private applyLimits() { setMaxThrough(this.lib.maxThroughMm()); setMachineLimits(this.lib.machine.travel_mm, this.lib.machine.stock_margin_mm) }
  private setLib(l: Library) { this.lib = l; this.agent = new Agent(l); this.applyLimits(); if (this.machine) this.machine.profile = l.machine }
  private async saveLib() { this.applyLimits(); await this.store.putLibrary(this.lib.toJSON()) }
  private libData() { return this.lib.toJSON() }

  /** Run a call, turning engine errors into StudioErrors. */
  private async run<T>(f: () => Promise<T>): Promise<T> { await this.ready; try { return await f() } catch (e) { throw toStudioError(e) } }

  // -------------------------------------------------------------------------------------------- helpers
  private async proj(id: string) { const p = await this.store.getProject(id); if (!p) throw new StudioError(404, 'Project not found.'); return p }
  private async job(id: string) { const j = await this.store.getJob(id); if (!j) throw new StudioError(404, 'Job not found.'); return j }
  private newProject(name = 'Untitled project'): ProjectRec {
    const t = now()
    return { id: uid(), name, created: t, updated: t, object_type: null, material: null, status: 'new', spec: null, state: null, params: null, conversation: null, thumbnail: null, relief: null }
  }
  private async put(p: ProjectRec) { p.updated = now(); await this.store.putProject(p); return p }

  /** File URLs for a project's model (rebuilt from its spec, cached until the project changes). */
  private async projectFiles(p: ProjectRec): Promise<Record<string, string>> {
    if (!p.spec || !['designed', 'planned', 'blocked'].includes(p.status)) return {}
    const key = `${p.updated}`
    const hit = this.files.get(p.id)
    if (hit?.key === key) return hit.urls
    if (hit) Object.values(hit.urls).forEach(u => this.urls.revoke(u))
    let urls: Record<string, string> = {}
    try {
      if (p.relief) {
        const f = await this.compute.reliefFiles(p.relief)
        urls = { stl: this.urls.make(f.stl, 'model/stl') }
      } else {
        const d = await this.compute.designFromSpec(p.spec, this.libData())
        urls = { stl: this.urls.make(d.stl, 'model/stl'), dxf: this.urls.make(d.dxf, 'application/dxf'), svg: this.urls.make(d.svg, 'image/svg+xml') }
      }
    } catch { urls = {} }
    this.files.set(p.id, { key, urls })
    return urls
  }

  private async publicProject(p: ProjectRec, full = true) {
    const out: any = { id: p.id, name: p.name, created: p.created, updated: p.updated, object_type: p.object_type, material: p.material, status: p.status, thumbnail_url: p.thumbnail }
    if (p.cad3d) { if (full) out.cad3d = p.cad3d; return out }
    if (full) {
      out.spec = p.spec ?? {}; out.params = p.params; out.conversation = p.conversation ?? []
      out.files = await this.projectFiles(p)
      const jobs = (await this.store.listJobs(p.id)).sort((a, b) => b.created - a.created).slice(0, 5)
      const j = jobs.find(x => x.kind === 'plan')
      out.latest_job = j ? this.jobBrief(j) : null
    }
    return out
  }
  private jobBrief(j: JobRec) {
    const { id, project_id, created, kind, status, ok, files, material, est_time_s, finished, notes } = j
    return { id, project_id, created, kind, status, ok, files, material, est_time_s, finished, notes }
  }

  private saveDesign(p: ProjectRec, state: ConvState, d: DesignOut | null) {
    p.state = state; p.conversation = state.history
    if (state.spec) { p.spec = state.spec; p.object_type = state.spec.object_type; p.material = state.spec.material ?? null }
    if (d) {
      p.params = { dims: d.dims, summary: d.summary, warnings: d.warnings }
      p.status = 'designed'
      if (p.name === 'Untitled project') {
        const s = d.spec
        p.name = (TEMPLATES[s.object_type]?.label ?? 'Part') + (s.text ? ` - ${s.text}` : '')
      }
    }
  }

  private async finishDesign(p: ProjectRec, spec: Spec) {
    const d = await this.compute.designFromSpec(spec, this.libData())
    const state: ConvState = { ...newConvState(), spec: spec.object_type === 'custom' ? d.spec : spec, generated: true, history: [{ role: 'assistant', text: `Here is your ${describeSpec(d.spec)}.` }] }
    this.saveDesign(p, state, d)
    p.relief = null
    return d
  }

  // -------------------------------------------------------------------------------------------- health / chat / templates
  health() {
    return Promise.resolve({ status: 'ok', version: VERSION, provider: this.ai ? { name: 'anthropic', label: 'AI' as const, model: this.aiInfo?.model ?? null } : { name: 'offline', label: 'Offline helper' as const, model: null },
      machine: { mode: this.machineMode, connected: !!this.machine }, frontend: true, stt: false })
  }

  chat(b: { project_id?: string | null; message?: string | null; answers?: Record<string, unknown> }) {
    return this.run(async () => {
      if (!b.message && !(b.answers && Object.keys(b.answers).length)) throw new StudioError(422, 'Say what you want to make, or answer a question.')
      const p = b.project_id ? await this.proj(b.project_id) : this.newProject()
      const state = p.state ?? newConvState()
      let pre = null, aiProblem: string | null = null
      if (this.ai && b.message) {
        try { pre = await this.ai.interpret(b.message, state.spec, state.pending.map(q => q.field), state.history) } catch (e) { aiProblem = (e as Error).message }
      }
      let r: AgentReply = this.agent.turn(state, b.message ?? null, b.answers ?? {}, { pre, deferCustom: !!this.ai && !aiProblem })
      if (r.needs_cad) r = await this.aiCustomPart(state)
      if (aiProblem) r.reply = `(${aiProblem} The offline helper answered instead.) ` + r.reply
      const last = state.history[state.history.length - 1]
      if (last?.role === 'assistant') last.text = r.reply
      r.spec = state.spec
      const d = r.built ? await this.compute.designFromSpec(r.built.spec, this.libData()) : null
      this.saveDesign(p, state, d)
      await this.put(p)
      const files = await this.projectFiles(p)
      return { project_id: p.id, reply: r.reply, status: r.status, questions: r.questions, spec: r.spec, summary: r.summary || p.params?.summary || '',
        dimensions: d ? d.dims : null, changes: r.changes, used_fallback: r.used_fallback, warnings: d ? d.warnings : [], provider: this.ai && !aiProblem ? 'AI' : 'Offline helper', files: d ? files : {} }
    })
  }

  /** A free-form part: the AI drafts a CAD model; it is compiled and checked like any other, with up to 3 tries. */
  private async aiCustomPart(state: ConvState): Promise<AgentReply> {
    const spec = state.spec!
    const feedback: string[] = []
    let prev: CadModel | null = null
    for (let k = 0; k < 3 && this.ai; k++) {
      let draft
      try { draft = await this.ai.writeCad(spec, feedback, prev) } catch (e) { if (e instanceof AiError) { feedback.push(e.message); break } throw e }
      prev = draft.model
      const problems = validateModel(draft.model)
      if (problems.length) { feedback.push(...problems); continue }
      state.spec = { ...spec, cad: draft.model as any }
      let r: AgentReply
      try { r = this.agent.generate(state, { deferCustom: true }) } catch (e) { feedback.push((e as Error).message); state.spec = spec; continue }
      if (r.built) {
        r.reply = `Here is your ${draft.summary || 'part'}${draft.summary.endsWith('.') ? '' : '.'}` + (r.built.design.notes.length ? ' ' + r.built.design.notes.join(' ') : '') +
          ' You can fine-tune it in the CAD workspace.'
        r.summary = draft.summary || r.summary
        return r
      }
      feedback.push(r.reply); state.spec = spec
    }
    // couldn't make it: a simple plate, like the offline helper, and say why
    state.spec = { ...spec, cad: null }
    const r = this.agent.generate(state)
    r.reply = "I couldn't design that shape safely" + (feedback.length ? ` (${feedback[feedback.length - 1]})` : '') + ', so I made a simple plate to start from. ' + r.reply.replace(/^I couldn't make exactly that shape with the offline helper, so I made a simple plate instead\. /, '')
    return r
  }

  templates() {
    return Promise.resolve(Object.values(TEMPLATES).filter(t => t.key !== 'cutout').map(t => ({ key: t.key, label: t.label, blurb: t.blurb, defaults: t.defaults, ask: t.ask, params: t.params })))
  }

  projectFromTemplate(key: string, params: Record<string, unknown> = {}) {
    return this.run(async () => {
      if (!TEMPLATES[key] || key === 'cutout') throw new StudioError(404, 'Unknown template.')
      const spec = newSpec({ ...(params as Partial<Spec>), object_type: key as Spec['object_type'], provenance: { object_type: 'user' } })
      spec.material = spec.material || 'hardwood'
      const p = this.newProject()
      await this.finishDesign(p, spec)
      await this.put(p)
      return this.publicProject(p)
    })
  }

  // -------------------------------------------------------------------------------------------- projects
  projects(q?: string) {
    return this.run(async () => {
      let ps = (await this.store.listProjects()).sort((a, b) => b.updated - a.updated)
      if (q) ps = ps.filter(p => p.name.toLowerCase().includes(q.toLowerCase()))
      return Promise.all(ps.map(p => this.publicProject(p, false)))
    })
  }
  project(id: string) { return this.run(async () => this.publicProject(await this.proj(id))) }
  createProject(name = 'Untitled project') { return this.run(async () => this.publicProject(await this.put(this.newProject(name)))) }

  patchProject(id: string, b: { name?: string; params?: Record<string, unknown> }) {
    return this.run(async () => {
      const p = await this.proj(id)
      if (b.name) p.name = b.name.slice(0, 120)
      if (b.params) {
        const state = p.state ?? newConvState()
        if (!state.spec) throw new StudioError(409, 'This project has no design yet.')
        const allowed = new Set(Object.keys(newSpec()).concat(['title', 'material', 'material_label', 'thickness_mm', 'shape', 'diameter_mm', 'width_mm', 'length_mm', 'corner_radius_mm',
          'wall_mm', 'floor_mm', 'text', 'text_height_mm', 'text_depth_mm', 'text_style', 'hanging_holes', 'hole_diameter_mm', 'arm_mm', 'sketch_mode', 'sketch_depth_mm',
          'line_width_mm', 'juice_groove', 'groove_width_mm', 'groove_depth_mm', 'groove_inset_mm', 'description']))
        const bad = Object.keys(b.params).filter(k => !allowed.has(k) || k === 'provenance' || k === 'object_type')
        if (bad.length) throw new StudioError(422, `Unknown setting: ${bad.join(', ')}`)
        if (state.spec.relief && p.relief) {
          if (Object.keys(b.params).some(k => k !== 'thickness_mm')) throw new StudioError(422, 'A 3D carving can only change its board thickness here. Make a new one from the picture to change the rest.')
          const t = Number(b.params.thickness_mm)
          if (!(p.relief.max_depth + 2 <= t && t <= 60)) throw new StudioError(422, `The board must be at least ${(p.relief.max_depth + 2).toFixed(1)} mm thick for this carving.`)
          const f = await this.compute.reliefFiles(p.relief, t)
          this.reliefProject(p, f.relief, { ...state.spec, thickness_mm: t }, pngUrl(f.thumbnail))
        } else {
          const spec = { ...state.spec, ...b.params } as Spec
          const d = await this.compute.designFromSpec(spec, this.libData())
          state.spec = spec; state.generated = true
          this.saveDesign(p, state, d)
        }
      }
      await this.put(p)
      return this.publicProject(p)
    })
  }

  duplicateProject(id: string) {
    return this.run(async () => {
      const src = await this.proj(id)
      const p = { ...structuredClone(src), ...this.newProject(`${src.name} (copy)`) }
      Object.assign(p, { object_type: src.object_type, material: src.material, spec: src.spec, params: src.params, conversation: src.conversation, state: src.state,
        status: src.cad3d ? 'cad3d' : src.status === 'new' ? 'new' : 'designed', thumbnail: src.thumbnail, relief: src.relief, cad3d: src.cad3d ? structuredClone(src.cad3d) : null })
      await this.put(p)
      return this.publicProject(p)
    })
  }

  deleteProject(id: string) {
    return this.run(async () => {
      await this.proj(id)
      for (const j of await this.store.listJobs(id)) await this.store.deleteJob(j.id)
      await this.store.deleteProject(id)
      const hit = this.files.get(id)
      if (hit) Object.values(hit.urls).forEach(u => this.urls.revoke(u))
      this.files.delete(id)
      return { deleted: id }
    })
  }

  // -------------------------------------------------------------------------------------------- CAD
  newCad(b: { name?: string; model?: CadModel } = {}) {
    return this.run(async () => {
      const p = this.newProject(b.name || 'CAD part')
      await this.buildCad(p, b.model ?? starterModel())
      await this.put(p)
      return this.publicProject(p)
    })
  }
  private async buildCad(p: ProjectRec, model: CadModel) {
    const d = await this.compute.cadDesign(model, this.libData())
    const state: ConvState = { ...newConvState(), spec: d.spec, generated: true, history: [{ role: 'assistant', text: `Built your ${d.summary}.` }] }
    this.saveDesign(p, state, d)
    p.params = { dims: d.dims, summary: d.summary, warnings: d.warnings }
    p.relief = null
  }
  saveCad(id: string, model: CadModel) {
    return this.run(async () => {
      const p = await this.proj(id)
      const old = p.spec?.cad as CadModel | undefined
      if (old && p.status !== 'new' && geometryKey(old) === geometryKey(model)) {
        // only the measurements changed: store them, no rebuild (and keep the cached files)
        p.spec = { ...p.spec!, cad: model as any }
        if (p.state?.spec) p.state.spec = p.spec
        const hit = this.files.get(p.id)
        await this.put(p)
        if (hit) hit.key = `${p.updated}`
        return this.publicProject(p)
      }
      await this.buildCad(p, model)
      await this.put(p)
      return this.publicProject(p)
    })
  }
  cadImport(data: Uint8Array | string, filename: string, unit?: string | null) { return this.run(async () => importDrawing(data, filename, unit || null)) }
  cadPreview(model: CadModel) { return this.run(() => this.compute.cadPreview(model)) }

  // -------------------------------------------------------------------------------------------- CAM
  cam(id: string, body: CamBody = {}, onProgress?: (f: number, what: string) => void) {
    return this.run(async () => {
      const p = await this.proj(id)
      if (p.cad3d) throw new StudioError(409, "Toolpaths from 3D CAD parts come with 3D CAM (a later stage). For now you can 3D print them (the Print it button in 3D CAD) or export STEP/STL.")
      const state = p.state ?? newConvState()
      if (!state.spec || p.status === 'new') throw new StudioError(409, 'This project has no 3D model yet. Describe what you want to make first.')
      const kind = machineKind(this.lib.machine)
      if (kind !== 'router' && kind !== 'mill' && kind !== 'laser' && kind !== 'printer' && kind !== 'plasma') {
        const label = MACHINE_KINDS.find(k => k.kind === kind)!.label.toLowerCase()
        throw new StudioError(409, `Your selected machine is a ${label}. Making files for a ${label} is coming soon; select a CNC router or mill under Machines to make toolpaths now.`)
      }
      const material = body.material || state.spec.material || 'hardwood'
      const job: JobRec = { id: uid(), project_id: id, created: now(), kind: 'plan', status: 'planning', ok: null, files: [], material, est_time_s: null, finished: null,
        notes: null, report: null, checks: null, gcode: {}, preview: null }
      await this.store.putJob(job)
      let out
      try {
        out = kind === 'plasma'
          ? await this.compute.runPlasma({ spec: state.spec, relief: state.spec.relief ? p.relief : null, body, material, projectName: p.name, libData: this.libData() })
          : kind === 'printer'
          ? await this.compute.runPrint({ spec: state.spec, relief: state.spec.relief ? p.relief : null, body: body as any, projectName: p.name, libData: this.libData() })
          : kind === 'laser'
          ? await this.compute.runLaser({ spec: state.spec, relief: state.spec.relief ? p.relief : null, body, material, projectName: p.name, libData: this.libData() })
          : await this.compute.runCam({ spec: state.spec, relief: state.spec.relief ? p.relief : null, body, material, projectName: p.name, libData: this.libData() },
            ...(onProgress ? [onProgress] as const : []))
      } catch (e) { job.status = 'failed'; await this.store.putJob(job); throw e }
      const r = out.report
      Object.assign(job, { status: out.ok ? 'ready' : 'blocked', ok: out.ok, files: r.files, checks: r.checks, report: r, est_time_s: r.est_time_s, notes: out.summary,
        gcode: out.gcode, preview: pngUrl(out.preview) })
      await this.store.putJob(job)
      // drop older plans of this project so storage doesn't grow without end (runs are kept)
      const old = (await this.store.listJobs(id)).filter(j => j.kind === 'plan' && j.id !== job.id).sort((a, b) => b.created - a.created).slice(2)
      for (const j of old) await this.store.deleteJob(j.id)
      if (!state.spec.relief) p.thumbnail = pngUrl(out.thumbnail)
      p.status = out.ok ? 'planned' : 'blocked'
      if ((kind === 'router' || kind === 'mill') && material !== state.spec.material) { state.spec.material = material; p.state = state; p.spec = state.spec; p.material = material }
      await this.put(p)
      const res: any = {
        job_id: job.id, project_id: id, ok: out.ok, summary: out.summary, blocking_reasons: out.blocking_reasons, warnings: out.warnings, est_time_s: r.est_time_s,
        bits: r.programs.length, stock_mm: r.stock_mm, material, programs: [], check_counts: { n_pass: r.summary.n_pass, n_warn: r.summary.n_warn, n_fail: r.summary.n_fail },
        design_match: r.design_match, preview_url: job.preview, toolpath_url: `studio:toolpath/${job.id}`, operations: r.operations,
        ...(state.spec.relief ? { relief: true } : {}),
        ...((r as any).laser ? { laser: (r as any).laser } : {}),
        ...((r as any).printer ? { printer: (r as any).printer } : {}),
        ...((r as any).plasma ? { plasma: (r as any).plasma } : {}),
      }
      for (const pr of r.programs) res.programs.push({ ...pr, checks: r.checks[pr.file], download_url: this.urls.make(out.gcode[pr.file]!, 'text/plain') })
      if (body.include_toolpath) res.toolpath = await this.toolpath(res.toolpath_url)
      return res
    })
  }

  // -------------------------------------------------------------------------------------------- 3D CAD (Advanced)
  createCad3d(name = 'New 3D part') {
    return this.run(async () => {
      const p = this.newProject(name.trim().slice(0, 120) || 'New 3D part')
      Object.assign(p, { object_type: 'cad3d', status: 'cad3d', cad3d: emptyDoc() })
      return this.publicProject(await this.put(p))
    })
  }
  saveCad3d(id: string, doc: Doc3D, thumbnail?: string | null, name?: string) {
    return this.run(async () => {
      const p = await this.proj(id)
      if (!p.cad3d) throw new StudioError(409, 'That project is not a 3D CAD part.')
      try { p.cad3d = validateDoc(doc) } catch (e) { throw new StudioError(422, (e as Error).message) }
      if (thumbnail && /^data:image\/(png|jpeg);base64,/.test(thumbnail) && thumbnail.length < 400_000) p.thumbnail = thumbnail
      if (name?.trim()) p.name = name.trim().slice(0, 120)
      await this.put(p)
      return { id: p.id, updated: p.updated }
    })
  }

  /** Slice an STL/OBJ file for the selected 3D printer (no project needed). */
  printFile(data: Uint8Array, filename: string, body: Record<string, unknown> = {}) {
    return this.run(async () => {
      if (machineKind(this.lib.machine) !== 'printer') throw new StudioError(409, 'Select a 3D printer under Machines to print a model file.')
      if (data.byteLength > 150e6) throw new StudioError(422, 'That file is too big (over 150 MB).')
      const out = await this.compute.runPrint({ file: { data, name: filename }, body: body as any, projectName: filename.replace(/\.[^.]+$/, ''), libData: this.libData() })
      const r = out.report
      const job: JobRec = { id: uid(), project_id: '', created: now(), kind: 'plan', status: out.ok ? 'ready' : 'blocked', ok: out.ok, files: r.files, material: (r as any).material,
        est_time_s: r.est_time_s, finished: null, notes: out.summary, report: r, checks: r.checks, gcode: out.gcode, preview: pngUrl(out.preview) }
      await this.store.putJob(job)
      const pr = r.programs[0]!
      return { job_id: job.id, project_id: '', ok: out.ok, summary: out.summary, blocking_reasons: out.blocking_reasons, warnings: out.warnings, est_time_s: r.est_time_s,
        bits: 1, stock_mm: r.stock_mm, material: (r as any).material, check_counts: { n_pass: r.summary.n_pass, n_warn: r.summary.n_warn, n_fail: r.summary.n_fail },
        design_match: null, preview_url: job.preview, toolpath_url: `studio:toolpath/${job.id}`, operations: [], printer: (r as any).printer,
        programs: [{ ...pr, checks: r.checks[pr.file], download_url: this.urls.make(out.gcode[pr.file]!, 'text/plain') }] }
    })
  }
  /** Upload a sliced print to a Klipper printer (Moonraker) and optionally start it. */
  sendToKlipper(jobId: string, host: string, port = 7125, start = true) {
    return this.run(async () => {
      const j = await this.job(jobId)
      const f = j.files.find(f => f.endsWith('.gcode'))
      if (!f || !j.report?.printer) throw new StudioError(404, 'That job is not a 3D print.')
      if (!j.ok) throw new StudioError(409, 'Fix the problems in the checks before sending this print.')
      return sendToMoonraker(host.trim(), port, f, j.gcode[f]!, start)
    })
  }

  /** A power x speed test grid for the selected laser, to dial in a new material. */
  laserTest(material: string, kind: 'engrave' | 'cut' = 'engrave', thickness = 3) {
    return this.run(async () => {
      if (machineKind(this.lib.machine) !== 'laser') throw new StudioError(409, 'Select a laser under Machines to make a material test.')
      const out = await this.compute.runLaserTest(this.libData(), material, kind, thickness)
      const r = out.report
      const job: JobRec = { id: uid(), project_id: '', created: now(), kind: 'plan', status: out.ok ? 'ready' : 'blocked', ok: out.ok, files: r.files, material, est_time_s: r.est_time_s,
        finished: null, notes: out.summary, report: r, checks: r.checks, gcode: out.gcode, preview: pngUrl(out.preview) }
      await this.store.putJob(job)
      const pr = r.programs[0]!
      return { job_id: job.id, ok: out.ok, summary: out.summary, warnings: out.warnings, blocking_reasons: out.blocking_reasons, est_time_s: r.est_time_s, stock_mm: r.stock_mm,
        preview_url: job.preview, file: pr.file, download_url: this.urls.make(out.gcode[pr.file]!, 'text/plain') }
    })
  }

  jobs(projectId?: string) {
    return this.run(async () => (await this.store.listJobs(projectId)).sort((a, b) => b.created - a.created).slice(0, 200).map(j => this.jobBrief(j)))
  }
  getJob(id: string) { return this.run(async () => { const j = await this.job(id); const { gcode, ...rest } = j; void gcode; return rest }) }
  toolpath(url: string) {
    return this.run(async () => {
      const m = /^studio:toolpath\/(\w+)$/.exec(url)
      if (!m) throw new StudioError(404, 'No toolpath for this job.')
      const j = await this.job(m[1]!)
      if (j.report?.printer) {
        const f = j.files.find(f => f.endsWith('.gcode'))!
        const pr = j.report.printer
        return printToolpath({ moves: movesFromGcode(j.gcode[f] ?? ''), est_time_s: j.report.est_time_s, filename: f, size_mm: pr.size_mm, layer_height: pr.settings.layer_height_mm,
          filament: { name: pr.filament_name } }, this.lib.machine)
      }
      const files = j.files.filter(f => f.endsWith('.nc'))
      if (!files.length || !j.report) throw new StudioError(404, 'No toolpath for this job.')
      const parsed = files.map(f => [f, j.report.programs.find((p: any) => p.file === f)?.tool ?? f, parseGcode(j.gcode[f] ?? '', j.report.laser ? true : j.report.plasma ? 'plasma' : false)] as [string, string, ReturnType<typeof parseGcode>])
      const rp = files.map(f => j.report.programs?.find((p: any) => p.file === f))
      const mode = j.report.laser ? 'laser' : j.report.plasma ? 'plasma' : 'router'
      return toolpathJson(parsed, this.lib.machine, j.report.stock_mm, 400000, { mode, bits: rp.map((p: any) => p?.bit ?? null), events: j.report.events ?? [],
        kerf_mm: mode === 'plasma' ? j.report.plasma?.recipe?.kerf_mm : mode === 'laser' ? this.lib.machine.laser?.kerf_mm : undefined })
    })
  }
  /** A job's G-code, optionally converted to another controller's dialect. */
  gcode(jobId: string, file: string, post = 'grbl') {
    return this.run(async () => {
      const j = await this.job(jobId)
      const text = j.gcode[file]
      if (text === undefined) throw new StudioError(404, 'File not found.')
      if (post === 'grbl') return { name: file, text }
      const m = /^(\d+)_/.exec(file)
      return { name: file.replace(/\.nc$/, `_${post}.${postExtension(post)}`), text: convertPost(text, post, m ? Number(m[1]) : 1) }
    })
  }

  // -------------------------------------------------------------------------------------------- sketch / photo / relief
  private async designFromPaths(paths: Spec['sketch_paths'], mode: string, thickness: number, depth: number | null | undefined, material: string | null | undefined, name: string, projectId?: string | null) {
    const spec = newSpec({ object_type: 'cutout', sketch_mode: mode as any, sketch_paths: paths, thickness_mm: thickness, sketch_depth_mm: depth ?? null, material: material || 'hardwood', provenance: { object_type: 'user' } })
    const p = projectId ? await this.proj(projectId) : this.newProject(name)
    await this.finishDesign(p, spec)
    await this.put(p)
    return p
  }

  sketch(b: { strokes: number[][][]; y_down?: boolean; symmetry?: string | null; mode: string; thickness_mm?: number; depth_mm?: number | null; material?: string | null; create?: boolean; project_id?: string | null; name?: string }) {
    return this.run(async () => {
      if (!['cutout', 'engrave', 'pocket'].includes(b.mode)) throw new StudioError(422, 'Mode must be cutout, engrave or pocket.')
      const res = cleanupStrokes(b.strokes, { y_down: b.y_down, symmetry: (b.symmetry as any) ?? null })
      if (!res.paths.length) throw new StudioError(422, res.notes.join(' '))
      const out: any = { paths: res.paths, notes: res.notes, svg: cleanSvg(res), bounds: res.bounds }
      if (b.create ?? true) out.project = await this.publicProject(await this.designFromPaths(res.paths, b.mode, b.thickness_mm ?? 12.7, b.depth_mm, b.material, b.name ?? 'My drawing', b.project_id))
      return out
    })
  }

  photo(img: RGBA, f: { size_mm?: number; mode?: string; thickness_mm?: number; depth_mm?: number | null; material?: string | null; invert?: boolean | null; threshold?: number | null; create?: boolean; project_id?: string | null; name?: string }) {
    return this.run(async () => {
      const mode = (f.mode ?? 'outline') as 'outline' | 'filled', size = f.size_mm ?? 150
      if (!['outline', 'filled'].includes(mode)) throw new StudioError(422, "Mode must be 'outline' (engrave the outline) or 'filled' (carve the shape).")
      if (!(size >= 20 && size <= 560)) throw new StudioError(422, 'Size must be between 20 mm and 560 mm.')
      const tr = await this.compute.runTrace(img, { target_mm: size, invert: f.invert ?? null, threshold: f.threshold ?? null }, mode === 'outline', mode)
      const { paths, mode: _m, ...out } = tr as any
      void _m
      if (f.create ?? true) out.project = await this.publicProject(await this.designFromPaths(paths, mode === 'outline' ? 'engrave' : 'pocket', f.thickness_mm ?? 12.7, f.depth_mm, f.material, f.name ?? 'Traced picture', f.project_id))
      return out
    })
  }

  private reliefProject(p: ProjectRec, relief: ReliefJSON, spec: Spec, thumb: string) {
    const state: ConvState = { ...newConvState(), spec, generated: true, history: [{ role: 'assistant', text: 'Made your 3D carving.' }] }
    p.relief = relief; p.spec = spec; p.state = state; p.conversation = state.history; p.object_type = 'custom'; p.material = spec.material ?? null
    p.params = { dims: { width_mm: Math.round(relief.width * 100) / 100, length_mm: Math.round(relief.length * 100) / 100, thickness_mm: Math.round(relief.thickness * 100) / 100,
      display: dimsDisplay(relief.width, relief.length, relief.thickness) }, summary: `3D carving, ${relief.width.toFixed(0)} x ${relief.length.toFixed(0)} mm, up to ${relief.max_depth.toFixed(1)} mm deep`, warnings: [] }
    p.status = 'designed'; p.thumbnail = thumb
  }

  relief(img: RGBA, f: { width_mm?: number; depth_mm?: number; thickness_mm?: number; border_mm?: number; light_is_high?: boolean; smooth?: number; material?: string | null; create?: boolean; name?: string }) {
    return this.run(async () => {
      const o = { width_mm: f.width_mm ?? 200, depth_mm: f.depth_mm ?? 6, thickness_mm: f.thickness_mm ?? 19.05, border_mm: f.border_mm ?? 6, light_is_high: f.light_is_high ?? true,
        smooth: Math.max(0, Math.min(4, f.smooth ?? 1)) }
      const r = await this.compute.runRelief(img, o)
      const out: any = { preview: pngUrl(r.preview), width_mm: r.width, length_mm: r.length, max_depth_mm: Math.round(r.max_depth * 100) / 100 }
      if (f.create) {
        const mat = this.lib.resolveMaterial(f.material || 'hardwood').key
        const spec = newSpec({ object_type: 'custom', title: '3D carving', material: mat, thickness_mm: r.relief.thickness, width_mm: r.width, length_mm: r.length,
          relief: { depth_mm: o.depth_mm, border_mm: o.border_mm, light_is_high: o.light_is_high, smooth: o.smooth }, provenance: { object_type: 'relief' } })
        const p = this.newProject((f.name ?? '3D carving').slice(0, 60) || '3D carving')
        const files = await this.compute.reliefFiles(r.relief)
        this.reliefProject(p, r.relief, spec, pngUrl(files.thumbnail))
        await this.put(p)
        out.project = await this.publicProject(p)
      }
      return out
    })
  }

  /** 3D CAM: make a carving project from a 3D CAD part (binary STL), for 3D roughing and finishing on a router or mill. */
  solidToCam(stl: Uint8Array, f: { name?: string; material?: string | null; base_mm?: number; margin_mm?: number; volume_mm3?: number | null; source?: string | null } = {}) {
    return this.run(async () => {
      if (stl.byteLength > 150e6) throw new StudioError(422, 'That part is too detailed (over 150 MB as a mesh).')
      const r = await this.compute.runSolid(stl, f.volume_mm3 ?? null, { base_mm: f.base_mm, margin_mm: f.margin_mm })
      const mat = this.lib.resolveMaterial(f.material || 'hardwood').key
      const rel = r.relief
      const spec = newSpec({ object_type: 'custom', title: '3D part', material: mat, thickness_mm: rel.thickness, width_mm: rel.width, length_mm: rel.length,
        relief: { depth_mm: rel.max_depth, border_mm: 0, light_is_high: true, smooth: 0 }, provenance: { object_type: 'solid', source: f.source ?? null } } as any)
      const p = this.newProject(`${(f.name ?? '3D part').slice(0, 50) || '3D part'} (3D toolpaths)`)
      this.reliefProject(p, rel, spec, pngUrl(r.thumbnail))
      const notes = [`Cut from the top in 3D: the part (${r.part_mm.join(' x ')} mm) stays joined to a ${pyRound(rel.thickness - rel.max_depth, 2)} mm base of board — cut it free afterwards.`]
      if (r.undercut_pct >= 1) notes.push(`About ${r.undercut_pct}% of the part is under overhangs a 3-axis machine can't reach from the top; that material will be left in place. Flip the part and cut the other side, or split it into pieces.`)
      p.params = { ...(p.params ?? {}), warnings: [...(p.params?.warnings ?? []), ...notes] }
      await this.put(p)
      return { project: await this.publicProject(p), part_mm: r.part_mm, undercut_pct: r.undercut_pct, notes }
    })
  }

  // -------------------------------------------------------------------------------------------- libraries
  materials() { return this.run(async () => [...this.lib.materials.values()]) }
  putMaterial(m: Material) { return this.run(async () => { const r = this.lib.upsertMaterial(m); await this.saveLib(); return r }) }
  deleteMaterial(key: string) { return this.run(async () => { this.lib.deleteMaterial(key); await this.saveLib(); return { deleted: key } }) }
  tools() { return this.run(async () => [...this.lib.tools.values()]) }
  saveTool(t: Tool) { return this.run(async () => { const r = this.lib.upsertTool(t); await this.saveLib(); return r }) }
  deleteTool(key: string) { return this.run(async () => { this.lib.deleteTool(key); await this.saveLib(); return { deleted: key } }) }
  limits() {
    return this.run(async () => ({ max_through_mm: this.lib.maxThroughMm(), max_shank_mm: this.lib.machine.max_shank_mm, max_part_mm: [MAX_PART_X, MAX_PART_Y], travel_mm: this.lib.machine.travel_mm, tools_in_rack: this.lib.planningTools().size, tools_total: this.lib.tools.size }))
  }
  machineProfile() { return this.run(async () => this.lib.machine) }
  /** Change a machine's profile (the active one unless `id` is given). Only the given fields change; each is range-checked. */
  putMachineProfile(patch: Partial<MachineProfile>, id?: string) {
    return this.run(async () => {
      const cur = id ? this.lib.machines.find(m => m.id === id) : this.lib.machine
      if (!cur) throw new StudioError(404, 'Machine not found.')
      if (this.runJobId && cur.id === this.lib.machine.id) throw new StudioError(409, "A job is running. Change the machine settings when it's finished.")
      const m: MachineProfile = { ...cur, ...patch, id: cur.id, kind: machineKind(cur),
        ...(patch.laser ? { laser: { ...cur.laser!, ...patch.laser } } : {}), ...(patch.plasma ? { plasma: { ...cur.plasma!, ...patch.plasma } } : {}),
        ...(patch.printer ? { printer: { ...cur.printer!, ...patch.printer } } : {}) }
      const bad = validateMachine(m)
      if (bad.length) throw new StudioError(422, bad.join('. ') + '.')
      const i = this.lib.machines.findIndex(x => x.id === m.id)
      this.lib.machines[i] = m
      if (this.machine && m.id === this.lib.machine.id) this.machine.profile = m
      await this.saveLib()
      this.files.clear()
      return m
    })
  }
  /** Every machine in the account and which one is selected. */
  machines() { return this.run(async () => ({ machines: this.lib.machines, active_id: this.lib.activeMachine, kinds: MACHINE_KINDS })) }
  addMachine(kind: MachineKind, name?: string) {
    return this.run(async () => {
      if (!MACHINE_KINDS.some(k => k.kind === kind)) throw new StudioError(422, 'Unknown machine type.')
      if (this.lib.machines.length >= 20) throw new StudioError(422, 'You can have up to 20 machines.')
      const m = { ...machinePreset(kind), id: 'm' + uid() }
      if (name?.trim()) m.name = name.trim().slice(0, 60)
      this.lib.machines.push(m)
      await this.saveLib()
      return m
    })
  }
  /** The machine catalog: current popular models of each type, with specs and how each one connects. */
  catalog(kind?: MachineKind) { return Promise.resolve(CATALOG.filter(m => !kind || m.kind === kind).map(m => ({ ...m }))) }
  /** What a kind of machine is for, what it needs and what to ask before buying (equipment research). */
  machineGuide(kind: MachineKind) { return Promise.resolve({ ...MACHINE_GUIDE[kind], selection: PROCESS_SELECTION }) }
  /** Add a machine from the catalog (its size, power and connection filled in) and make it the active one. */
  addCatalogMachine(id: string, name?: string, select = true) {
    return this.run(async () => {
      const cm = catalogModel(id)
      if (!cm) throw new StudioError(404, 'That model is not in the catalog.')
      if (this.lib.machines.length >= 20) throw new StudioError(422, 'You can have up to 20 machines.')
      if (this.runJobId && select) throw new StudioError(409, "A job is running. Add the machine when it's finished.")
      const m = { ...profileFromCatalog(cm, name?.trim() || undefined), id: 'm' + uid() }
      const bad = validateMachine(m)
      if (bad.length) throw new StudioError(422, bad.join('. ') + '.')
      this.lib.machines.push(m)
      await this.saveLib()
      if (select) await this.selectMachine(m.id!)
      return m
    })
  }
  /** A catalog model's full machine profile (size, speeds, power, connection), to load into the machine form. */
  catalogProfile(id: string) {
    return this.run(async () => {
      const cm = catalogModel(id)
      if (!cm) throw new StudioError(404, 'That model is not in the catalog.')
      return profileFromCatalog(cm)
    })
  }
  /** How jobs get to a machine (method, address, sign-in). */
  setConnection(c: Connection, id?: string) {
    return this.run(async () => {
      const methods = ['usb-grbl', 'wifi-fluidnc', 'moonraker', 'octoprint', 'prusalink', 'buildbotics', 'usb-marlin', 'file']
      if (!methods.includes(c.method)) throw new StudioError(422, 'Unknown connection type.')
      c = { ...c, host: c.host?.trim() }
      if (c.host !== undefined && c.host !== '' && !/^[A-Za-z0-9.\-]{1,100}$/.test(c.host)) throw new StudioError(422, "That doesn't look like an IP address or host name (like 192.168.1.40 or printer.local).")
      if (c.port !== undefined && !(Number.isInteger(c.port) && c.port > 0 && c.port < 65536)) throw new StudioError(422, 'The port must be a number from 1 to 65535.')
      const clean: Connection = { method: c.method }
      for (const k of ['host', 'api_key', 'user', 'password'] as const) if (typeof c[k] === 'string' && c[k]!.trim()) clean[k] = c[k]!.trim().slice(0, 200)
      if (c.port) clean.port = c.port
      return this.putMachineProfile({ connection: clean }, id)
    })
  }
  /** Send a finished job to the active machine over its network connection (OctoPrint, PrusaLink, Moonraker, Buildbotics). */
  sendJob(jobId: string, start = true) {
    return this.run(async () => {
      const j = await this.job(jobId)
      if (!j.ok) throw new StudioError(409, 'Fix the problems in the checks before sending this job.')
      const m = this.lib.machine
      const c = m.connection
      if (!c || !['moonraker', 'octoprint', 'prusalink', 'buildbotics'].includes(c.method)) throw new StudioError(422, "This machine isn't set up to receive files over the network. Download the file instead.")
      const files = j.files.filter(f => f.endsWith('.gcode') || f.endsWith('.nc'))
      if (!files.length) throw new StudioError(404, 'That job has no G-code.')
      const out: { file: string; started: boolean; where: string; note?: string }[] = []
      for (const [i, f] of files.entries()) {
        const post = m.post && m.post !== 'grbl' && f.endsWith('.nc') ? m.post : null
        const tool = /T(\d+)/.exec(j.gcode[f] ?? '')
        const text = post ? convertPost(j.gcode[f]!, post, tool ? Number(tool[1]) : 1) : j.gcode[f]!
        const name = post ? f.replace(/\.nc$/, `.${postExtension(post)}`) : f
        // only the first program may start by itself; later bits wait for a tool change
        const r = await sendJobTo(c, name, text, start && i === 0 && files.length === 1)
        out.push({ file: name, ...r })
      }
      return { sent: out, machine: m.name }
    })
  }

  /** Make a machine the active one: designs, toolpaths and the Control tab all use it. */
  selectMachine(id: string) {
    return this.run(async () => {
      if (!this.lib.machines.some(m => m.id === id)) throw new StudioError(404, 'Machine not found.')
      if (this.machine && id !== this.lib.activeMachine) throw new MachineRefused('Disconnect from the current machine before switching to another one.')
      this.lib.activeMachine = id
      this.applyLimits()
      await this.saveLib()
      this.files.clear()
      return this.lib.machine
    })
  }
  deleteMachine(id: string) {
    return this.run(async () => {
      if (!this.lib.machines.some(m => m.id === id)) throw new StudioError(404, 'Machine not found.')
      if (this.lib.machines.length === 1) throw new StudioError(409, "That's your only machine. Add another before removing this one.")
      if (this.machine && id === this.lib.activeMachine) throw new MachineRefused('Disconnect from this machine before removing it.')
      this.lib.machines = this.lib.machines.filter(m => m.id !== id)
      if (this.lib.activeMachine === id) this.lib.activeMachine = this.lib.machines[0]!.id!
      await this.saveLib()
      return { deleted: id, active_id: this.lib.activeMachine }
    })
  }
  feeds(material: string, tool: string) {
    return this.run(async () => {
      const mat = this.lib.resolveMaterial(material)
      const t = this.lib.tools.get(tool)
      if (!t) throw new StudioError(404, 'Unknown tool.')
      return computeFeeds(mat, t, this.lib.machine)
    })
  }

  // -------------------------------------------------------------------------------------------- your data
  /** Everything in the account as one JSON backup (the AI key is left out). */
  exportData() {
    return this.run(async () => {
      const projects = await Promise.all((await this.store.listProjects()).map(p => this.store.getProject(p.id)))
      const jobs = await Promise.all((await this.store.listJobs()).map(j => this.store.getJob(j.id)))
      return { app: 'cnc-studio', format: 1, exported: new Date().toISOString(), version: VERSION, library: this.lib.toJSON(), projects: projects.filter(Boolean), jobs: jobs.filter(Boolean) }
    })
  }
  /** Restore a backup: its projects and jobs are added (same ids replace), its bit rack and machine replace yours. */
  importData(data: any) {
    return this.run(async () => {
      if (!data || data.app !== 'cnc-studio' || !Array.isArray(data.projects) || !Array.isArray(data.jobs)) throw new StudioError(422, "That file isn't a CNC Studio backup.")
      let np = 0, nj = 0
      for (const p of data.projects) if (p && typeof p.id === 'string' && typeof p.name === 'string') { await this.store.putProject(p as ProjectRec); np++ }
      for (const j of data.jobs) if (j && typeof j.id === 'string') { await this.store.putJob(j as JobRec); nj++ }
      if (data.library && typeof data.library === 'object') { this.setLib(Library.fromJSON(data.library)); await this.saveLib() }
      this.files.clear()
      return { projects: np, jobs: nj }
    })
  }
  /** Delete every project, job, the bit rack, machine profile and settings of this account. */
  deleteAllData() {
    return this.run(async () => {
      if (this.runJobId) throw new StudioError(409, "A job is running. Stop it before deleting your data.")
      const jobs = await this.store.listJobs(), projects = await this.store.listProjects()
      for (const j of jobs) await this.store.deleteJob(j.id)
      for (const p of projects) await this.store.deleteProject(p.id)
      await this.store.putSettings({})
      this.useAi(null)
      this.setLib(new Library())
      await this.saveLib()
      for (const v of this.files.values()) Object.values(v.urls).forEach(u => this.urls.revoke(u))
      this.files.clear()
      return { projects: projects.length, jobs: jobs.length }
    })
  }

  // -------------------------------------------------------------------------------------------- machine
  private mc() { if (!this.machine) throw new StudioError(409, 'No machine connected. Connect to your machine or the simulator first.'); return this.machine }

  private async syncRunJob(st: MachineStatus) {
    const jid = this.runJobId
    if (!jid) return
    const client = this.machine?.client
    const j = await this.store.getJob(jid)
    if (!j) { this.runJobId = null; return }
    if (st.state === 'Alarm') {
      Object.assign(j, { status: 'failed', finished: now(), notes: 'Machine alarm: ' + (st.message || String(st.alarm)) }); await this.store.putJob(j); this.runJobId = null
    } else if (st.state === 'Idle' && st.job === null && !(client instanceof SimulatedMachine && client.job)) {
      if (client instanceof SimulatedMachine && !client.last_job?.completed) return
      if (client instanceof GrblSerialClient && client.last_job && !client.last_job.completed) {
        Object.assign(j, { status: 'stopped', finished: now(), notes: `Stopped after line ${client.last_job.sent}.` }); await this.store.putJob(j); this.runJobId = null; return
      }
      Object.assign(j, { status: 'done', finished: now() }); await this.store.putJob(j); this.runJobId = null
    }
  }

  machineStatus() {
    return this.run(async () => {
      if (!this.machine) return { state: 'Disconnected', connected: false, mode: 'none' }
      const st = await this.machine.status()
      await this.syncRunJob(st)
      const pl = this.machine.placement
      return { ...st, mode: this.machineMode, run_job_id: this.runJobId, placement: pl ? placementToJSON(pl) : null }
    })
  }

  machineConnect(kind: ConnectKind, o: ConnectOpts = {}) {
    return this.run(async () => {
      if (machineKind(this.lib.machine) === 'printer') throw new StudioError(409, "Send prints from the Make tab: download the G-code for the SD card, or send it to a Klipper printer over Wi-Fi. Live USB control of printers is coming next.")
      if (this.machine) { await this.machine.client.disconnect(); this.machine = null; this.machineMode = 'none' }
      let client
      if (kind === 'simulator') client = new SimulatedMachine(this.lib.machine, this.simSpeed, true)
      else if (kind === 'fluidnc') {
        if (!o.host) throw new StudioError(422, "Enter the machine's address (for example fluidnc.local or 192.168.1.50).")
        if (!/^[A-Za-z0-9.\-]{1,100}$/.test(o.host)) throw new StudioError(422, 'That does not look like a valid host name or IP address.')
        client = new FluidNCClient(o.host, o.ws_port ?? 81, o.http_port ?? 80)
      } else if (kind === 'grbl') client = new GrblSerialClient(o.port ?? await requestSerialPort(), o.baud ?? 115200)
      else throw new StudioError(422, "Machine kind must be 'simulator', 'fluidnc' or 'grbl'.")
      await client.connect()
      this.machine = new MachineController(client, this.lib.machine)
      this.machineMode = kind
      return this.machineStatus()
    })
  }
  machineDisconnect() { return this.run(async () => { if (this.machine) await this.machine.client.disconnect(); this.machine = null; this.machineMode = 'none'; return { connected: false } }) }
  jog(dx: number, dy: number, dz: number, feed = 1000) { return this.run(async () => { await this.mc().jog(dx, dy, dz, feed); return { ok: true } }) }
  console(line: string) {
    return this.run(async () => {
      if (!line || line.length > 120) throw new StudioError(422, 'Type one command (up to 120 characters).')
      if (this.runJobId) throw new MachineRefused('A job is running. Use Pause or Stop instead of typing commands.')
      return { ok: true, line: line.trim(), reply: await this.mc().console(line) }
    })
  }
  home() { return this.run(async () => { await this.mc().home(); return { ok: true } }) }
  unlock() { return this.run(async () => { await this.mc().unlock(); return { ok: true } }) }
  hold() { return this.run(async () => { await this.mc().hold(); return { ok: true } }) }
  resume() { return this.run(async () => { await this.mc().resume(); return { ok: true } }) }
  stop() { return this.run(async () => { await this.mc().reset(); return { ok: true } }) }
  zero(b: { plate_thickness?: number | null; xy?: boolean; tool_diameter?: number }) { return this.run(() => this.mc().zeroWithTouchPlate(b)) }
  toolChange(next: string) { return this.run(() => this.mc().toolChange(next)) }
  toolChanged(plate?: number | null) { return this.run(() => this.mc().confirmToolChanged(plate ?? null)) }
  door(open: boolean) {
    return this.run(async () => {
      const c = this.mc().client
      if (!(c instanceof SimulatedMachine)) throw new StudioError(400, 'The door is read from the real machine; this toggle only works with the simulator.')
      c.setDoor(open)
      return { door_open: open }
    })
  }
  scanBoard(b: { job_id?: string | null; expected_w?: number; expected_l?: number; probe_diameter?: number; measure_size?: boolean; depth?: number }) {
    return this.run(async () => {
      let expected: [number, number] | null = null
      if (b.job_id) { const sm = (await this.job(b.job_id)).report?.stock_mm; if (sm) expected = [Number(sm[0]), Number(sm[1])] }
      if (b.expected_w && b.expected_l) expected = [b.expected_w, b.expected_l]
      return this.mc().scanBoard({ expected, probe_diameter: b.probe_diameter ?? 2, depth: b.depth ?? 3, measure_size: b.measure_size ?? true })
    })
  }
  clearPlacement() { return this.run(async () => { this.mc().clearPlacement(); return { cleared: true } }) }
  simStock(b: { x?: number; y?: number; angle?: number; w?: number; l?: number; thickness?: number }) {
    return this.run(async () => {
      const c = this.mc().client
      if (!(c instanceof SimulatedMachine)) throw new StudioError(409, 'Only the simulator has a pretend board.')
      const x = b.x ?? 100, y = b.y ?? 80, a = b.angle ?? 3, w = b.w ?? 360, l = b.l ?? 260, t = b.thickness ?? 19.05
      c.placeStock([x, y], a, [w, l], t, 1)
      const p = fromBoard([25, 25], [x, y], (a * Math.PI) / 180)
      c.pos = [p[0], p[1], Math.min(t + 30, c.p.travel_mm[2])]
      return { placed: true, corner: [x, y], angle: a, size: [w, l] }
    })
  }
  startJob(b: { job_id: string; file: string; air_cut?: boolean; confirm_first_run?: boolean }) {
    return this.run(async () => {
      const j = await this.job(b.job_id)
      if (!j.ok) throw new MachineRefused('The safety checks for this job did not all pass, so it cannot be sent to the machine: ' + ((j.report?.summary?.blocking_reasons ?? []) as string[]).slice(0, 3).join('; '))
      if (!j.files.includes(b.file) || !b.file.endsWith('.nc') || j.gcode[b.file] === undefined) throw new StudioError(404, 'That G-code file is not part of this job.')
      const runs = j.project_id ? (await this.store.listJobs(j.project_id)).filter(x => x.kind === 'run' && x.status === 'done') : []
      const first = runs.length === 0
      const r = await this.mc().startJob(b.file, j.gcode[b.file]!, { checks_ok: true, air_cut: b.air_cut, first_run: first, confirm_first_run: b.confirm_first_run })
      const run: JobRec = { id: uid(), project_id: j.project_id, created: now(), kind: 'run', status: 'running', ok: true, files: [r.file], material: j.material, est_time_s: j.est_time_s,
        finished: null, notes: j.id, report: null, checks: j.checks, gcode: {}, preview: null }
      await this.store.putJob(run)
      this.runJobId = run.id
      return { ...r, run_job_id: run.id, first_run: first }
    })
  }
}

function dimsDisplay(x: number, y: number, z: number) { return { width: fmtDual(x), length: fmtDual(y), thickness: fmtDual(z) } }
