// Material, tool and machine libraries (defaults + editable). Plain data, so the app can store them as JSON.
import { INCH } from './units'
import { EngineError, fmtG } from './util'

export const CHIPLOAD_SOURCE =
  "CNC Handbook ch.18 'Router chip loads' (Onsrud/ShopBot ranges for a 1/4 in tool), " +
  'chosen in the low-to-middle of the range for a hobby/desktop machine; scaled linearly with tool diameter.'

export interface Material {
  key: string
  name: string
  group: string // wood | sheet | plastic | metal
  advanced: boolean
  chip_load_range_in: [number, number] // for a 1/4 in tool, inches per tooth
  chip_load_in: number
  rpm: number
  doc_factor: number
  stepover: number
  plunge_factor: number
  aliases: string[]
  notes: string
  source: string
}

export const TOOL_KINDS = ['flat', 'vbit', 'ball', 'surfacing', 'edge'] as const
export const CUT_TYPES = ['upcut', 'downcut', 'compression', 'straight'] as const
export type ToolKind = (typeof TOOL_KINDS)[number]
export type CutType = (typeof CUT_TYPES)[number]

export interface Tool {
  key: string
  name: string
  kind: ToolKind
  diameter: number
  flutes: number
  flute_length: number
  stickout: number
  max_doc: number
  angle: number | null
  shank: number
  active: boolean
  cut_type: CutType
  brand: string
  part_number: string
  notes: string
}
export const radius = (t: Tool) => t.diameter / 2

export type MachineKind = 'router' | 'mill' | 'laser' | 'plasma' | 'printer'
export const MACHINE_KINDS: { kind: MachineKind; label: string; blurb: string }[] = [
  { kind: 'router', label: 'CNC router', blurb: 'Wood, plastics and soft metals with spinning bits' },
  { kind: 'mill', label: 'CNC mill', blurb: 'Rigid machine for metal parts' },
  { kind: 'laser', label: 'Laser engraver', blurb: 'Engrave and cut wood, acrylic, leather and more' },
  { kind: 'plasma', label: 'Plasma table', blurb: 'Cut sheet steel and aluminium' },
  { kind: 'printer', label: '3D printer', blurb: 'Print plastic parts layer by layer' },
]
export type LaserSource = 'diode' | 'co2' | 'fiber' | 'uv'
export interface LaserSettings {
  /** diode (blue), CO2 (tube / RF), fiber (incl. MOPA) or UV */ source?: LaserSource
  /** galvo (mirror-scanned) head instead of a moving gantry: marks fast but takes jobs only from its maker's software */ galvo?: boolean
  /** optical output power, W */ power_w: number
  /** the controller's S value for 100% power (GRBL $30) */ s_max: number
  /** M4 dynamic power (power follows speed in corners) instead of M3 constant */ dynamic_power: boolean
  air_assist: boolean
  /** width of the burned line, mm */ kerf_mm: number
}
export interface PlasmaSettings {
  amps: number; kerf_mm: number; pierce_delay_s: number; pierce_height_mm: number; cut_height_mm: number
  /** torch height control on the table */ thc: boolean
}
export interface PrinterSettings {
  nozzle_mm: number; filament_mm: number; hotend_max_c: number; bed_max_c: number; heated_bed: boolean
  firmware: 'marlin' | 'klipper'; /** bed origin in the centre (delta / some printers) */ origin_center: boolean
  /** extruder on the print head (true) or a Bowden tube (false) */ direct_drive?: boolean
  /** fdm (filament, default), resin (SLA / MSLA vat) or sls (powder bed) — only filament printers are sliced here */ process?: PrintProcess
}
export type PrintProcess = 'fdm' | 'resin' | 'sls'

/** How the app gets a job onto the machine. */
export type ConnMethod =
  | 'usb-grbl'      // GRBL / grblHAL over USB (Web Serial), streamed and controlled from the Control screen
  | 'wifi-fluidnc'  // FluidNC over Wi-Fi (WebSocket, through the Wi-Fi bridge)
  | 'moonraker'     // Klipper printers (Moonraker HTTP: Creality K2, Qidi, Sovol, Voron…)
  | 'octoprint'     // OctoPrint (API key)
  | 'prusalink'     // Prusa printers on the local network (PrusaLink, user + password)
  | 'buildbotics'   // Onefinity / Buildbotics controller (beta)
  | 'usb-marlin'    // Marlin printers over USB (Web Serial)
  | 'file'          // no direct link: download the file and load it on the machine (USB stick, maker's app…)
