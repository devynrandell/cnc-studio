// Machines from the "Fabrication equipment — comparative technical catalog" research (Volume 01, snapshot 4 December 2026).
// Values are the makers' published figures as collected there. Anything the research could not establish ("—") falls back to
// the type's starting profile and is listed in `check`, so the app asks the user to confirm it. `ref` is the research's
// source ID (R1, M4, L3…), and `note` carries its caveats (historical catalogs, secondary sources, nominal sizes).
import { machinePreset, type MachineKind, type MachineProfile, type LaserSettings, type PrinterSettings } from '../library'
import type { CatalogModel } from './catalog'
import { haasSpindle } from './catalog-more'

const IN = 25.4, FT = 304.8
const inch = (v: number) => Math.round(v * IN)
const ft = (v: number) => Math.round(v * FT)
const ipm = (v: number) => Math.round(v * IN)
const cap = (v: number) => Math.min(60000, Math.round(v))
const zOf = (k: MachineKind) => machinePreset(k).travel_mm[2]!

const SRC: Record<string, string> = {
  R1: 'https://www.stepcraft-systems.com/en/cnc-machines/cnc-system-overview', R2: 'https://www.onefinitycnc.com/compare-product',
  R3: 'https://shop.carbide3d.com/collections/cnc-routers', R4: 'https://shopbottools.com/products/desktop/', R5: 'https://shopbottools.com/products/desktop-max/',
  R6: 'https://www.avidcnc.com/support/instructions/pro/60120/20.2/downloads/', R7: 'https://www.avidcnc.com/pro4896-4-x-8-cnc-router-machine-p-1337.html',
  M1: 'https://knowledgebase.tormach.com/770mx/machine-specifications', M2: 'https://knowledgebase.tormach.com/1100mx/machine-specifications',
  M3: 'https://knowledgebase.tormach.com/1500mx/1500mx-machine-specifications',
  M4: 'https://haascnc.com/content/dam/haascnc/assets/events/imts/imts-2018/18.07_HaasJournal_IMTS_MedRez.pdf',
  M5: 'https://www.haascnc.com/machines/vertical-mills/vf-series.html', M6: 'https://www.haascnc.com/machines/vertical-mills/vf-series/models/large/vf-6ss.html',
  M7: 'https://us.dmgmori.com/products/machines/milling/vertical-milling/cmx-v', M8: 'https://www.dmgmori.co.jp/en/products/machines02/',
  M9: 'https://uk.syil.com/x5', M10: 'https://us.syil.com/x7', M11: 'https://us.syil.com/x9',
  P1: 'https://www.langmuirsystems.com/pages/crossfire-pro', P2: 'https://www.langmuirsystems.com/pages/xr',
  P3: 'https://stvcnc.com/wp-content/uploads/2019/06/STVCNC_ComparisonChart.pdf', P4: 'https://torchmate.com/products',
  P5: 'https://arclightcnc.com/product-category/cnc-plasma-tables/', P6: 'https://arclightcnc.com/product-category/cnc-plasma-tables/page/2/',
  L1: 'https://www.xtool.com/blogs/buyer-guide/best-laser-engraver-and-cutter', L2: 'https://www.thunderlaser.com/products/nova-series.html',
  L3: 'https://www.troteclaser.com/static/pdf/speedy-series/2026-01-Brochure-Speedy-EN.pdf', L4: 'https://omtech.com/pages/laser-machine-comparison',
  D1: 'https://www.matterhackers.com/articles/comparison-guide-which-bambu-lab-3d-printer-is-right-for-me', D3: 'https://www.prusa3d.com/product/prusa-core-one/',
  D5: 'https://www.creality.com/products/k2-series-3d-printer', D6: 'https://www.creality.com/compare/compare-k1-flagship-series',
  D7: 'https://formlabs.com/support/What-is-the-largest-part-I-can-print-on-a-Formlabs-printer/', D8: 'https://formlabs.com/3d-printers/fuse-1/tech-specs/',
  D10: 'https://www.elegoo.com/products/saturn-4-ultra-16k-10inch-monochrome-lcd-resin-3d-printer',
}

const FILE_HOW = (where: string) => `Download the G-code here and load it on ${where}.`
const GRBL_USB = 'Connect over USB from the Control screen (GRBL streaming). Works in Chrome or Edge.'
type Base = Omit<CatalogModel, 'source' | 'current'> & { ref: string; current?: boolean }
const mk = (b: Base): CatalogModel => ({ current: true, ...b, source: SRC[b.ref] ?? SRC[b.ref.split('/')[0]!]! })

