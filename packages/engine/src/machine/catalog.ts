// Machine catalog: current, popular models for each machine type, with their makers' specs and how CNC Studio gets a
// job onto each one. Researched December 2026 from makers' spec pages (see `source`). Values marked in `check` were not
// published by the maker in a form we could confirm — the app asks the user to check them.
import { machinePreset, type ConnMethod, type MachineKind, type MachineProfile } from '../library'
import { RESEARCH_MODELS, RESEARCH_PRINTER_UPDATES, RESEARCH_UPDATES } from './catalog-research'
import { GENERIC_MODELS, MORE_MODELS } from './catalog-more'
export { MACHINE_GUIDE, PROCESS_SELECTION, type MachineGuide } from './catalog-research'

export interface CatalogModel {
  id: string
  brand: string
  model: string
  kind: MachineKind
  /** still sold new (false: discontinued but common) */ current: boolean
  travel_mm: [number, number, number]
  /** short spec lines shown on the card */ specs: string[]
  controller: string
  connection: ConnMethod
  /** default network port for the connection, if any */ port?: number
  /** the G-code dialect (cam/post.ts) */ post: string
  /** how jobs get to this machine, in plain words */ how: string
  /** profile values that differ from the type's starting profile */ profile?: Partial<MachineProfile>
  /** settings the maker doesn't publish clearly — the user should check them */ check?: string[]
  source: string
  /** source ID in the equipment research (R1, M4, L3…) */ ref?: string
  /** caveat shown with the specs (historical catalog, secondary source, nominal size) */ note?: string
}

const TRIM = { spindle_rpm: [10000, 30000] as [number, number] }
const GRBL_USB = 'Connect over USB from the Control screen (GRBL streaming). Works in Chrome or Edge.'
const r = (id: string, brand: string, model: string, travel: [number, number, number], specs: string[], controller: string, connection: ConnMethod,
  post: string, how: string, source: string, extra: Partial<CatalogModel> = {}): CatalogModel =>
  ({ id, brand, model, kind: 'router', current: true, travel_mm: travel, specs, controller, connection, post, how, source, profile: TRIM, ...extra })