export interface Connection { method: ConnMethod; host?: string; port?: number; api_key?: string; user?: string; password?: string }

export interface MachineProfile {
  /** set when a machine is one of several in an account */ id?: string
  /** how jobs get to the machine */ connection?: Connection
  /** the catalog model this profile came from */ catalog_id?: string
  /** the G-code dialect its controller expects (see cam/post.ts) */ post?: string
  /** what the machine is (default: router) */ kind?: MachineKind
  laser?: LaserSettings
  plasma?: PlasmaSettings
  printer?: PrinterSettings
  name: string
  travel_mm: [number, number, number]
  spindle_rpm: [number, number]
  max_feed_mm_min: number
  max_plunge_mm_min: number
  rapid_mm_min: number
  max_ramp_deg: number
  max_shank_mm: number
  spoilboard_allowance_mm: number
  stock_margin_mm: number
  clearance_z: number
  safe_z: number
  spindle_wait_s: number
  interlock: boolean
  probe_plate_thickness_mm: number
  probe_seek_mm_min: number
  work_origin_mm: [number, number]
}

export const defaultMachine = (): MachineProfile => ({
  id: 'm1', kind: 'router',
  name: 'Studio 610x460 (FluidNC)', travel_mm: [610, 460, 100], spindle_rpm: [8000, 24000], max_feed_mm_min: 5000,
  max_plunge_mm_min: 1200, rapid_mm_min: 5000, max_ramp_deg: 10, max_shank_mm: 7, spoilboard_allowance_mm: 0.5,
  stock_margin_mm: 15, clearance_z: 10, safe_z: 2, spindle_wait_s: 3, interlock: true, probe_plate_thickness_mm: 19,
  probe_seek_mm_min: 150, work_origin_mm: [0, 0],
})

/** A sensible starting profile for each kind of machine (edit to match yours). */
export function machinePreset(kind: MachineKind): MachineProfile {
  const base = defaultMachine()
  switch (kind) {
    case 'router': return { ...base, kind, name: 'My CNC router' }
    case 'mill': return { ...base, kind, name: 'My CNC mill', travel_mm: [300, 200, 250], spindle_rpm: [100, 10000], max_feed_mm_min: 2000,
      max_plunge_mm_min: 300, rapid_mm_min: 3000, max_ramp_deg: 5, max_shank_mm: 10, stock_margin_mm: 10, probe_plate_thickness_mm: 10 }
    case 'laser': return { ...base, kind, name: 'My laser engraver', travel_mm: [400, 400, 50], spindle_rpm: [0, 1000], max_feed_mm_min: 6000,
      max_plunge_mm_min: 6000, rapid_mm_min: 6000, max_shank_mm: 0, stock_margin_mm: 3, clearance_z: 0, safe_z: 0, spindle_wait_s: 0, interlock: false,
      laser: { source: 'diode', power_w: 10, s_max: 1000, dynamic_power: true, air_assist: true, kerf_mm: 0.1 } }
    case 'plasma': return { ...base, kind, name: 'My plasma table', travel_mm: [1220, 1220, 80], spindle_rpm: [0, 0], max_feed_mm_min: 8000,
      max_plunge_mm_min: 1000, rapid_mm_min: 10000, max_shank_mm: 0, stock_margin_mm: 10, clearance_z: 15, safe_z: 5, spindle_wait_s: 0, interlock: false,
      plasma: { amps: 45, kerf_mm: 1.5, pierce_delay_s: 0.5, pierce_height_mm: 3.8, cut_height_mm: 1.5, thc: true } }
    case 'printer': return { ...base, kind, name: 'My 3D printer', travel_mm: [220, 220, 250], spindle_rpm: [0, 0], max_feed_mm_min: 12000,
      max_plunge_mm_min: 600, rapid_mm_min: 12000, max_shank_mm: 0, stock_margin_mm: 5, clearance_z: 0, safe_z: 0, spindle_wait_s: 0, interlock: false,
      printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 260, bed_max_c: 100, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } }
  }
}
export const machineKind = (m: MachineProfile): MachineKind => m.kind ?? 'router'
export const isCutter = (m: MachineProfile) => ['router', 'mill'].includes(machineKind(m))