// ------------------------------------------------------------------ CNC routers
const stepcraft = ([id, model, x, y, z, kg, mms, drive, rep]: [string, string, number, number, number, number, number, string, string]): CatalogModel => mk({
  id, brand: 'STEPCRAFT', model, kind: 'router', travel_mm: [x, y, z], ref: 'R1',
  specs: [`${drive}, repeatability ${rep} mm`, `${kg} kg, max travel ${mms} mm/s`], controller: 'UCCNC (STEPCRAFT)', connection: 'file', post: 'uccnc',
  how: FILE_HOW('the PC running UCCNC (STEPCRAFT\'s control software)'),
  profile: { spindle_rpm: [3000, 25000], rapid_mm_min: cap(mms * 60) }, check: ['spindle / tool (STEPCRAFT sells several)', 'controller software (UCCNC or WinPC-NC)'],
  note: 'Travel speed is the maximum diagonal travel, not a cutting feed.',
})
const ROUTERS: CatalogModel[] = [
  ...([
    ['stepcraft-d420', 'D.420', 298, 415, 132, 17, 99, 'Lead screws', '±0.04'], ['stepcraft-d600', 'D.600', 417, 596, 132, 20, 99, 'Lead screws', '±0.05'],
    ['stepcraft-d840', 'D.840', 594, 833, 132, 26, 99, 'Lead screws', '±0.05'], ['stepcraft-m500', 'M.500', 348, 543, 194, 28, 120, 'Lead screws (ball screws optional)', '±0.025 / ±0.015'],
    ['stepcraft-m700', 'M.700', 479, 743, 194, 35, 120, 'Lead screws (ball screws optional)', '±0.025 / ±0.015'],
    ['stepcraft-m1000', 'M.1000', 679, 1044, 194, 42, 120, 'Lead screws (ball screws optional)', '±0.025 / ±0.015'],
    ['stepcraft-m1400', 'M.1400 Ultimate', 979, 1444, 194, 137, 170, 'Ball screws', '±0.015'], ['stepcraft-q408', 'Q.408', 1302, 2670, 230, 473, 600, 'Ball screws', '±0.012'],
  ] as [string, string, number, number, number, number, number, string, string][]).map(stepcraft),
  ...([['onefinity-elite-gen2-woodworker', 'Elite Gen 2 Woodworker', 838, 838], ['onefinity-elite-gen2-journeyman', 'Elite Gen 2 Journeyman', 1245, 838]] as [string, string, number, number][])
    .map(([id, model, x, y]) => mk({ id, brand: 'Onefinity', model, kind: 'router', travel_mm: [x, y, 163], ref: 'R2', specs: ['Closed-loop, ball screws', 'Z travel 163 mm, 178 mm under the gantry', 'Redline controller'],
      controller: 'Onefinity Redline', connection: 'file', post: 'grbl', how: 'Download the G-code here and load it on the Redline controller (USB stick, or the Redline software on a PC/Mac).',
      profile: { spindle_rpm: [10000, 30000] }, check: ['spindle / router fitted'] })),
  mk({ id: 'shopbot-desktop', brand: 'ShopBot', model: 'Desktop', kind: 'router', travel_mm: [inch(24), inch(18), zOf('router')], ref: 'R4', specs: ['18 × 24 in nominal', 'Max cut speed 240 IPM'],
    controller: 'ShopBot Control Software', connection: 'file', post: 'shopbot', how: 'Download the .sbp file here (ShopBot\'s OpenSBP language) and open it in the ShopBot Control Software. Set the ShopBot to millimetres first.',
    profile: { spindle_rpm: [5000, 24000], max_feed_mm_min: ipm(240) }, check: ['Z travel', 'spindle speed range', 'exact work area (18 × 24 in is nominal)'] }),
  mk({ id: 'shopbot-desktop-max', brand: 'ShopBot', model: 'Desktop MAX', kind: 'router', travel_mm: [inch(36), inch(24), zOf('router')], ref: 'R5', specs: ['36 × 24 in work area', 'Desktop platform'],
    controller: 'ShopBot Control Software', connection: 'file', post: 'shopbot', how: 'Download the .sbp file here (ShopBot\'s OpenSBP language) and open it in the ShopBot Control Software. Set the ShopBot to millimetres first.',
    profile: { spindle_rpm: [5000, 24000] }, check: ['Z travel', 'spindle speed range'] }),
  ...([['avid-pro4848', 'PRO4848', ft(4), ft(4), 'R6', '4 × 4 ft nominal'], ['avid-pro4896', 'PRO4896', ft(4), inch(98.75), 'R7', '4 × 8 ft nominal, Y 98.75 in'], ['avid-pro60120', 'PRO60120', ft(5), ft(10), 'R6', '5 × 10 ft nominal']] as [string, string, number, number, string, string][])
    .map(([id, model, x, y, ref, size]) => mk({ id, brand: 'Avid CNC', model, kind: 'router', travel_mm: [x, y, zOf('router')], ref, specs: [size, 'Configurable spindle'],
      controller: 'Avid CNC Control (Mach4)', connection: 'file', post: 'mach3', how: FILE_HOW('the PC running Mach4 (Avid CNC Control)'),
      profile: { spindle_rpm: [6000, 24000] }, check: ['Z travel', 'spindle speed range', 'exact work area (sizes are nominal)'] })),
]

