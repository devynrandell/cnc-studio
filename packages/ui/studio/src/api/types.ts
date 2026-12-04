// Types mirror the backend (cncstudio/app.py). Lengths are mm unless noted.
export interface Health {
  status: string;
  version: string;
  provider: { name: string; label: "AI" | "Offline helper"; model: string | null };
  machine: { mode: string; connected: boolean };
  frontend: boolean;
  stt: boolean;
}

export interface Chip { label: string; value: string | number | boolean }
export interface Question { id: string; field: string; text: string; chips: Chip[]; free_text: boolean }

export interface Dimensions {
  width_mm: number; length_mm: number; thickness_mm: number;
  display: { width: string; length: string; thickness: string };
}

export type ChatStatus = "needs_info" | "generated" | "error" | "chat";
export interface ChatResponse {
  project_id: string;
  reply: string;
  status: ChatStatus;
  questions: Question[];
  spec: Record<string, unknown> | null;
  summary: string;
  dimensions: Dimensions | null;
  changes: string[];
  used_fallback: boolean;
  warnings: string[];
  provider: string;
  files: Record<string, string>;
}

export interface TemplateParam { name: string; label: string; unit: string; min: number | null; max: number | null; step: number; kind: string; choices: string[] | null }
export interface Template { key: string; label: string; blurb: string; defaults: Record<string, unknown>; ask: string[]; params: TemplateParam[] }

export interface JobBrief { id: string; project_id: string | null; created: number; kind: string; status: string; ok: boolean | null; files: string[]; material: string | null; est_time_s: number | null; notes: string | null }

export interface Project {
  id: string; name: string; created: number; updated: number; object_type: string | null; material: string | null; status: string;
  thumbnail_url: string | null;
  spec?: Record<string, unknown>;
  params?: { dims?: Dimensions; summary?: string; warnings?: string[] } | null;
  conversation?: { role: "user" | "assistant"; text: string }[] | null;
  files?: Record<string, string>;
  latest_job?: JobBrief | null;
  cad3d?: import("@cnc-studio/engine").Doc3D;
}

export interface CheckResult { id: string; name: string; status: "pass" | "warn" | "fail"; detail: string; plain: string }
export interface FeedsSpeeds { rpm: number; feed: number; plunge: number; doc: number; stepover: number; chip_load_mm: number; note: string; source: string; formula: string }
export interface CamProgram { file: string; tool: string; tool_key: string; feeds: FeedsSpeeds; est_time_s: number; ops: Record<string, unknown>[]; checks: CheckResult[]; download_url: string }
export interface CamResult {
  job_id: string; project_id: string; ok: boolean; summary: string; blocking_reasons: string[]; warnings: string[];
  est_time_s: number; bits: number; stock_mm: number[]; material: string; programs: CamProgram[];
  check_counts: { n_pass: number; n_warn: number; n_fail: number }; preview_url: string; toolpath_url: string;
  operations?: CamOperation[];
  laser?: { ops: LaserOp[]; material: string; material_name: string; burn_m: number };
  printer?: PrintInfo;
  plasma?: PlasmaInfo;
}
export interface LaserOp { id: string; kind: string; label: string; feed: number; power_pct: number; passes: number; skipped: boolean }
export interface LaserTestResult { job_id: string; ok: boolean; summary: string; warnings: string[]; blocking_reasons: string[]; est_time_s: number; stock_mm: number[]; preview_url: string; file: string; download_url: string }
export interface CamOperation { id: string; kind: string; label: string; tool_key: string; tool: string; skipped: boolean }

export type MachineState = "Idle" | "Run" | "Hold" | "Alarm" | "Door" | "Home" | "Jog" | "Check" | "Sleep" | "Disconnected";
export interface MachineStatus {
  state: MachineState; sub: number | null; mpos: number[]; wpos: number[]; wco: number[]; feed: number; spindle: number;
  door_open: boolean; probe: boolean; homed: boolean; connected: boolean; message: string; mode: string;
  job: { file: string; progress: number; elapsed_s?: number; remaining_s?: number } | null; run_job_id?: string | null;
  placement?: Placement | null;
}