/** Plain-language problems with a machine profile (empty = fine). */
export function validateMachine(m: MachineProfile): string[] {
  const bad: string[] = []
  const range = (v: unknown, lo: number, hi: number, what: string) => { if (!(typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi)) bad.push(`${what} must be between ${lo} and ${hi}`) }
  const kind = machineKind(m)
  if (!MACHINE_KINDS.some(k => k.kind === kind)) bad.push('Unknown machine type')
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 60) bad.push('Give the machine a name (up to 60 characters)')
  if (!Array.isArray(m.travel_mm) || m.travel_mm.length !== 3) bad.push('The work area needs X, Y and Z')
  else { range(m.travel_mm[0], 50, 4000, 'Work area X (mm)'); range(m.travel_mm[1], 50, 4000, 'Work area Y (mm)'); range(m.travel_mm[2], 0, 1000, 'Z travel (mm)') }
  range(m.stock_margin_mm, 0, 100, 'Margin (mm)')
  range(m.max_feed_mm_min, 100, 60000, 'Top speed (mm/min)'); range(m.rapid_mm_min, 100, 60000, 'Rapid speed (mm/min)')
  if (kind === 'router' || kind === 'mill') {
    range(m.travel_mm?.[2], 20, kind === 'mill' ? 1000 : 600, 'Z travel (mm)')
    range(m.stock_margin_mm, 3, 100, 'Board margin (mm)')
    range(m.max_plunge_mm_min, 20, 20000, 'Plunge speed (mm/min)'); range(m.probe_plate_thickness_mm, 0.5, 50, 'Touch plate thickness (mm)')
    range(m.max_shank_mm, 1, 25, 'Largest collet (mm)')
    if (!Array.isArray(m.spindle_rpm) || m.spindle_rpm.length !== 2 || !(m.spindle_rpm[0] > 0 && m.spindle_rpm[1] >= m.spindle_rpm[0] && m.spindle_rpm[1] <= 60000)) bad.push('Spindle speed needs a lowest and highest RPM (up to 60000)')
  }
  if (kind === 'laser') {
    const l = m.laser
    if (!l) bad.push('Laser settings are missing')
    else { if (l.source && !['diode', 'co2', 'fiber', 'uv'].includes(l.source)) bad.push('Laser type must be diode, CO2, fiber or UV')
      range(l.power_w, 0.5, 200, 'Laser power (W)'); range(l.s_max, 1, 100000, 'Full-power S value'); range(l.kerf_mm, 0.01, 1, 'Laser line width (mm)') }
  }
  if (kind === 'plasma') {
    const p = m.plasma
    if (!p) bad.push('Plasma settings are missing')
    else { range(p.amps, 10, 200, 'Plasma current (A)'); range(p.kerf_mm, 0.3, 5, 'Kerf (mm)'); range(p.pierce_delay_s, 0, 5, 'Pierce delay (s)')
      range(p.pierce_height_mm, 0.5, 15, 'Pierce height (mm)'); range(p.cut_height_mm, 0.2, 10, 'Cut height (mm)') }
  }
  if (kind === 'printer') {
    const p = m.printer
    if (!p) bad.push('Printer settings are missing')
    else { range(p.nozzle_mm, 0.1, 2, 'Nozzle size (mm)'); if (![1.75, 2.85, 3].includes(p.filament_mm)) bad.push('Filament must be 1.75, 2.85 or 3 mm')
      range(p.hotend_max_c, 150, 500, 'Hotend max temperature (°C)'); range(p.bed_max_c, 0, 150, 'Bed max temperature (°C)')
      if (!['marlin', 'klipper'].includes(p.firmware)) bad.push('Firmware must be Marlin or Klipper')
      if (p.process && !['fdm', 'resin', 'sls'].includes(p.process)) bad.push('Print process must be filament, resin or powder') }
  }
  if ((kind === 'router' || kind === 'mill') && Array.isArray(m.travel_mm) && (m.travel_mm[0]! - 2 * m.stock_margin_mm < 50 || m.travel_mm[1]! - 2 * m.stock_margin_mm < 50))
    bad.push('That margin leaves no room for a part on this work area')
  return bad
}