// ------------------------------------------------------------------ CNC mills
const HAAS_HOW = 'Download the .nc here (Fanuc-style, which Haas reads) and load it on the Haas control from a USB drive or network share. Set the tool and work offsets on the machine.'
const haas = (model: string, x: number, y: number, z: number, extra: Partial<CatalogModel> = {}): CatalogModel => {
  const sfx: string[] = []
  if (/SS/.test(model)) sfx.push('Super-speed'); if (/TR/.test(model)) sfx.push('Trunnion table (4th/5th axis — CNC Studio cuts 3-axis)')
  if (/\/50/.test(model)) sfx.push('50-taper spindle'); if (/YT/.test(model)) sfx.push('Extended Y'); if (/XT/.test(model)) sfx.push('Extended X')
  if (/^UMC/.test(model)) sfx.push('5-axis universal machining center (CNC Studio cuts 3-axis)')
  return mk({ id: `haas-${model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '')}`, brand: 'Haas', model, kind: 'mill', travel_mm: [inch(x), inch(y), inch(z)], ref: 'M4',
    specs: [`${x} × ${y} × ${z} in travel`, ...(sfx.length ? sfx : ['Vertical machining center'])], controller: 'Haas NGC', connection: 'file', post: 'fanuc', how: HAAS_HOW,
    profile: { spindle_rpm: haasSpindle(model), max_feed_mm_min: 5000, rapid_mm_min: 15000, max_plunge_mm_min: 2500, max_shank_mm: 20 },
    check: [...(/^(VF|VM|UMC)/.test(model) ? [] : ['spindle speed range']), 'still in production in this configuration'], note: 'Travel from Haas\'s 2018 model guide (historical); current specs are on haascnc.com.', ...extra })
}
const HAAS: CatalogModel[] = [
  ...([['VF-1', 20, 16, 20], ['VF-2', 30, 16, 20], ['VF-2SS', 30, 16, 20], ['VF-2TR', 30, 16, 20], ['VF-3', 40, 20, 25], ['VF-3SS', 40, 20, 25], ['VF-3YT', 40, 26, 25],
    ['VF-3SSYT', 40, 26, 25], ['VF-3YT/50', 40, 26, 25], ['VF-4', 50, 20, 25], ['VF-4SS', 50, 20, 25], ['VF-5', 50, 26, 25], ['VF-5SS', 50, 26, 25], ['VF-5TR', 50, 26, 25],
    ['VF-5XT', 60, 26, 25], ['VF-5/50', 50, 26, 25], ['VF-5/50TR', 50, 26, 25], ['VF-5/50XT', 60, 26, 25], ['VF-6', 64, 32, 30], ['VF-6TR', 64, 32, 30], ['VF-6/50', 64, 32, 30],
    ['VF-6/50TR', 64, 32, 30], ['VF-7', 84, 32, 30], ['VF-7/50', 84, 32, 30], ['VF-8', 64, 40, 30], ['VF-8/50', 64, 40, 30], ['VF-9', 84, 40, 30], ['VF-9/50', 84, 40, 30],
    ['VF-10', 120, 32, 30], ['VF-10/50', 120, 32, 30], ['VF-11', 120, 40, 30], ['VF-11/50', 120, 40, 30], ['VF-12', 150, 32, 30], ['VF-12/50', 150, 32, 30],
    ['UMC-750', 30, 20, 20], ['UMC-750SS', 30, 20, 20], ['UMC-750P', 30, 20, 20], ['UMC-1000', 40, 25, 25], ['UMC-1000SS', 40, 25, 25],
    ['Mini Mill', 16, 12, 10], ['Mini Mill 2', 20, 16, 14], ['Super Mini Mill', 16, 12, 10], ['Super Mini Mill 2', 20, 16, 14], ['Mini Mill-EDU', 16, 12, 10],
    ['TM-1', 30, 12, 16], ['TM-1P', 30, 12, 16], ['TM-2', 40, 16, 16], ['TM-2P', 40, 16, 16], ['TM-3', 40, 20, 16], ['TM-3P', 40, 20, 16],
    ['VM-2', 30, 20, 20], ['VM-3', 40, 26, 25], ['VM-6', 64, 32, 30]] as [string, number, number, number][]).map(([m, x, y, z]) => haas(m, x, y, z)),
  haas('VF-6SS', 64, 32, 30, { profile: { spindle_rpm: [100, 12000], max_feed_mm_min: 5000, rapid_mm_min: 15000, max_plunge_mm_min: 2500, max_shank_mm: 20 }, ref: 'M4/M6',
    specs: ['64 × 32 × 30 in travel', 'Super-speed, 12,000 rpm (current Haas page)'], check: ['still in production in this configuration'] }),
]
const tormach = (id: string, model: string, t: [number, number, number], hp: string, xy: number, z: number, ref: string): CatalogModel => mk({
  id, brand: 'Tormach', model, kind: 'mill', travel_mm: [inch(t[0]), inch(t[1]), inch(t[2])], ref,
  specs: [`${hp}, 10,000 rpm, BT30`, `Servo axes, feeds ${xy} / ${z} IPM (XY / Z)`, 'PathPilot controller (LinuxCNC)'], controller: 'PathPilot', connection: 'file', post: 'linuxcnc',
  how: 'Download the .ngc here (LinuxCNC / PathPilot format) and load it on PathPilot from a USB drive, PathPilot HUB or a network share.',
  profile: { spindle_rpm: [100, 10000], max_feed_mm_min: ipm(xy), rapid_mm_min: ipm(xy), max_plunge_mm_min: ipm(z), max_shank_mm: 20 },
})
const MILLS: CatalogModel[] = [
  tormach('tormach-770mx', '770MX', [14, 7.5, 13.25], '1.5 hp', 300, 230, 'M1'),
  tormach('tormach-1500mx', '1500MX', [19.7, 13.8, 14], '4 hp continuous, 6 hp peak', 1200, 600, 'M3'),
  ...([['syil-x5', 'X5', [300, 260, 300], 'M9', ['Compact VMC'], ['spindle speed and power', 'controller dialect']],
    ['syil-x7', 'X7', machinePreset('mill').travel_mm, 'M10', ['Compact VMC', '7.5 / 11 kW spindle (option-dependent)'], ['travel', 'spindle speed', 'controller dialect']],
    ['syil-x9', 'X9', [760, 500, 500], 'M11', ['Mineral-casting VMC'], ['spindle speed and power', 'controller dialect']]] as [string, string, [number, number, number], string, string[], string[]][])
    .map(([id, model, t, ref, specs, check]) => mk({ id, brand: 'SYIL', model, kind: 'mill', travel_mm: [...t] as [number, number, number], ref, specs, controller: 'Siemens / FANUC (option)',
      connection: 'file', post: 'fanuc', how: FILE_HOW('the machine control (USB drive or network)'), profile: { spindle_rpm: [100, 12000], max_feed_mm_min: 5000, rapid_mm_min: 15000, max_shank_mm: 20 }, check })),
  ...([['dmg-cmx-600v', 'CMX 600 V', machinePreset('mill').travel_mm, 'M7', ['travel']], ['dmg-cmx-800v', 'CMX 800 V', machinePreset('mill').travel_mm, 'M7', ['travel']],
    ['dmg-cmx-1100v', 'CMX 1100 V', [1100, 560, 510], 'M7/M8', []]] as [string, string, [number, number, number], string, string[]][])
    .map(([id, model, t, ref, check]) => mk({ id, brand: 'DMG MORI', model, kind: 'mill', travel_mm: [...t] as [number, number, number], ref, specs: ['Vertical machining center', '12,000 rpm standard spindle'],
      controller: 'CELOS (Siemens / FANUC / Heidenhain)', connection: 'file', post: 'fanuc', how: FILE_HOW('the machine control (USB drive or network)'),
      profile: { spindle_rpm: [100, 12000], max_feed_mm_min: 5000, rapid_mm_min: 15000, max_shank_mm: 20 }, check: [...check, 'controller dialect (Fanuc-style ISO assumed)'] })),
  ...HAAS,
]