export interface Material { key: string; name: string; group: string; advanced: boolean; rpm: number; notes: string; aliases: string[] }
export type ToolKind = "flat" | "vbit" | "ball" | "surfacing" | "edge";
export type CutType = "upcut" | "downcut" | "compression" | "straight";
export interface Tool {
  key: string; name: string; kind: ToolKind; diameter: number; flutes: number; flute_length: number; stickout: number; max_doc: number;
  angle: number | null; shank: number; active: boolean; cut_type: CutType; brand: string; part_number: string; notes: string;
}
export interface LibraryLimits { max_through_mm: number; max_shank_mm: number; tools_in_rack: number; tools_total: number }
export interface Feeds { rpm: number; feed: number; plunge: number; doc: number; stepover: number; chip_load_mm: number; note: string; source: string; formula: string }
export type MachineKind = "router" | "mill" | "laser" | "plasma" | "printer";
export interface LaserSettings { source?: "diode" | "co2" | "fiber" | "uv"; galvo?: boolean; power_w: number; s_max: number; dynamic_power: boolean; air_assist: boolean; kerf_mm: number }
export interface PlasmaSettings { amps: number; kerf_mm: number; pierce_delay_s: number; pierce_height_mm: number; cut_height_mm: number; thc: boolean }
export interface PrinterSettings { nozzle_mm: number; filament_mm: number; hotend_max_c: number; bed_max_c: number; heated_bed: boolean; firmware: "marlin" | "klipper"; origin_center: boolean; direct_drive?: boolean; process?: "fdm" | "resin" | "sls" }
export interface MachineProfile {
  id?: string; kind?: MachineKind; laser?: LaserSettings; plasma?: PlasmaSettings; printer?: PrinterSettings;
  name: string; travel_mm: number[]; spindle_rpm: number[]; max_feed_mm_min: number; max_plunge_mm_min: number; rapid_mm_min: number; max_ramp_deg: number;
  max_shank_mm: number; spoilboard_allowance_mm: number; stock_margin_mm: number; clearance_z: number; safe_z: number; spindle_wait_s: number; interlock: boolean;
  probe_plate_thickness_mm: number; probe_seek_mm_min: number; work_origin_mm: number[];
  connection?: Connection; catalog_id?: string; post?: string;
}
export type ConnMethod = "usb-grbl" | "wifi-fluidnc" | "moonraker" | "octoprint" | "prusalink" | "buildbotics" | "usb-marlin" | "file";
export interface Connection { method: ConnMethod; host?: string; port?: number; api_key?: string; user?: string; password?: string }
export interface CatalogModel {
  id: string; brand: string; model: string; kind: MachineKind; current: boolean; travel_mm: [number, number, number]; specs: string[]; controller: string;
  connection: ConnMethod; port?: number; post: string; how: string; check?: string[]; source: string; ref?: string; note?: string;
}
export interface MachineGuide {
  materials: string; output: string; limitation: string; infrastructure: string; rfq: string[]; acceptance: string; safety: string; compare: string; selection: string;
}
export interface SimEvent { prog: number; seg: number; t: number; line: number; kind: "rapid" | "overload" | "plunge" | "holder" | "gouge" | "travel" | "spoilboard"; severity: "fail" | "warn"; at: [number, number, number]; value: number; area_mm2?: number; count: number }
export interface ToolpathBit { kind: string; diameter: number; flute_length: number; stickout: number; shank: number; angle: number | null }
export interface Toolpath {
  unit: string; stock: number[]; duration_s: number; mode?: "router" | "laser" | "plasma" | "printer"; kerf_mm?: number | null; layer_height?: number;
  programs: { file: string; tool: string; color: string; points: number[][]; kinds: number[]; times: number[]; duration_s: number; power?: number[]; bit?: ToolpathBit | null; events?: SimEvent[] }[];
}

export interface Placement {
  corner: [number, number]; angle_deg: number; top_z: number; size: [number | null, number | null]; expected: [number, number] | null;
  notes: string[]; ok: boolean; problem: string | null; steps?: string[]; applied?: boolean; size_min?: [boolean, boolean];
}
export interface PrintInfo {
  layers: number; filament_m: number; filament_g: number; size_mm: number[]; filament_name: string; overhang_mm2: number
  settings: { filament: string; quality: "draft" | "normal" | "fine"; layer_height_mm: number; walls: number; top_layers: number; bottom_layers: number; infill_pct: number; supports: boolean
    support_angle_deg: number; adhesion: "skirt" | "brim" | "none"; brim_mm: number; hotend_c: number; bed_c: number; fan_pct: number; speed_mm_s: number; line_width: number }
}
export interface PlasmaInfo {
  recipe: { feed: number; pierce_delay_s: number; pierce_height_mm: number; cut_height_mm: number; kerf_mm: number; amps: number; max_pierce_mm: number; max_sever_mm: number }
  material: string; material_name: string; pierces: number; cut_m: number; copies: number; small_holes: { skipped: number; slowed: number }
}