const mat = (m: Partial<Material> & Pick<Material, 'key' | 'name'>): Material => ({
  group: 'wood', advanced: false, chip_load_range_in: [0.005, 0.02], chip_load_in: 0.006, rpm: 18000, doc_factor: 0.5,
  stepover: 0.4, plunge_factor: 0.3, aliases: [], notes: '', source: CHIPLOAD_SOURCE, ...m,
})

export const DEFAULT_MATERIALS: Material[] = [
  mat({ key: 'pine', name: 'Pine / softwood', chip_load_range_in: [0.002, 0.02], chip_load_in: 0.007, doc_factor: 0.6, stepover: 0.45,
    aliases: ['softwood', 'cedar', 'spruce', 'fir', 'pine'], notes: 'Soft: watch for tear-out and fuzz.' }),
  mat({ key: 'hardwood', name: 'Hardwood (walnut, oak, maple)', chip_load_range_in: [0.005, 0.02], chip_load_in: 0.006, doc_factor: 0.5, stepover: 0.4,
    aliases: ['walnut', 'oak', 'maple', 'cherry', 'birch', 'ash', 'beech', 'mahogany', 'hardwood', 'bamboo', 'teak'] }),
  mat({ key: 'plywood', name: 'Plywood', group: 'sheet', chip_load_range_in: [0.005, 0.02], chip_load_in: 0.006, doc_factor: 0.5, stepover: 0.4,
    aliases: ['plywood', 'ply', 'baltic birch'], notes: 'Use a sharp up/down-cut bit; glue lines dull bits.' }),
  mat({ key: 'mdf', name: 'MDF', group: 'sheet', chip_load_range_in: [0.005, 0.02], chip_load_in: 0.007, doc_factor: 0.6, stepover: 0.45,
    aliases: ['mdf', 'particleboard', 'chipboard', 'hardboard'], notes: 'Very dusty: use dust extraction and a mask.' }),
  mat({ key: 'acrylic', name: 'Acrylic', group: 'plastic', chip_load_range_in: [0.006, 0.012], chip_load_in: 0.006, rpm: 16000, doc_factor: 0.3, stepover: 0.35,
    plunge_factor: 0.25, aliases: ['acrylic', 'perspex', 'plexiglass', 'pmma', 'plexiglas'],
    notes: 'Single-flute upcut recommended; too slow a feed melts the plastic.' }),
  mat({ key: 'hdpe', name: 'HDPE', group: 'plastic', chip_load_range_in: [0.004, 0.012], chip_load_in: 0.006, rpm: 16000, doc_factor: 0.4, stepover: 0.4,
    plunge_factor: 0.25, aliases: ['hdpe', 'polyethylene', 'cutting board', 'pe'], notes: 'Gummy: keep chips clearing.' }),
  mat({ key: 'aluminium_6061', name: 'Aluminium 6061 (advanced)', group: 'metal', advanced: true, chip_load_range_in: [0.003, 0.01],
    chip_load_in: 0.003, rpm: 18000, doc_factor: 0.2, stepover: 0.25, plunge_factor: 0.15,
    aliases: ['aluminium', 'aluminum', '6061', 'alu'],
    notes: 'ADVANCED: needs lubricant/air blast, rigid clamping and a single-flute bit. Light machines can chatter.',
    source: CHIPLOAD_SOURCE + ' Aluminium 6061: Harvey 800-1500 SFM, 0.002 in/tooth for a 1/4 in tool (ch.18).' }),
]