// ------------------------------------------------------------------ plasma tables
const pl = (id: string, brand: string, model: string, x: number, y: number, z: number | null, specs: string[], controller: string, ref: string, extra: Partial<CatalogModel> = {}): CatalogModel => {
  const check = [...(z === null ? ['Z travel'] : []), ...(extra.check ?? [])]
  return mk({ id, brand, model, kind: 'plasma', travel_mm: [x, y, z ?? zOf('plasma')], ref, specs, controller, connection: 'file', post: 'grbl',
    how: FILE_HOW(`the table's controller (${controller})`), ...extra, check: check.length ? check : undefined })
}
const PLASMA: CatalogModel[] = [
  pl('crossfire', 'Langmuir Systems', 'CrossFire', inch(25), inch(23), null, ['25 × 23 in cut area', 'Footprint 44.2 × 42.5 in'], 'FireControl', 'P1'),
  pl('crossfire-xl', 'Langmuir Systems', 'CrossFire XL', inch(25), inch(33), null, ['25 × 33 in cut area', 'Footprint 44.2 × 52.5 in'], 'FireControl', 'P1'),
  pl('crossfire-pro-max', 'Langmuir Systems', 'CrossFire PRO MAX', inch(48), inch(48), null, ['48 × 48 in cut area', 'Supports the 85 A package'], 'FireControl', 'P1'),
  pl('shopsabre-sidekick-8', 'ShopSabre', 'SideKick 8', inch(52), inch(98), null, ['52 × 98 in cut area', 'Footprint 81 × 118 in'], 'ShopSabre control', 'P1', { check: ['controller dialect'] }),
  pl('shopsabre-shopmaster-pro-8', 'ShopSabre', 'ShopMaster Pro 8', inch(52), inch(98), null, ['52 × 98 in cut area', 'Footprint 91 × 127 in'], 'ShopSabre control', 'P1', { check: ['controller dialect'] }),
  pl('torchmate-4800', 'Lincoln Electric', 'Torchmate 4800', ft(4), ft(8), null, ['4 × 8 ft nominal', 'Assembled'], 'Torchmate', 'P4'),
  pl('torchmate-4505', 'Lincoln Electric', 'Torchmate 4505', ft(5), ft(5), null, ['5 × 5 ft nominal', 'Product listing naming typo — verify the model'], 'Torchmate', 'P4'),
  pl('arclight-elite-v3-5x10', 'Arclight Dynamics', 'Arc Pro Elite V3 5×10', ft(5), ft(10), null, ['5 × 10 ft nominal'], 'Arclight control PC', 'P5', { post: 'mach3', check: ['controller dialect'] }),
  pl('arclight-max-ultra-6x12', 'Arclight Dynamics', 'Arc Max Ultra 6×12', ft(6), ft(12), null, ['6 × 12 ft nominal'], 'Arclight control PC', 'P6', { post: 'mach3', check: ['controller dialect'] }),
  ...([['4400', 48, 48, false], ['4800', 48, 96, false], ['505', 60, 60, false], ['510', 60, 120, false], ['PRO 4', 48, 48, true], ['PRO 5', 60, 60, true], ['PRO 8', 48, 96, true], ['PRO 10', 60, 120, true]] as [string, number, number, boolean][])
    .map(([m, x, y, pro]) => pl(`stv-sparx-${m.toLowerCase().replace(' ', '')}`, 'STV', `SparX ${m}`, inch(x), inch(y), inch(6),
      [`${x} × ${y} in cut area, Z 6 in`, pro ? 'Welded frame, gear reduction, carries 3 in plate' : 'Modular frame, direct drive, carries 1.5 in plate', 'Automatic THC, water pan, USB control'], 'STV USB control', 'P3',
      { current: false, note: 'From STV\'s 2019 comparison chart (historical). Plate figure is weight support, not cut thickness.', check: ['controller dialect', 'still sold'], profile: { plasma: { amps: 45, kerf_mm: 1.5, pierce_delay_s: 0.5, pierce_height_mm: 3.8, cut_height_mm: 1.5, thc: true } } })),
]

