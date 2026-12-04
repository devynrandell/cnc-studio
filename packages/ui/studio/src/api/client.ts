// The one API boundary of the screens. It used to call the Python server; now everything runs in this browser
// (the engine, in a worker) and is stored in the person's Kinotic account.
import { StudioError, type RGBA } from "@cnc-studio/engine";
import type { ImportResult, CadModel } from "../lib/cad";
import { studio } from "../studio";
import type { CatalogModel, MachineGuide, Connection, CamResult, LaserTestResult, ChatResponse, Feeds, Placement, Project as Proj, Health, JobBrief, LibraryLimits, MachineKind, MachineProfile, MachineStatus, Material, Project, Template, Tool, Toolpath } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public refused = false) { super(message); }
}

/** Call the studio; its errors become ApiErrors (plain-language message, status, refused). */
async function call<T>(f: () => Promise<unknown>): Promise<T> {
  try {
    return (await f()) as T;
  } catch (e) {
    if (e instanceof StudioError) throw new ApiError(e.status, e.message, e.refused);
    if (e instanceof ApiError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new ApiError(500, /fetch|network|connection/i.test(msg) ? "Can't reach your CNC Studio account. Check the connection and try again." : msg);
  }
}

/** A picture file -> RGBA pixels (longest side at most maxDim). */
export async function decodeImage(file: Blob, maxDim = 2000): Promise<RGBA> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new ApiError(422, "That file isn't a picture this browser can open. Try a JPG or PNG."); }
  const k = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const d = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: d.data };
}

const num = (v: string | undefined) => (v === undefined || v === "" ? undefined : Number(v));
const bool = (v: string | undefined) => (v === undefined || v === "" ? undefined : v === "true" || v === "1");
const MAX_UPLOAD = 12 * 1024 * 1024;

export interface SketchRequest {
  strokes: number[][][]; y_down?: boolean; symmetry?: string | null; mode: "cutout" | "engrave" | "pocket";
  thickness_mm?: number; depth_mm?: number | null; material?: string | null; create?: boolean; project_id?: string | null; name?: string;
}

/** Progress of the toolpath planner (it can take a while for a 3D carving). */
export const camProgress = { listener: null as ((frac: number, what: string) => void) | null };