/** Materials refused outright, with the plain-language reason. */
export const FORBIDDEN_MATERIALS: Record<string, string> = {
  pvc: 'PVC gives off chlorine gas (and corrosive hydrochloric acid) when cut. It is not allowed on this machine.',
  vinyl: 'Vinyl/PVC gives off chlorine gas when cut. It is not allowed on this machine.',
  fiberglass: 'Fibreglass dust is a serious lung hazard and wrecks bits. It is not allowed on this machine.',
  fibreglass: 'Fibreglass dust is a serious lung hazard and wrecks bits. It is not allowed on this machine.',
  g10: 'G10/FR4 glass-epoxy dust is a serious lung hazard. It is not allowed on this machine.',
  'carbon fiber': 'Carbon-fibre dust is conductive and a lung hazard. It is not allowed on this machine.',
  'carbon fibre': 'Carbon-fibre dust is conductive and a lung hazard. It is not allowed on this machine.',
  magnesium: 'Magnesium chips are a fire hazard. It is not allowed on this machine.',
  steel: 'Steel is far beyond what this router can cut. It is not allowed on this machine.',
  stainless: 'Stainless steel is far beyond what this router can cut. It is not allowed on this machine.',
  titanium: 'Titanium is far beyond what this router can cut. It is not allowed on this machine.',
  brass: 'Brass is not supported on this machine.',
  copper: 'Copper is not supported on this machine.',
  polycarbonate: 'Polycarbonate melts and gums bits on this machine and is not supported.',
  lexan: 'Polycarbonate melts and gums bits on this machine and is not supported.',
  'mdf-formaldehyde': 'Not supported.',
  glass: 'Glass cannot be cut with a router bit.',
  stone: 'Stone cannot be cut with these bits.',
  'pressure treated': 'Pressure-treated lumber contains toxic preservatives; dust is hazardous. Not allowed.',
}

const tool = (t: Partial<Tool> & Pick<Tool, 'key' | 'name' | 'diameter' | 'flute_length' | 'stickout' | 'max_doc'>): Tool => ({
  kind: 'flat', flutes: 2, angle: null, shank: 6.35, active: true, cut_type: 'upcut', brand: '', part_number: '', notes: '', ...t,
})

export const DEFAULT_TOOLS: Tool[] = [
  tool({ key: 'flat_1_8', name: '1/8" 2-flute flat end mill', diameter: 3.175, flute_length: 15.9, stickout: 28, max_doc: 1.6, shank: 3.175 }),
  tool({ key: 'flat_1_4', name: '1/4" 2-flute flat end mill', diameter: 6.35, flute_length: 25.4, stickout: 38, max_doc: 3.2, shank: 6.35 }),
  tool({ key: 'vbit_60', name: '60° V-bit', kind: 'vbit', diameter: 6.35, flute_length: 12, stickout: 28, max_doc: 2.5, angle: 60, shank: 6.35, cut_type: 'straight' }),
  tool({ key: 'vbit_90', name: '90° V-bit', kind: 'vbit', diameter: 12.7, flute_length: 10, stickout: 28, max_doc: 3, angle: 90, shank: 6.35, cut_type: 'straight' }),
  tool({ key: 'ball_1_8', name: '1/8" ball nose', kind: 'ball', diameter: 3.175, flute_length: 12.7, stickout: 25, max_doc: 1, shank: 3.175 }),
  // catalog: common woodworking bits, off until the user marks them "in my rack"
  tool({ key: 'comp_1_4', name: '1/4" compression spiral (1" cut)', diameter: 6.35, flute_length: 25.4, stickout: 38, max_doc: 3.2,
    cut_type: 'compression', active: false,
    notes: 'Clean top and bottom edges on plywood and through-cuts. Needs a first pass deeper than its short upcut section.' }),
  tool({ key: 'down_1_4', name: '1/4" downcut spiral (1" cut)', diameter: 6.35, flute_length: 25.4, stickout: 38, max_doc: 2.5,
    cut_type: 'downcut', active: false, notes: 'Crisp top edge for shallow pockets, inlays and lettering; packs chips in deep slots.' }),
  tool({ key: 'long_1_4', name: '1/4" upcut spiral, long (1-1/4" cut)', diameter: 6.35, flute_length: 31.75, stickout: 45, max_doc: 3.2,
    active: false, notes: 'Reaches through boards up to about 1-1/4 in thick. More stick-out: keep passes conservative.' }),
  tool({ key: 'down_1_8', name: '1/8" downcut spiral', diameter: 3.175, flute_length: 12.7, stickout: 25, max_doc: 1.2, shank: 3.175,
    cut_type: 'downcut', active: false, notes: 'Fine lettering and detail without top-edge fuzz.' }),
  tool({ key: 'surf_1', name: '1" spoilboard surfacing bit', kind: 'surfacing', diameter: 25.4, flutes: 3, flute_length: 8, stickout: 30,
    max_doc: 1, cut_type: 'straight', active: false,
    notes: 'Flattening slabs and the spoilboard (reference only for now: not used by the auto toolpaths).' }),
  tool({ key: 'round_1_4r', name: '1/4" radius roundover (bearing)', kind: 'edge', diameter: 19.05, flute_length: 9.5, stickout: 30,
    max_doc: 3, cut_type: 'straight', active: false, notes: 'Edge profiling (reference only for now: not used by the auto toolpaths).' }),
]