// ------------------------------------------------------------------ laser engravers
const SOFT_HOW = (app: string) => `This laser takes jobs from ${app}, not raw G-code. Download your design as SVG (Design → download) and open it there.`
const lz = (id: string, brand: string, model: string, x: number, y: number, z: number | null, laser: Partial<LaserSettings> & { power_w: number }, speed_mm_s: number | null, specs: string[],
  controller: string, how: string, ref: string, extra: Partial<CatalogModel> = {}): CatalogModel => {
  const base = machinePreset('laser')
  const prof: Partial<MachineProfile> = { laser: { ...base.laser!, s_max: 1000, dynamic_power: laser.source !== 'co2', air_assist: true, kerf_mm: laser.source === 'co2' ? 0.15 : laser.galvo ? 0.03 : 0.1, ...laser } }
  if (speed_mm_s && !laser.galvo) prof.max_feed_mm_min = cap(speed_mm_s * 60)
  return mk({ id, brand, model, kind: 'laser', travel_mm: [x, y, z ?? zOf('laser')], ref, specs: [...specs, ...(speed_mm_s ? [`${laser.galvo ? 'Scan speed' : 'Max speed'} ${speed_mm_s.toLocaleString('en-US')} mm/s`] : [])],
    controller, connection: controller === 'GRBL' ? 'usb-grbl' : 'file', post: 'grbl', how, profile: prof, ...extra })
}
const GALVO = 'Galvo (mirror) head: marks very fast inside a small field. '
const LASERS: CatalogModel[] = [
  lz('xtool-x1', 'xTool', 'X1', 615, 320, null, { source: 'co2', power_w: 55 }, 600, ['55 W CO2 + add-on modules', 'Class 1 enclosure'], 'xTool', SOFT_HOW('xTool Creative Space or LightBurn'), 'L1', { check: ['model name (as listed in the xTool comparison)'] }),
  lz('xtool-m2', 'xTool', 'M2', 426, 320, null, { source: 'diode', power_w: 40 }, 600, ['10 / 20 / 40 W diode', 'Class 1 enclosure'], 'xTool', SOFT_HOW('xTool Creative Space or LightBurn'), 'L1', { check: ['laser power of your version'] }),
  lz('xtool-p3', 'xTool', 'P3', 915, 458, null, { source: 'co2', power_w: 80 }, 1200, ['80 W CO2', 'Class 1 enclosure'], 'xTool', SOFT_HOW('xTool Creative Space or LightBurn'), 'L1'),
  lz('xtool-f2-ultra', 'xTool', 'F2 Ultra', 220, 220, null, { source: 'fiber', power_w: 60, galvo: true }, 15000, ['60 W MOPA fiber + 40 W diode', 'Galvo, Class 4 — eye protection required'], 'xTool', GALVO + SOFT_HOW('xTool Creative Space'), 'L1'),
  lz('xtool-f1-ultra', 'xTool', 'F1 Ultra', 220, 220, null, { source: 'fiber', power_w: 20, galvo: true }, 10000, ['20 W fiber + 20 W diode', 'Galvo, Class 4 — eye protection required'], 'xTool', GALVO + SOFT_HOW('xTool Creative Space'), 'L1'),
  lz('xtool-f2-ultra-uv', 'xTool', 'F2 Ultra UV', 200, 200, null, { source: 'uv', power_w: 5, galvo: true }, 15000, ['5 W UV', 'Galvo, Class 4 — eye protection required'], 'xTool', GALVO + SOFT_HOW('xTool Creative Space'), 'L1'),
  lz('xtool-f2', 'xTool', 'F2', 115, 115, null, { source: 'diode', power_w: 15, galvo: true }, 6000, ['15 W diode + 5 W IR', 'Galvo, Class 4 — eye protection required'], 'xTool', GALVO + SOFT_HOW('xTool Creative Space'), 'L1'),
  lz('glowforge-aura', 'Glowforge', 'Aura', inch(12), inch(12), null, { source: 'diode', power_w: 6 }, null, ['6 W diode', 'Class 1 enclosure'], 'Glowforge (cloud)', SOFT_HOW('the Glowforge app'), 'L1', { note: 'From xTool\'s comparison; cross-check with Glowforge.' }),
  lz('wecreat-vision-pro', 'WeCreat', 'Vision Pro', inch(19.7), inch(12.6), null, { source: 'diode', power_w: 45 }, 600, ['45 W diode', 'Class 1 enclosure'], 'WeCreat', SOFT_HOW('WeCreat MakeIt or LightBurn'), 'L1', { note: 'From xTool\'s comparison; cross-check with WeCreat.' }),
  lz('commarker-b6', 'ComMarker', 'B6', 150, 150, null, { source: 'fiber', power_w: 30, galvo: true }, 15000, ['20 / 30 W fiber', 'Galvo, Class 4 — eye protection required'], 'EZCAD', GALVO + SOFT_HOW('EZCAD or LightBurn (galvo)'), 'L1', { note: 'From xTool\'s comparison; cross-check with ComMarker.', check: ['laser power of your version'] }),
  lz('sculpfun-s70-max', 'Sculpfun', 'S70 Max', 830, 800, null, { source: 'diode', power_w: 70 }, 600, ['70 W-class diode', 'Open frame — wear laser glasses'], 'GRBL', GRBL_USB, 'L1', { note: 'From xTool\'s comparison; cross-check with Sculpfun.', check: ['optical power (sold as "70 W class")', 'S value for full power ($30)'] }),
  ...([['24', 600, 400, 155, 40, 141], ['35', 900, 600, 225, 80, 311], ['51', 1300, 900, 225, 100, 431], ['63', 1600, 1000, 225, 130, 470]] as [string, number, number, number, number, number][])
    .map(([n, x, y, z, w, kg]) => lz(`thunder-nova-${n}`, 'Thunder Laser', `Nova ${n}`, x, y, z, { source: 'co2', power_w: w }, 1000, [`${w} W CO2, water cooled`, `Hybrid servo motion, ${kg} kg`],
      'Ruida', SOFT_HOW('LightBurn or RDWorks (Ruida controller)'), 'L2', { check: ['supply voltage for your market'] })),
  ...([['50', 457, 305, '30 W CO2 RF', 30, 1500, 'co2'], ['100', 610, 305, '30–80 W CO2 RF', 80, 2800, 'co2'], ['100 cross', 610, 305, '40 W diode', 40, 2800, 'diode'],
    ['300', 726, 432, '50–120 W CO2 RF; Flexx adds 30 W fiber', 120, 3550, 'co2'], ['360', 813, 508, '80–120 W CO2 RF; Flexx adds 30–50 W fiber', 120, 3550, 'co2'],
    ['400', 1016, 610, '80–120 W CO2 RF; Flexx adds 30–50 W fiber', 120, 4320, 'co2']] as [string, number, number, string, number, number, 'co2' | 'diode'][])
    .map(([n, x, y, src, w, v, s]) => lz(`trotec-speedy-${n.replace(' ', '-')}`, 'Trotec', `Speedy ${n}`, x, y, null, { source: s, power_w: w }, v, [src],
      'Trotec Ruby / JobControl', SOFT_HOW('Trotec Ruby or JobControl'), 'L3', { check: ['laser power of your configuration'] })),
  lz('trotec-sp500', 'Trotec', 'SP500', 1245, 710, null, { source: 'co2', power_w: 200 }, 2540, ['120–200 W CO2'], 'Trotec Ruby / JobControl', SOFT_HOW('Trotec Ruby or JobControl'), 'L3', { check: ['laser power of your configuration'] }),
  lz('omtech-pronto-40', 'OMTech', 'Pronto 40', inch(35), inch(24), null, { source: 'co2', power_w: 90 }, null, ['90 W CO2', 'Autofocus'], 'Ruida', SOFT_HOW('LightBurn or RDWorks (Ruida controller)'), 'L4'),
  lz('omtech-pro-3655', 'OMTech', 'Pro 3655 Hybrid', inch(34), inch(54), null, { source: 'co2', power_w: 150 }, null, ['150 W CO2', 'Built-in chiller'], 'Ruida', SOFT_HOW('LightBurn or RDWorks (Ruida controller)'), 'L4'),
]