export const api = {
  health: () => call<Health>(() => studio().health()),
  aiSettings: () => call<{ configured: boolean; model: string; key_hint: string | null }>(() => studio().aiSettings()),
  setAi: (b: { key?: string | null; model?: string | null }) => call<{ configured: boolean; model: string; key_hint: string | null }>(() => studio().setAi(b)),
  chat: (b: { project_id?: string | null; message?: string; answers?: Record<string, unknown> }) => call<ChatResponse>(() => studio().chat(b)),
  templates: () => call<Template[]>(() => studio().templates()),
  projectFromTemplate: (key: string, params: Record<string, unknown> = {}) => call<Project>(() => studio().projectFromTemplate(key, params)),
  projects: (q?: string) => call<Project[]>(() => studio().projects(q)),
  project: (id: string) => call<Project>(() => studio().project(id)),
  createCad3d: (name?: string) => call<Project>(() => studio().createCad3d(name)),
  saveCad3d: (id: string, doc: import("@cnc-studio/engine").Doc3D, thumbnail?: string | null, name?: string) => call<{ id: string; updated: number }>(() => studio().saveCad3d(id, doc, thumbnail, name)),
  patchProject: (id: string, b: { name?: string; params?: Record<string, unknown> }) => call<Project>(() => studio().patchProject(id, b)),
  duplicateProject: (id: string) => call<Project>(() => studio().duplicateProject(id)),
  deleteProject: (id: string) => call<{ deleted: string }>(() => studio().deleteProject(id)),
  cam: (id: string, b: Record<string, unknown> = {}) => call<CamResult>(() => studio().cam(id, b, (f, w) => camProgress.listener?.(f, w))),
  jobs: (projectId?: string) => call<JobBrief[]>(() => studio().jobs(projectId)),
  sketch: (b: SketchRequest) => call<{ paths: unknown[]; notes: string[]; svg: string; project?: Project }>(() => studio().sketch(b)),
  photo: (file: Blob, fields: Record<string, string>) => call<{ svg: string; notes: string[]; reminder: string; shapes: number; project?: Project }>(async () => {
    if (file.size > MAX_UPLOAD) throw new StudioError(413, "That picture is too big (limit 12 MB).");
    const img = await decodeImage(file);
    return studio().photo(img, { size_mm: num(fields.size_mm), mode: fields.mode, thickness_mm: num(fields.thickness_mm), depth_mm: num(fields.depth_mm) ?? null,
      material: fields.material || null, invert: bool(fields.invert) ?? null, threshold: num(fields.threshold) ?? null, create: bool(fields.create) ?? true,
      project_id: fields.project_id || null, name: fields.name });
  }),
  relief: (file: Blob, fields: Record<string, string>) => call<{ preview: string; width_mm: number; length_mm: number; max_depth_mm: number; project?: Project }>(async () => {
    if (file.size > MAX_UPLOAD) throw new StudioError(413, "That picture is too big (limit 12 MB).");
    const img = await decodeImage(file);
    return studio().relief(img, { width_mm: num(fields.width_mm), depth_mm: num(fields.depth_mm), thickness_mm: num(fields.thickness_mm), border_mm: num(fields.border_mm),
      light_is_high: bool(fields.light_is_high), smooth: num(fields.smooth), material: fields.material || null, create: bool(fields.create) ?? false, name: fields.name });
  }),
  stt: async (_audio: Blob): Promise<string> => {
    throw new ApiError(501, "Speech-to-text isn't available in this browser. Use your keyboard's microphone button instead.");
  },
  cadImport: (file: File, unit?: string) => call<ImportResult>(async () => studio().cadImport(new Uint8Array(await file.arrayBuffer()), file.name, unit || null)),
  newCad: (b: { name?: string; model?: CadModel } = {}) => call<Proj>(() => studio().newCad(b as any)),
  saveCad: (id: string, model: CadModel) => call<Proj>(() => studio().saveCad(id, model as any)),
  materials: () => call<Material[]>(() => studio().materials()),
  tools: () => call<Tool[]>(() => studio().tools()),
  saveTool: (t: Tool) => call<Tool>(() => studio().saveTool(t as any)),
  deleteTool: (key: string) => call<{ deleted: string }>(() => studio().deleteTool(key)),
  limits: () => call<LibraryLimits>(() => studio().limits()),
  feeds: (material: string, tool: string) => call<Feeds>(() => studio().feeds(material, tool)),
  machineProfile: () => call<MachineProfile>(() => studio().machineProfile()),
  solidToCam: (stl: Uint8Array, f: { name?: string; material?: string | null; base_mm?: number; margin_mm?: number; volume_mm3?: number | null; source?: string | null }) =>
    call<{ project: Project; part_mm: [number, number, number]; undercut_pct: number; notes: string[] }>(() => studio().solidToCam(stl, f) as any),
  printFile: (file: File, b: Record<string, unknown>) => call<CamResult>(async () => studio().printFile(new Uint8Array(await file.arrayBuffer()), file.name, b) as any),
  sendToKlipper: (jobId: string, host: string, port: number, start: boolean) => call<{ started: boolean; path: string }>(() => studio().sendToKlipper(jobId, host, port, start)),
  laserTest: (material: string, kind: "engrave" | "cut" = "engrave", thickness = 3) => call<LaserTestResult>(() => studio().laserTest(material, kind, thickness)),
  saveMachineProfile: (m: Partial<MachineProfile>, id?: string) => call<MachineProfile>(() => studio().putMachineProfile(m as any, id)),
  machines: () => call<{ machines: MachineProfile[]; active_id: string; kinds: { kind: MachineKind; label: string; blurb: string }[] }>(() => studio().machines()),
  addMachine: (kind: MachineKind, name?: string) => call<MachineProfile>(() => studio().addMachine(kind, name)),
  selectMachine: (id: string) => call<MachineProfile>(() => studio().selectMachine(id)),
  catalog: (kind?: MachineKind) => call<CatalogModel[]>(() => studio().catalog(kind) as any),
  machineGuide: (kind: MachineKind) => call<MachineGuide>(() => studio().machineGuide(kind) as any),
  catalogProfile: (id: string) => call<MachineProfile>(() => studio().catalogProfile(id) as any),
  addCatalogMachine: (id: string, name?: string) => call<MachineProfile>(() => studio().addCatalogMachine(id, name) as any),
  setConnection: (c: Connection, id?: string) => call<MachineProfile>(() => studio().setConnection(c, id) as any),
  sendJob: (jobId: string, start = true) => call<{ sent: { file: string; started: boolean; where: string; note?: string }[]; machine: string }>(() => studio().sendJob(jobId, start) as any),
  deleteMachine: (id: string) => call<{ deleted: string; active_id: string }>(() => studio().deleteMachine(id)),
  exportData: () => call<Record<string, unknown>>(() => studio().exportData()),
  importData: (data: unknown) => call<{ projects: number; jobs: number }>(() => studio().importData(data)),
  deleteAllData: () => call<{ projects: number; jobs: number }>(() => studio().deleteAllData()),
  toolpath: (url: string) => call<Toolpath>(() => studio().toolpath(url)),
  /** A job's G-code text, in GRBL form or converted for another controller. */
  gcode: (jobId: string, file: string, post = "grbl") => call<{ name: string; text: string }>(() => studio().gcode(jobId, file, post)),
  machine: {
    status: () => call<MachineStatus>(() => studio().machineStatus()),
    /** USB: the browser asks the person to pick the port (Chrome or Edge). Wi-Fi: only when the app runs locally over http. */
    connect: (kind: "simulator" | "fluidnc" | "grbl", host?: string) => call<MachineStatus>(() => studio().machineConnect(kind, { host })),
    disconnect: () => call<{ connected: boolean }>(() => studio().machineDisconnect()),
    jog: (dx: number, dy: number, dz: number, feed = 1000) => call(() => studio().jog(dx, dy, dz, feed)),
    home: () => call(() => studio().home()),
    console: (line: string) => call<{ ok: boolean; line: string; reply: string[] }>(() => studio().console(line)),
    hold: () => call(() => studio().hold()),
    resume: () => call(() => studio().resume()),
    stop: () => call(() => studio().stop()),
    unlock: () => call(() => studio().unlock()),
    zero: (b: { plate_thickness?: number; xy?: boolean; tool_diameter?: number }) => call<{ ok: boolean; steps: string[]; contact_z: number; plate_thickness: number }>(() => studio().zero(b)),
    toolChange: (next_tool: string) => call<{ instruction: string }>(() => studio().toolChange(next_tool)),
    toolChanged: (plate_thickness?: number) => call<{ ok: boolean; steps: string[] }>(() => studio().toolChanged(plate_thickness)),
    door: (open: boolean) => call(() => studio().door(open)),
    startJob: (b: { job_id: string; file: string; air_cut?: boolean; confirm_first_run?: boolean }) => call<{ file: string; air_cut: boolean; first_run: boolean; rotated_deg?: number }>(() => studio().startJob(b)),
    scanBoard: (b: { job_id?: string | null; probe_diameter?: number; expected_w?: number; expected_l?: number; measure_size?: boolean }) => call<Placement>(() => studio().scanBoard(b)),
    clearPlacement: () => call<{ cleared: boolean }>(() => studio().clearPlacement()),
    simStock: (b: { x?: number; y?: number; angle?: number; w?: number; l?: number; thickness?: number }) => call<{ placed: boolean }>(() => studio().simStock(b)),
  },
};

export const fileUrl = (path: string) => path;