const BASE: CatalogModel[] = [
  // ------------------------------------------------------------------ CNC routers
  r('shapeoko5pro-2x2', 'Carbide 3D', 'Shapeoko 5 Pro 2×2', [623, 623, 155], ['Ball screws + HG15 linear rails', '65 mm router mount (Carbide Compact Router / Makita)'],
    'Carbide Motion (GRBL)', 'usb-grbl', 'grbl', GRBL_USB, 'https://carbide3d.com/shapeoko/shapeoko5pro-specs/'),
  r('shapeoko5pro-4x2', 'Carbide 3D', 'Shapeoko 5 Pro 4×2', [1237, 623, 155], ['Ball screws + HG15 linear rails', 'Fits 2 ft wide sheets'],
    'Carbide Motion (GRBL)', 'usb-grbl', 'grbl', GRBL_USB, 'https://carbide3d.com/shapeoko/shapeoko5pro-specs/'),
  r('shapeoko5pro-4x4', 'Carbide 3D', 'Shapeoko 5 Pro 4×4', [1237, 1237, 155], ['Ball screws + HG15 linear rails', 'Fits 4×4 ft sheets'],
    'Carbide Motion (GRBL)', 'usb-grbl', 'grbl', GRBL_USB, 'https://carbide3d.com/shapeoko/shapeoko5pro-specs/'),
  r('shapeoko4-xxl', 'Carbide 3D', 'Shapeoko 4 XXL', [838, 838, 101], ['Belt drive', '65 mm router mount'],
    'Carbide Motion (GRBL)', 'usb-grbl', 'grbl', GRBL_USB, 'https://shop.carbide3d.com/collections/cnc-routers'),
  r('longmill-mk3-30x30', 'Sienci Labs', 'LongMill MK3 30×30', [813, 813, 130], ['Lead screws + linear guide rails', 'SLB-LITE controller (grblHAL)'],
    'grblHAL (SLB-LITE)', 'usb-grbl', 'grbl', `${GRBL_USB} grblHAL speaks the same protocol.`, 'https://easel.com/partners/machines/sienci-longmill-mk3'),
  r('longmill-mk3-48x30', 'Sienci Labs', 'LongMill MK3 48×30', [1245, 813, 130], ['Lead screws + linear guide rails', 'SLB-LITE controller (grblHAL)'],
    'grblHAL (SLB-LITE)', 'usb-grbl', 'grbl', `${GRBL_USB} grblHAL speaks the same protocol.`, 'https://easel.com/partners/machines/sienci-longmill-mk3'),
  r('altmill-mk2-4x4', 'Sienci Labs', 'AltMill MK2 4×4', [1265, 1251, 174], ['Closed-loop steppers, ball screws, linear rails', 'SLB-EXT controller (grblHAL), USB-C or Ethernet'],
    'grblHAL (SLB-EXT)', 'usb-grbl', 'grbl', `${GRBL_USB} grblHAL speaks the same protocol.`, 'https://sienci.zendesk.com/hc/en-us/articles/33153486824724-About-the-Altmill',
    { profile: { ...TRIM, max_feed_mm_min: 10000, rapid_mm_min: 10000 } }),
  r('onefinity-elite-gen2-foreman', 'Onefinity', 'Elite Gen 2 Foreman', [1245, 1254, 130], ['Closed-loop, ball screws', 'Redline controller (RTX-2)'],
    'Onefinity Redline', 'file', 'grbl', 'Download the G-code here and load it on the Redline controller (USB stick, or the Redline software on a PC/Mac).',
    'https://forum.onefinitycnc.com/t/launch-week-2025-day-5-introducing-the-all-new-gen-2-elite-series-by-onefinity-cnc/36549', { check: ['Z travel'] }),
  r('onefinity-apprentice', 'Onefinity', 'Apprentice', [419, 419, 100], ['Ball screws', 'Redline controller (RTX-1)'],
    'Onefinity Redline', 'file', 'grbl', 'Download the G-code here and load it on the Redline controller (USB stick, or the Redline software on a PC/Mac).',
    'https://www.onefinitycnc.com/post/which-controller-does-my-onefinity-machine-use', { check: ['Z travel'] }),
  r('onefinity-x50-woodworker', 'Onefinity', 'Woodworker X-50 (Buildbotics)', [816, 816, 133], ['Ball screws, 50 mm X rail', 'Buildbotics controller'],
    'Buildbotics', 'buildbotics', 'grbl', 'Sends over your network to the controller (beta). If it fails, open http://onefinity.local and upload the file there.',
    'https://www.easel.com/partners/machines/onefinity-original-x50', { current: false, port: 80 }),
  r('onefinity-x50-journeyman', 'Onefinity', 'Journeyman X-50 (Buildbotics)', [1222, 816, 133], ['Ball screws, 50 mm X rail', 'Buildbotics controller'],
    'Buildbotics', 'buildbotics', 'grbl', 'Sends over your network to the controller (beta). If it fails, open http://onefinity.local and upload the file there.',
    'https://www.easel.com/partners/machines/onefinity-original-x50', { current: false, port: 80 }),
  r('genmitsu-3018-pro', 'SainSmart', 'Genmitsu 3018-PRO', [300, 180, 45], ['Desktop kit, 775 spindle', 'GRBL board + offline controller'],
    'GRBL', 'usb-grbl', 'grbl', GRBL_USB, 'https://findingdulcinea.com/best-cnc-routers-for-hobbyist-woodworkers/', { profile: { spindle_rpm: [1000, 10000] } }),
  r('genmitsu-proverxl-4030', 'SainSmart', 'Genmitsu PROVerXL 4030', [400, 300, 110], ['Linear rails + ball screws', 'GRBL'],
    'GRBL', 'usb-grbl', 'grbl', GRBL_USB, 'https://www.peggyomara.com/?p=83572', { check: ['spindle speed range'] }),

  // ------------------------------------------------------------------ CNC mills (desktop / benchtop)
  { id: 'makera-carvera', brand: 'Makera', model: 'Carvera', kind: 'mill', current: true, travel_mm: [360, 240, 140], specs: ['200 W spindle, 15,000 rpm', 'Automatic tool changer, auto probing'],
    controller: 'Carvera (Makera)', connection: 'file', post: 'mach3', how: 'Download the G-code here and send it with the Carvera Controller app (USB or Wi-Fi). The file asks for tool 1 (T1 M6).',
    profile: { spindle_rpm: [1000, 15000] }, source: 'https://www.makera.com/products/carvera' },
  { id: 'makera-carvera-air', brand: 'Makera', model: 'Carvera Air', kind: 'mill', current: true, travel_mm: [300, 200, 130], specs: ['200 W spindle, 13,000 rpm', 'Quick tool changer, auto probing'],
    controller: 'Carvera (Makera)', connection: 'file', post: 'mach3', how: 'Download the G-code here and send it with the Carvera Controller app (USB or Wi-Fi).',
    profile: { spindle_rpm: [1000, 13000] }, source: 'https://3dmart.com.tw/en/products/makera-carveraair-desktop-cnc-machine' },
  { id: 'makera-z1', brand: 'Makera', model: 'Z1', kind: 'mill', current: true, travel_mm: [200, 200, 100], specs: ['150 W spindle, 13,000 rpm', 'Entry level'],
    controller: 'Carvera (Makera)', connection: 'file', post: 'mach3', how: 'Download the G-code here and send it with Makera\'s controller app.',
    profile: { spindle_rpm: [1000, 13000] }, source: 'https://eu.makera.com/pages/cnc-comparison' },
  { id: 'tormach-1100mx', brand: 'Tormach', model: '1100MX', kind: 'mill', current: true, travel_mm: [457, 279, 413], specs: ['BT30 spindle, power drawbar', 'PathPilot controller (LinuxCNC)'],
    controller: 'PathPilot', connection: 'file', post: 'linuxcnc', how: 'Download the .ngc here (LinuxCNC / PathPilot format) and load it on PathPilot from a USB drive, PathPilot HUB or a network share.',
    source: 'https://knowledgebase.tormach.com/1100mx/system-basics', check: ['spindle speed range'] },

  // ------------------------------------------------------------------ laser engravers
  { id: 'falcon2-pro-40w', brand: 'Creality Falcon', model: 'Falcon2 Pro 40W', kind: 'laser', current: true, travel_mm: [400, 415, 50], specs: ['40 W diode (+1.6 W fine module)', 'Enclosed, air assist'],
    controller: 'GRBL', connection: 'usb-grbl', post: 'grbl', how: GRBL_USB, profile: { laser: { source: 'diode', power_w: 40, s_max: 1000, dynamic_power: true, air_assist: true, kerf_mm: 0.1 } },
    source: 'https://www.cnx-software.com/2024/03/14/creality-falcon2-pro-bring-innovations-for-all-your-passions/' },
  { id: 'falcon2-pro-22w', brand: 'Creality Falcon', model: 'Falcon2 Pro 22W', kind: 'laser', current: true, travel_mm: [400, 415, 50], specs: ['22 W diode', 'Enclosed, air assist'],
    controller: 'GRBL', connection: 'usb-grbl', post: 'grbl', how: GRBL_USB, profile: { laser: { source: 'diode', power_w: 22, s_max: 1000, dynamic_power: true, air_assist: true, kerf_mm: 0.1 } },
    source: 'https://all3dp.com/2/creality-falcon-2-pro-vs-ortur-laser-master-3-differences/' },
  { id: 'ortur-lm3', brand: 'Ortur', model: 'Laser Master 3', kind: 'laser', current: true, travel_mm: [400, 380, 50], specs: ['20 W diode (10 W version too)', 'Open frame'],
    controller: 'GRBL', connection: 'usb-grbl', post: 'grbl', how: GRBL_USB, profile: { laser: { source: 'diode', power_w: 20, s_max: 1000, dynamic_power: true, air_assist: false, kerf_mm: 0.1 } },
    source: 'https://all3dp.com/2/creality-falcon-2-pro-vs-ortur-laser-master-3-differences/', check: ['S value for full power ($30)'] },
  { id: 'xtool-s1-40w', brand: 'xTool', model: 'S1 40W', kind: 'laser', current: true, travel_mm: [498, 319, 50], specs: ['40 W diode (10/20 W versions)', 'Enclosed, Class 1'],
    controller: 'xTool', connection: 'file', post: 'grbl', how: "xTool lasers take jobs only from xTool Creative Space or LightBurn. Download your design as SVG (Design → download) and open it there; CNC Studio can't send to xTool directly.",
    profile: { laser: { source: 'diode', power_w: 40, s_max: 1000, dynamic_power: true, air_assist: true, kerf_mm: 0.1 } }, source: 'https://www.xtool.com/blog' },
  { id: 'xtool-p2s', brand: 'xTool', model: 'P2S 55W CO2', kind: 'laser', current: true, travel_mm: [600, 305, 20], specs: ['55 W CO2', 'Cameras, autofocus, pass-through'],
    controller: 'xTool', connection: 'file', post: 'grbl', how: "xTool lasers take jobs only from xTool Creative Space or LightBurn. Download your design as SVG and open it there.",
    profile: { laser: { source: 'co2', power_w: 55, s_max: 1000, dynamic_power: false, air_assist: true, kerf_mm: 0.15 } }, source: 'https://www.xtool.com/blog' },

  // ------------------------------------------------------------------ 3D printers
  ...([
    ['bambu-a1-mini', 'A1 mini', [180, 180, 180], ['Open frame bed slinger', 'AMS lite (optional)']],
    ['bambu-a1', 'A1', [256, 256, 256], ['Open frame bed slinger', 'AMS lite (optional)']],
    ['bambu-p2s', 'P2S', [256, 256, 256], ['Enclosed CoreXY']],
    ['bambu-x2d', 'X2D', [256, 256, 260], ['Dual nozzle, heated chamber']],
    ['bambu-h2s', 'H2S', [340, 320, 340], ['Largest Bambu build volume']],
    ['bambu-h2d', 'H2D', [350, 320, 325], ['Dual nozzle, optional laser/cutter']],
  ] as [string, string, [number, number, number], string[]][]).map(([id, model, travel, specs]): CatalogModel => ({ id, brand: 'Bambu Lab', model, kind: 'printer', current: true, travel_mm: travel,
    specs, controller: 'Bambu (closed)', connection: 'file', post: 'grbl',
    how: "Bambu printers only accept jobs through Bambu Studio / Bambu Connect (or Developer Mode for advanced users). Download the STL from CNC Studio and slice it in Bambu Studio for now.",
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 300, bed_max_c: 100, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } },
    source: id === 'bambu-x2d' ? 'https://makers101.com/bambu-lab-x2d-specs-release-date/' : id === 'bambu-h2s' ? 'https://bambulab.com/en-gb/h2s' : 'https://bambuhub.net/bambu-cheatsheet.pdf',
    check: id === 'bambu-h2d' || id === 'bambu-p2s' ? ['build volume'] : undefined })),
  { id: 'prusa-core-one-plus', brand: 'Prusa', model: 'CORE One+', kind: 'printer', current: true, travel_mm: [250, 220, 270], specs: ['Enclosed CoreXY, 55 °C heated chamber', 'PrusaLink built in'],
    controller: 'Prusa firmware', connection: 'prusalink', port: 80, post: 'grbl', how: 'Sends over your network with PrusaLink (user "maker" and the password shown on the printer under Settings → Network).',
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 290, bed_max_c: 120, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } },
    source: 'https://www.prusa3d.com/product/prusa-core-one-kit-advanced-filtration-camera-bundle/' },
  { id: 'prusa-core-one-l-plus', brand: 'Prusa', model: 'CORE One L+', kind: 'printer', current: true, travel_mm: [300, 300, 330], specs: ['Enclosed CoreXY, 60 °C heated chamber', 'PrusaLink built in'],
    controller: 'Prusa firmware', connection: 'prusalink', port: 80, post: 'grbl', how: 'Sends over your network with PrusaLink (user "maker" and the password shown on the printer under Settings → Network).',
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 290, bed_max_c: 120, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } },
    source: 'https://www.prusa3d.com/product/prusa-core-one-l-4/' },
  { id: 'prusa-mk4s', brand: 'Prusa', model: 'MK4S', kind: 'printer', current: true, travel_mm: [250, 210, 220], specs: ['Bed slinger, input shaping', 'PrusaLink built in'],
    controller: 'Prusa firmware', connection: 'prusalink', port: 80, post: 'grbl', how: 'Sends over your network with PrusaLink (user "maker" and the password shown on the printer under Settings → Network).',
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 290, bed_max_c: 120, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } },
    source: 'https://help.prusa3d.com/article/prusalink-and-prusaconnect_302608' },
  { id: 'creality-k2-plus', brand: 'Creality', model: 'K2 Plus', kind: 'printer', current: true, travel_mm: [350, 350, 350], specs: ['Enclosed CoreXY, heated chamber', 'Klipper with Moonraker + Fluidd built in'],
    controller: 'Klipper (Creality OS)', connection: 'moonraker', port: 4408, post: 'grbl', how: "Sends over your network to the printer's built-in Moonraker (through Fluidd's port 4408).",
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 300, bed_max_c: 120, heated_bed: true, firmware: 'klipper', origin_center: false, direct_drive: true } },
    source: 'https://forum.creality.com/t/creality-k2-plus-cfs-frequently-asked-questions-you-should-know/21698' },
  { id: 'creality-ender3-v3', brand: 'Creality', model: 'Ender-3 V3', kind: 'printer', current: true, travel_mm: [220, 220, 250], specs: ['CoreXZ, up to 600 mm/s', 'Klipper (Creality OS), Wi-Fi'],
    controller: 'Klipper (Creality OS)', connection: 'moonraker', port: 7125, post: 'grbl',
    how: "Stock firmware doesn't take uploads from other apps: copy the file to the USB stick, or add Moonraker with the Creality Helper Script and CNC Studio can send over Wi-Fi.",
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 300, bed_max_c: 110, heated_bed: true, firmware: 'klipper', origin_center: false, direct_drive: true } },
    source: 'https://www.tomshardware.com/uk/3d-printing/creality-ender-3-v3-review' },
  { id: 'creality-ender3-v3-se', brand: 'Creality', model: 'Ender-3 V3 SE', kind: 'printer', current: true, travel_mm: [220, 220, 250], specs: ['Bed slinger', 'Marlin firmware'],
    controller: 'Marlin', connection: 'usb-marlin', post: 'grbl', how: 'Print over USB from this browser (Chrome or Edge), or copy the file to the SD card.',
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 260, bed_max_c: 100, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true } },
    source: 'https://creality.com/compare/compare-ender-3-v3-series' },
  { id: 'elegoo-centauri-carbon', brand: 'Elegoo', model: 'Centauri Carbon', kind: 'printer', current: true, travel_mm: [256, 256, 256], specs: ['Enclosed CoreXY, hardened nozzle', 'Wi-Fi (SDCP), USB drive'],
    controller: 'Elegoo (SDCP)', connection: 'file', post: 'grbl', how: 'Copy the file to a USB drive, or send it from ElegooSlicer. Direct Wi-Fi sending from CNC Studio is planned.',
    profile: { printer: { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 320, bed_max_c: 110, heated_bed: true, firmware: 'klipper', origin_center: false, direct_drive: true } },
    source: 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692694938905' },

  // ------------------------------------------------------------------ plasma tables
  { id: 'crossfire-pro', brand: 'Langmuir Systems', model: 'CrossFire PRO', kind: 'plasma', current: true, travel_mm: [1226, 846, 70], specs: ['Powered Z, initial height sensing, optional THC', 'Water table'],
    controller: 'FireControl', connection: 'file', post: 'grbl', how: 'Download the G-code here and open it in FireControl on the table\'s computer.', source: 'https://langmuirsystems.com/pro' },
  { id: 'crossfire-xr', brand: 'Langmuir Systems', model: 'CrossFire XR 4×8', kind: 'plasma', current: true, travel_mm: [1219, 2438, 70], specs: ['Automatic THC standard', 'Control PC + touchscreen included'],
    controller: 'FireControl XR', connection: 'file', post: 'grbl', how: 'Download the G-code here and open it in FireControl XR on the included control PC.', source: 'https://www.langmuirsystems.com/xr', check: ['Z travel'] },
  { id: 'torchmate-4400', brand: 'Lincoln Electric', model: 'Torchmate 4400', kind: 'plasma', current: true, travel_mm: [1245, 1245, 80], specs: ['4×4 ft', 'Built-in HMI'],
    controller: 'Torchmate', connection: 'file', post: 'grbl', how: 'Download the G-code here and load it on the Torchmate controller (USB drive).',
    source: 'https://www.machinetools.com/en/for-sale/732316-lincoln-electric-torchmate-4400-plasma-cutters', check: ['Z travel'] },
  { id: 'arclight-arcpro-v3-4x8', brand: 'Arclight Dynamics', model: 'ArcPro V3 4×8', kind: 'plasma', current: true, travel_mm: [1219, 2438, 80], specs: ['Water table, torch height control', 'Ships with control computer'],
    controller: 'Arclight control PC', connection: 'file', post: 'mach3', how: 'Download the G-code here and load it on the table\'s control computer.',
    source: 'https://www.trick-tools.com/ArcLight-Dynamics-Store-987', check: ['Z travel', 'controller dialect'] },
  { id: 'eastwood-versacut-4x4', brand: 'Eastwood', model: 'Versa-Cut 4×4', kind: 'plasma', current: true, travel_mm: [1219, 1219, 80], specs: ['40 A plasma included', 'LCD controller with USB file import'],
    controller: 'Eastwood LCD controller', connection: 'file', post: 'grbl', how: 'Download the G-code here, copy it to a USB drive and load it on the table\'s controller.',
    source: 'https://fuhrmannmanagement.com/best-cnc-plasma-tables/', profile: { plasma: { amps: 40, kerf_mm: 1.5, pierce_delay_s: 0.5, pierce_height_mm: 3.8, cut_height_mm: 1.5, thc: false } }, check: ['Z travel'] },
]