// ------------------------------------------------------------------ 3D printers
const FDM: PrinterSettings = { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 300, bed_max_c: 100, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true, process: 'fdm' }
const BAMBU_HOW = "Bambu printers only accept jobs through Bambu Studio / Bambu Connect (or Developer Mode for advanced users). Download the STL from CNC Studio and slice it in Bambu Studio for now."
const bambu = (id: string, model: string, t: [number, number, number] | null, specs: string[], pr: Partial<PrinterSettings>, check: string[] = []): CatalogModel => mk({
  id, brand: 'Bambu Lab', model, kind: 'printer', travel_mm: t ?? [256, 256, 256], ref: 'D1', specs, controller: 'Bambu (closed)', connection: 'file', post: 'grbl', how: BAMBU_HOW,
  profile: { printer: { ...FDM, ...pr } }, check: [...(t ? [] : ['build volume']), ...check], note: 'From a specialist reseller comparison, not fully confirmed against Bambu datasheets.',
})
const K_HOW = "Stock firmware may not take uploads from other apps: copy the file to a USB stick, or root it and add Moonraker so CNC Studio can send over Wi-Fi."
const creality = (id: string, model: string, t: [number, number, number], specs: string[], pr: Partial<PrinterSettings>, ref: string, k2: boolean): CatalogModel => mk({
  id, brand: 'Creality', model, kind: 'printer', travel_mm: t, ref, specs: [...specs, 'Up to 600 mm/s (not a guaranteed print rate)'], controller: 'Klipper (Creality OS)', connection: 'moonraker',
  port: k2 ? 4408 : 7125, post: 'grbl', how: k2 ? "Sends over your network to the printer's built-in Moonraker (through Fluidd's port 4408)." : K_HOW,
  profile: { printer: { ...FDM, firmware: 'klipper', ...pr } }, ...(k2 ? {} : { check: ['network sending (may need root + Moonraker)'] }),
})
const RESIN = (app: string) => `Resin / powder printers aren't sliced in CNC Studio. Download the STL and prepare it in ${app}.`
const form = (id: string, model: string, t: [number, number, number], proc: 'resin' | 'sls', specs: string[]): CatalogModel => mk({
  id, brand: 'Formlabs', model, kind: 'printer', travel_mm: t, ref: 'D7/D8', specs, controller: 'Formlabs PreForm', connection: 'file', post: 'grbl', how: RESIN('PreForm'),
  profile: { printer: { ...FDM, process: proc } }, current: !/^Form 3/.test(model), note: proc === 'sls' ? 'Usable size depends on the powder.' : 'Nominal build chamber, not always the largest single part.',
})
const PRINTERS: CatalogModel[] = [
  bambu('bambu-a2l', 'A2L', [330, 320, 325], ['Open frame', 'Bed to 80 °C'], { bed_max_c: 80 }),
  bambu('bambu-p1s', 'P1S', [256, 256, 256], ['Enclosed CoreXY'], {}, ['max nozzle temperature']),
  bambu('bambu-p3c', 'P3C', [256, 256, 260], ['7 filament slots (5 included)', 'Passive chamber, bed to 110 °C'], { bed_max_c: 110 }),
  bambu('bambu-h2d-pro', 'H2D Pro', null, ['Dual nozzle to 350 °C', '65 °C active chamber'], { hotend_max_c: 350 }),
  bambu('bambu-h2c', 'H2C', null, ['Hotend changer, nozzle to 350 °C', '65 °C active chamber'], { hotend_max_c: 350 }),
  bambu('bambu-h3c', 'H3C', [330, 320, 325], ['9 slots, nozzle to 350 °C, bed to 120 °C', '65 °C active chamber'], { hotend_max_c: 350, bed_max_c: 120 }),
  mk({ id: 'prusa-core-one-plus-gen2', brand: 'Prusa', model: 'CORE One+ Gen 2', kind: 'printer', travel_mm: [250, 220, 270], ref: 'D3', specs: ['Enclosed CoreXY', 'PrusaLink built in'],
    controller: 'Prusa firmware', connection: 'prusalink', port: 80, post: 'grbl', how: 'Sends over your network with PrusaLink (user "maker" and the password shown on the printer under Settings → Network).',
    profile: { printer: { ...FDM, hotend_max_c: 290, bed_max_c: 120 } }, check: ['max temperatures'] }),
  creality('creality-k2', 'K2', [260, 260, 260], ['Enclosed CoreXY, 20,000 mm/s² accel', 'Nozzle 300 °C, bed 100 °C'], { hotend_max_c: 300, bed_max_c: 100 }, 'D5', true),
  creality('creality-k2-pro', 'K2 Pro', [300, 300, 300], ['Enclosed CoreXY, 60 °C chamber', 'Nozzle 300 °C, bed 110 °C'], { hotend_max_c: 300, bed_max_c: 110 }, 'D5', true),
  creality('creality-k1', 'K1', [220, 220, 250], ['Enclosed CoreXY, direct drive', 'Layers 0.1–0.35 mm'], {}, 'D6', false),
  creality('creality-k1c', 'K1C', [220, 220, 250], ['Enclosed CoreXY, passive chamber', 'Nozzle 300 °C, bed 100 °C'], { hotend_max_c: 300, bed_max_c: 100 }, 'D6', false),
  creality('creality-k1-max', 'K1 Max', [300, 300, 300], ['Enclosed CoreXY, passive chamber', 'Nozzle 300 °C, bed 100 °C'], { hotend_max_c: 300, bed_max_c: 100 }, 'D6', false),
  creality('creality-k1-se', 'K1 SE', [220, 220, 250], ['Open CoreXY', 'Nozzle 300 °C, bed 100 °C'], { hotend_max_c: 300, bed_max_c: 100 }, 'D6', false),
  form('formlabs-form-studio-1', 'Form Studio 1', [200, 125, 235], 'resin', ['Resin vat', 'Professional entry']),
  form('formlabs-form-4', 'Form 4', [200, 125, 210], 'resin', ['Masked SLA (MSLA)', 'Standard resins']),
  form('formlabs-form-4b', 'Form 4B', [200, 125, 210], 'resin', ['Masked SLA (MSLA)', 'Biocompatible workflows']),
  form('formlabs-form-4l', 'Form 4L', [353, 196, 350], 'resin', ['Masked SLA, large format']),
  form('formlabs-form-4bl', 'Form 4BL', [353, 196, 350], 'resin', ['Masked SLA, large format', 'Biocompatible workflows']),
  form('formlabs-form-3', 'Form 3', [145, 145, 185], 'resin', ['Laser SLA (earlier generation)']),
  form('formlabs-form-3b', 'Form 3B', [145, 145, 185], 'resin', ['Laser SLA (earlier generation)', 'Biomedical']),
  form('formlabs-form-3l', 'Form 3L', [335, 200, 300], 'resin', ['Laser SLA, large format (earlier generation)']),
  form('formlabs-form-3bl', 'Form 3BL', [335, 200, 300], 'resin', ['Laser SLA, large format (earlier generation)', 'Biomedical']),
  form('formlabs-fuse-1', 'Fuse 1', [165, 165, 300], 'sls', ['SLS nylon powder', 'Size depends on powder']),
  form('formlabs-fuse-1-plus', 'Fuse 1+ 30W', [165, 165, 300], 'sls', ['SLS, 30 W laser', 'Size depends on powder']),
  mk({ id: 'elegoo-saturn-4-ultra-16k', brand: 'Elegoo', model: 'Saturn 4 Ultra 16K', kind: 'printer', travel_mm: [212, 118, 220], ref: 'D10', specs: ['16K mono LCD resin', 'Up to 150 mm/h, vat heating to 30 °C'],
    controller: 'Elegoo (CHITUBOX / VoxelDance)', connection: 'file', post: 'grbl', how: RESIN('CHITUBOX or VoxelDance Tango'), profile: { printer: { ...FDM, process: 'resin' } }, check: ['build volume (not in the research table)'] }),
]

