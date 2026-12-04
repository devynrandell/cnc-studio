// The Studio's storage on Kinotic: each signed-in person's projects, jobs and bit rack, private to their tenant.
import { CncJob, CncJobRepository, CncLibrary, CncLibraryRepository, CncProject, CncProjectRepository } from '@cnc-studio/domain'
import type { JobRec, LibraryData, ProjectRec, StudioStore } from '@cnc-studio/engine'
import { Pageable } from '@kinotic-ai/core'

const J = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v))
const P = <T>(s: string | null | undefined, fallback: T): T => { if (!s) return fallback; try { return JSON.parse(s) as T } catch { return fallback } }

async function all<T>(page: (p: Pageable) => Promise<{ content: T[] | null | undefined }>): Promise<T[]> {
  const out: T[] = []
  for (let n = 0; n < 50; n++) {
    const pg = await page(Pageable.create(n, 200))
    const c = pg.content ?? []
    out.push(...c)
    if (c.length < 200) break
  }
  return out
}

function toProject(r: ProjectRec): CncProject {
  const e = new CncProject()
  Object.assign(e, { id: r.id, name: r.name, created: r.created, updated: r.updated, objectType: r.object_type, material: r.material, status: r.status,
    specJson: J(r.spec), stateJson: J(r.state), paramsJson: J(r.params), conversationJson: J(r.conversation), thumbnail: r.thumbnail, reliefJson: J(r.relief), cad3dJson: r.cad3d ? J(r.cad3d) : null })
  return e
}
function fromProject(e: CncProject): ProjectRec {
  return { id: e.id, name: e.name, created: e.created, updated: e.updated, object_type: e.objectType, material: e.material, status: e.status,
    spec: P(e.specJson, null), state: P(e.stateJson, null), params: P(e.paramsJson, null), conversation: P(e.conversationJson, null), thumbnail: e.thumbnail ?? null, relief: P(e.reliefJson, null), cad3d: P(e.cad3dJson ?? null, null) }
}
function toJob(r: JobRec): CncJob {
  const e = new CncJob()
  Object.assign(e, { id: r.id, projectId: r.project_id, created: r.created, kind: r.kind, status: r.status, ok: r.ok, files: r.files, material: r.material,
    estTimeS: r.est_time_s, finished: r.finished, notes: r.notes, reportJson: J({ report: r.report, checks: r.checks }), gcodeJson: J(r.gcode), preview: r.preview })
  return e
}
function fromJob(e: CncJob): JobRec {
  const rc = P<{ report: any; checks: any }>(e.reportJson, { report: null, checks: null })
  return { id: e.id, project_id: e.projectId, created: e.created, kind: e.kind as JobRec['kind'], status: e.status, ok: e.ok, files: e.files ?? [], material: e.material,
    est_time_s: e.estTimeS, finished: e.finished, notes: e.notes, report: rc.report, checks: rc.checks, gcode: P(e.gcodeJson, {}), preview: e.preview ?? null }
}
/** Lists leave out the large parts (G-code, previews, carvings), which only reads by id need. */
const light = <T extends object>(x: T, keys: (keyof T)[]) => { const c = { ...x }; for (const k of keys) (c as any)[k] = null; return c }

export class KinoticStore implements StudioStore {
  private projects = new CncProjectRepository()
  private jobs = new CncJobRepository()
  private library = new CncLibraryRepository()

  async listProjects() { return (await all<CncProject>(p => this.projects.findAll(p))).map(e => fromProject(light(e, ['reliefJson', 'stateJson', 'cad3dJson']))) }
  async getProject(id: string) { const e = await this.projects.findById(id); return e ? fromProject(e) : null }
  async putProject(p: ProjectRec) { await this.projects.save(toProject(p)) }
  async deleteProject(id: string) { await this.projects.deleteById(id) }
  async listJobs(projectId?: string | null) {
    const js = await all<CncJob>(p => this.jobs.findAll(p))
    return js.filter(j => !projectId || j.projectId === projectId).map(e => fromJob(light(e, ['gcodeJson', 'preview'])))
  }
  async getJob(id: string) { const e = await this.jobs.findById(id); return e ? fromJob(e) : null }
  async putJob(j: JobRec) { await this.jobs.save(toJob(j)) }
  async deleteJob(id: string) { await this.jobs.deleteById(id) }
  async getLibrary() { const e = await this.library.findById('library'); return e ? P<LibraryData | null>(e.dataJson, null) : null }
  async putLibrary(d: LibraryData) {
    const e = new CncLibrary()
    Object.assign(e, { id: 'library', updated: Date.now() / 1000, dataJson: JSON.stringify(d) })
    await this.library.save(e)
  }
  async getSettings() { const e = await this.library.findById('settings'); return e ? P<Record<string, any>>(e.dataJson, {}) : {} }
  async putSettings(st: Record<string, any>) {
    const e = new CncLibrary()
    Object.assign(e, { id: 'settings', updated: Date.now() / 1000, dataJson: JSON.stringify(st) })
    await this.library.save(e)
  }
}