/** Every model: the original list (updated with the research figures) plus the research's other models, by type then brand. */
const KIND_ORDER: MachineKind[] = ['router', 'mill', 'laser', 'plasma', 'printer']
export const CATALOG: CatalogModel[] = [...BASE.map((m): CatalogModel => {
  const u = RESEARCH_UPDATES[m.id], pu = RESEARCH_PRINTER_UPDATES[m.id]
  if (!u && !pu) return m
  const out: CatalogModel = { ...m, ...(u ?? {}) }
  if (u?.check && !u.check.length) delete out.check
  if (pu) out.profile = { ...(out.profile ?? {}), printer: { ...(m.profile?.printer ?? machinePreset('printer').printer!), ...pu } }
  return out
}), ...RESEARCH_MODELS, ...MORE_MODELS, ...GENERIC_MODELS].map((m, i) => ({ m, i }))
  .sort((a, b) => KIND_ORDER.indexOf(a.m.kind) - KIND_ORDER.indexOf(b.m.kind) || (b.m.brand.startsWith('Generic') ? 1 : 0) - (a.m.brand.startsWith('Generic') ? 1 : 0)
    || a.m.brand.localeCompare(b.m.brand) || a.i - b.i).map(({ m }) => m)

export function catalogFor(kind?: MachineKind): CatalogModel[] { return kind ? CATALOG.filter(m => m.kind === kind) : CATALOG }
export function catalogModel(id: string): CatalogModel | undefined { return CATALOG.find(m => m.id === id) }

/** A machine profile for a catalog model (the type's starting profile, the model's size, power and connection). */
export function profileFromCatalog(m: CatalogModel, name?: string): MachineProfile {
  const base = machinePreset(m.kind)
  const p: MachineProfile = { ...base, ...(m.profile ?? {}), kind: m.kind, name: (name ?? `${m.brand} ${m.model}`).slice(0, 60), travel_mm: [...m.travel_mm] as [number, number, number],
    catalog_id: m.id, post: m.post, connection: { method: m.connection, ...(m.port ? { port: m.port } : {}) } }
  if (m.profile?.laser && base.laser) p.laser = { ...base.laser, ...m.profile.laser }
  if (m.profile?.plasma && base.plasma) p.plasma = { ...base.plasma, ...m.profile.plasma }
  if (m.profile?.printer && base.printer) p.printer = { ...base.printer, ...m.profile.printer }
  return p
}