export const RESEARCH_MODELS: CatalogModel[] = [...ROUTERS, ...MILLS, ...PLASMA, ...LASERS, ...PRINTERS]

/** Research figures for models already in the catalog (ids from catalog.ts). */
export const RESEARCH_UPDATES: Record<string, Partial<CatalogModel>> = {
  'shapeoko5pro-2x2': { model: 'Shapeoko 5 / 5.1 Pro 2×2', ref: 'R3' }, 'shapeoko5pro-4x2': { model: 'Shapeoko 5 / 5.1 Pro 4×2', ref: 'R3' }, 'shapeoko5pro-4x4': { model: 'Shapeoko 5 / 5.1 Pro 4×4', ref: 'R3' },
  'onefinity-apprentice': { travel_mm: [419, 419, 114], specs: ['Ball screws', 'Z travel 114 mm, 133 mm under the gantry', 'Redline controller (RTX-1)'], check: [], ref: 'R2', source: SRC.R2 },
  'onefinity-elite-gen2-foreman': { travel_mm: [1245, 1248, 163], specs: ['Closed-loop, ball screws', 'Z travel 163 mm, 178 mm under the gantry', 'Redline controller (RTX-2)'], check: [], ref: 'R2', source: SRC.R2 },
  'tormach-1100mx': { specs: ['2 hp, 10,000 rpm, BT30, power drawbar', 'Servo axes, feeds 300 / 230 IPM (XY / Z)', 'PathPilot controller (LinuxCNC)'], check: [], ref: 'M2', source: SRC.M2,
    profile: { spindle_rpm: [100, 10000], max_feed_mm_min: ipm(300), rapid_mm_min: ipm(300), max_plunge_mm_min: ipm(230), max_shank_mm: 20 } },
  'crossfire-pro': { specs: ['Powered Z 2.75 in, lead screws, 223 lb', 'Optional THC, water table', 'Footprint 69.5 × 54.2 in'], ref: 'P1' },
  'crossfire-xr': { travel_mm: [inch(48), inch(96), inch(4)], specs: ['750 lb frame, ball screws, THC standard', 'Max cut 400 IPM, accuracy 0.002 in per 12 in', 'Table 120 VAC / 20 A; 45–85 A plasma packages'],
    check: [], ref: 'P2', source: SRC.P2, profile: { max_feed_mm_min: ipm(400), rapid_mm_min: ipm(400) } },
  'torchmate-4400': { specs: ['4 × 4 ft nominal, assembled', 'Built-in HMI'], ref: 'P4', source: SRC.P4 },
  'arclight-arcpro-v3-4x8': { model: 'Arc Pro Elite V3 4×8', ref: 'P6', source: SRC.P6 },
  'ortur-lm3': { specs: ['10 / 20 W diode', 'Open frame — wear laser glasses', 'Max speed 333 mm/s'], ref: 'L1' },
  'xtool-s1-40w': { specs: ['20 / 40 W diode', 'Class 1 enclosure', 'Max speed 600 mm/s'], ref: 'L1' },
  'bambu-a1-mini': { specs: ['Open frame bed slinger', 'Nozzle 300 °C, bed 80 °C'], ref: 'D1/D2' },
  'bambu-a1': { specs: ['Open frame bed slinger', 'Bed to 100 °C'], ref: 'D1' },
  'bambu-p2s': { specs: ['CoreXY, passive chamber', 'Nozzle to 300 °C'], travel_mm: [256, 256, 256], check: [], ref: 'D1' },
  'bambu-x2d': { specs: ['Dual nozzle to 300 °C', '65 °C active chamber'], ref: 'D1' },
  'bambu-h2s': { specs: ['Nozzle to 350 °C', '65 °C active chamber'], ref: 'D1' },
  'bambu-h2d': { travel_mm: [325, 320, 325], specs: ['Dual nozzle to 350 °C, 65 °C active chamber', 'Single-nozzle volume; dual-nozzle area is smaller'], check: [], ref: 'D1' },
  'prusa-core-one-l-plus': { model: 'CORE One L / L+', ref: 'D3' }, 'prusa-mk4s': { ref: 'D3' }, 'prusa-core-one-plus': { ref: 'D3' },
  'creality-k2-plus': { specs: ['Enclosed CoreXY, 60 °C chamber, 30,000 mm/s² accel', 'Nozzle 350 °C, bed 120 °C', 'Klipper with Moonraker + Fluidd built in'], ref: 'D5' },
}