export const PLANNABLE_KINDS: ToolKind[] = ['flat', 'vbit', 'ball']

export class UnknownMaterial extends EngineError { constructor(m: string) { super(m, 'UnknownMaterial') } }
export class ForbiddenMaterial extends EngineError { constructor(m: string) { super(m, 'ForbiddenMaterial') } }
export class ToolRejected extends EngineError { constructor(m: string) { super(m, 'ToolRejected') } }

/** Field checks the Python model validators made. Returns plain messages (empty when the tool is fine). */
export function validateTool(t: Tool): string[] {
  const e: string[] = []
  if (!/^[a-z0-9_]{1,40}$/.test(t.key)) e.push('The key must be 1-40 lowercase letters, digits or underscores.')
  if (!t.name || t.name.length > 80) e.push('The name must be 1-80 characters.')
  if (!TOOL_KINDS.includes(t.kind)) e.push(`kind must be one of ${TOOL_KINDS.join(', ')}`)
  if (!CUT_TYPES.includes(t.cut_type)) e.push(`cut_type must be one of ${CUT_TYPES.join(', ')}`)
  if (!(t.diameter > 0 && t.diameter <= 60)) e.push('The diameter must be more than 0 and at most 60 mm.')
  if (!(t.flutes >= 1 && t.flutes <= 8)) e.push('Flutes must be 1 to 8.')
  if (!(t.flute_length > 0 && t.flute_length <= 120)) e.push('The cutting length must be more than 0 and at most 120 mm.')
  if (!(t.stickout > 0 && t.stickout <= 150)) e.push('The stick-out must be more than 0 and at most 150 mm.')
  if (!(t.max_doc > 0 && t.max_doc <= 60)) e.push('The deepest pass must be more than 0 and at most 60 mm.')
  if (!(t.shank > 0 && t.shank <= 25)) e.push('The shank must be more than 0 and at most 25 mm.')
  if (t.kind === 'vbit' && !t.angle) e.push('A V-bit needs its included angle (e.g. 60 or 90 degrees).')
  if (t.max_doc > t.flute_length) e.push("The deepest pass can't be more than the bit's cutting length.")
  return e
}

export interface LibraryData { materials: Material[]; tools: Tool[]; machine: MachineProfile; removed_tools: string[]; machines?: MachineProfile[]; active_machine?: string }

/** In-memory libraries. The app persists `toJSON()` and rebuilds with `Library.fromJSON()`. */
export class Library {
  materials: Map<string, Material>
  tools: Map<string, Tool>
  /** every machine in the account; `machine` is the active one */
  machines: MachineProfile[]
  activeMachine: string
  removedTools: Set<string>
  get machine(): MachineProfile { return this.machines.find(m => m.id === this.activeMachine) ?? this.machines[0]! }
  set machine(m: MachineProfile) {
    const id = m.id ?? this.machine?.id ?? 'm1'
    const i = this.machines.findIndex(x => x.id === id)
    const v = { ...m, id, kind: machineKind(m) }
    if (i >= 0) this.machines[i] = v; else this.machines.push(v)
    this.activeMachine = id
  }