/** Per printer patches that need the profile merged, not replaced. */
export const RESEARCH_PRINTER_UPDATES: Record<string, Partial<PrinterSettings>> = {
  'bambu-a1-mini': { bed_max_c: 80 }, 'bambu-h2s': { hotend_max_c: 350 }, 'bambu-h2d': { hotend_max_c: 350 }, 'creality-k2-plus': { hotend_max_c: 350, bed_max_c: 120 },
}

/** What each kind of machine is for, what it needs, and what to ask for before buying (research sections 00 and 06). */
export interface MachineGuide {
  materials: string; output: string; limitation: string; infrastructure: string
  rfq: string[]; acceptance: string; safety: string; compare: string
}
export const MACHINE_GUIDE: Record<MachineKind, MachineGuide> = {
  router: { materials: 'Wood, plastics, composites, some aluminum', output: 'Panels, signs, furniture, profiles', limitation: 'Rigidity, tool deflection, chip evacuation',
    infrastructure: 'Dust extraction, workholding, power',
    rfq: ['XYZ travel and gantry clearance', 'Spindle kW (continuous) and RPM range, collet', 'Axis drives, rapid and cutting feed, repeatability', 'Vacuum flow, tool changer, controller', 'Footprint, weight, voltage / phase'],
    acceptance: 'Cut a sample in your own stock; measure edge quality, flatness, dimensions and cycle time.',
    safety: 'Guarding, safe workholding and dust control.', compare: 'Travel is not the largest workpiece, and the maximum travel speed is not a cutting feed.' },
  mill: { materials: 'Steel, aluminum, titanium, plastics (machine dependent)', output: 'Precision metal parts, pockets, bores, tooling', limitation: 'Travel, rigidity, torque and setup',
    infrastructure: 'Power, coolant, chip control, compressed air',
    rfq: ['Travel, table size and load', 'Spindle taper, torque curve, continuous and peak power, RPM', 'Feed and rapid, tool changer capacity', 'Accuracy and repeatability', 'Coolant, chip conveyor, weight, power and air'],
    acceptance: 'A test part with a tolerance report; spindle warm-up and tool-change cycle; calibration record.',
    safety: 'Guarding, safe workholding, chip and coolant control.', compare: 'Peak spindle power is not continuous power — check how long the peak lasts.' },
  plasma: { materials: 'Electrically conductive metals', output: 'Sheet and plate profiles', limitation: 'Heat-affected zone, kerf and taper',
    infrastructure: 'Fume extraction, air supply, electrical capacity (cutter and compressor on their own circuits)',
    rfq: ['XY / Z travel and frame load', 'Torch model and current, pierce and cut thickness', 'Torch height control, kerf, speed', 'Gas / air, motion accuracy, table type', 'Software, electrical and exhaust needs'],
    acceptance: 'A cut chart plus sample holes and edges; check taper, dross and consumable life.',
    safety: 'UV light, hot material and metal fumes — use eye protection and extraction.', compare: 'The plate a table can carry is not the plate it can cut.' },
  laser: { materials: 'Depends on wavelength: wood and organics (diode / CO2), coatings, metals (fiber)', output: 'Engraving, marking, thin sheet cutting', limitation: 'Optical absorption, fire, fumes, power',
    infrastructure: 'Interlocks, exhaust, cooling where required',
    rfq: ['Source and wavelength, optical watts', 'Field size, spot size, focal range', 'Scan / gantry speed, pulse settings', 'Enclosure, interlocks and safety class', 'Software, exhaust and cooling'],
    acceptance: 'Run a sample in your material at the stated wavelength; check contrast, depth, heat marks and throughput.',
    safety: 'Use the right enclosure and wavelength-rated eyewear. Never cut unknown materials or PVC.', compare: 'Galvo scan speed is not gantry cutting speed, and the safety class only covers the documented setup.' },
  printer: { materials: 'Filament, photopolymer resin, powder', output: 'Prototypes, fixtures, production parts', limitation: 'Surface finish, supports, layer strength, post-processing',
    infrastructure: 'Ventilation, thermal control, material handling',
    rfq: ['Process and XYZ volume', 'Layer height, nozzle or pixel size, flow rate', 'Speed, acceleration, temperatures', 'Materials, tools / nozzles, supports, slicer', 'Power, footprint, post-processing'],
    acceptance: 'Print a test part; check tolerance, strength, surface and repeatability.',
    safety: 'Ventilate; resin needs gloves and eye protection; powders need the maker\'s handling rules.', compare: 'Head speed is not actual print rate (flow limits it); resin speed is vertical build rate.' },
}
export const PROCESS_SELECTION = 'Pick the part and material first, then the process: an expensive machine built for the wrong process is rarely a good substitute for the right one.'