  constructor(data?: Partial<LibraryData>) {
    this.materials = new Map((data?.materials ?? DEFAULT_MATERIALS).map(m => [m.key, structuredClone(m)]))
    this.removedTools = new Set(data?.removed_tools ?? [])
    this.tools = new Map((data?.tools ?? DEFAULT_TOOLS).map(t => [t.key, structuredClone(t)]))
    if (data?.tools) for (const t of DEFAULT_TOOLS) if (!this.tools.has(t.key) && !this.removedTools.has(t.key)) this.tools.set(t.key, structuredClone(t))
    const fill = (m: Partial<MachineProfile>, i: number): MachineProfile => {
      const kind = (m.kind ?? 'router') as MachineKind
      const p = machinePreset(kind)
      return { ...p, ...m, id: m.id ?? `m${i + 1}`, kind,
        ...(kind === 'laser' ? { laser: { ...p.laser!, ...(m.laser ?? {}) } } : {}),
        ...(kind === 'plasma' ? { plasma: { ...p.plasma!, ...(m.plasma ?? {}) } } : {}),
        ...(kind === 'printer' ? { printer: { ...p.printer!, ...(m.printer ?? {}) } } : {}) }
    }
    const list = data?.machines?.length ? data.machines : [{ ...defaultMachine(), ...(data?.machine ?? {}) }]
    this.machines = list.map(fill)
    this.activeMachine = data?.active_machine && this.machines.some(m => m.id === data.active_machine) ? data.active_machine : this.machines[0]!.id!
  }
  static fromJSON(d: Partial<LibraryData> | null | undefined) { return new Library(d ?? undefined) }
  toJSON(): LibraryData {
    return { materials: [...this.materials.values()], tools: [...this.tools.values()], machine: this.machine, removed_tools: [...this.removedTools].sort(), machines: this.machines, active_machine: this.activeMachine }
  }

  resolveMaterial(name: string): Material {
    const n = (name || '').trim().toLowerCase()
    for (const [bad, why] of Object.entries(FORBIDDEN_MATERIALS)) if (n.includes(bad)) throw new ForbiddenMaterial(why)
    const m0 = this.materials.get(n)
    if (m0) return m0
    for (const m of this.materials.values()) if (n === m.name.toLowerCase() || m.aliases.includes(n)) return m
    for (const m of this.materials.values()) {
      if (m.aliases.some(a => a.length > 3 && (n.split(/\s+/).includes(a) || n.includes(a)))) return m
    }
    throw new UnknownMaterial(`I don't have cutting data for '${name}'. Supported: ` + [...this.materials.values()].map(m => m.name).join(', ') + '.')
  }
  upsertMaterial(m: Material): Material { this.materials.set(m.key, m); return m }
  deleteMaterial(key: string) { this.materials.delete(key) }

  upsertTool(t: Tool): Tool {
    const errs = validateTool(t)
    if (errs.length) throw new ToolRejected(errs[0]!)
    if (t.shank > this.machine.max_shank_mm + 1e-6)
      throw new ToolRejected(`A ${fmtG(t.shank)} mm shank doesn't fit this machine's collet (max ${fmtG(this.machine.max_shank_mm)} mm).`)
    if (t.stickout < t.flute_length) throw new ToolRejected("Stick-out must be at least the cutting length (the collet can't grip the flutes).")
    this.tools.set(t.key, t)
    this.removedTools.delete(t.key)
    return t
  }
  deleteTool(key: string) {
    this.tools.delete(key)
    if (DEFAULT_TOOLS.some(d => d.key === key)) this.removedTools.add(key)
  }
  /** Bits the auto toolpaths may use: in the user's rack and of a kind the planner understands. */
  planningTools(): Map<string, Tool> {
    return new Map([...this.tools].filter(([, t]) => t.active && PLANNABLE_KINDS.includes(t.kind)))
  }
  /** Thickest board an active flat bit can cut all the way through. */
  maxThroughMm(throughExtra = 0.3): number {
    const flats = [...this.planningTools().values()].filter(t => t.kind === 'flat')
    if (!flats.length) return 0
    return Math.round(Math.max(...flats.map(t => Math.min(t.flute_length, t.stickout - 3) - throughExtra)) * 100) / 100
  }
  setMachine(m: MachineProfile) { this.machine = m; return m }
  tool(key: string): Tool {
    const t = this.tools.get(key)
    if (!t) throw new EngineError(`Unknown tool '${key}'.`)
    return t
  }
}

export const inToMm = (x: number) => x * INCH
